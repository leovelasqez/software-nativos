import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { CatalogError, decimal, divide, formatted, multiply, toBase } from '../catalog.ts';
import type { BaseUnit, Conversion } from '../catalog.ts';
import { ApiError, notFound, requireAccess } from './security.ts';
import type { Actor } from './db.ts';
import { expenseCategoryFor } from '../classification.ts';

/** Las categorías fijas se guardan con su nombre exacto; un texto libre (agentes, compras viejas) se clasifica después. */
const canonicalCategory = (text: string) => expenseCategoryFor(text)?.label ?? text;

export type SupplierInput = { branchId: string; name: string; document?: string; contact?: string };
type PurchaseDetails = { branchId: string; supplierId: string; purchasedOn: string; paymentMethod: string };
type LineAmounts = { itemId: string; quantity: string; unitPrice: string };
type CatalogLine = LineAmounts & { unit: string; conversion: Conversion | null };
type CalculatedLine = CatalogLine & { baseQuantity: string; lineTotal: string; declaredLineTotal?: string };
type ExpenseLine = { concept: string; category: string; lineTotal: string };
/** Desde la pantalla llega el valor total pagado por línea (lineTotal); unitPrice queda para agentes y clientes viejos. */
type CatalogInputLine = Omit<CatalogLine, 'unitPrice'> & { unitPrice?: string; lineTotal?: string };
export type CatalogPurchase = PurchaseDetails & { warehouseId: string; paidAmount: string; reason: string; lines: CatalogInputLine[]; expenseLines?: ExpenseLine[]; cashShiftId?: string; cashMovementId?: string };
/** Medio de pago "Efectivo de la caja": la compra crea la salida de efectivo en el turno abierto (un solo registro). */
export const CASH_DRAWER_PAYMENT = 'caja';
type CashDrawerLink = { cashShiftId: string; cashMovementId: string };
/**
 * Medio "Efectivo que ya salió de la caja" (Leo, 19-12-2026): corrige una salida de caja ya registrada
 * (un gasto que en realidad fue compra, o una compra con caja anulada cuyo turno ya cerró). La compra
 * queda ligada a esa salida en cash_movement_purchases y no saca efectivo otra vez.
 */
export const CASH_RECORDED_PAYMENT = 'caja-registrada';
type PurchaseExtras = Partial<CashDrawerLink> & { expenseLines?: ExpenseLine[]; recordedCashMovementId?: string };
export type InvoicePurchase = PurchaseDetails & {
  operationId: string; invoiceNumber: string; paymentStatus: 'paid' | 'pending'; currency: 'COP'; notes?: string;
  warehouseId?: string; total: string; lines?: (LineAmounts & { lineTotal: string })[]; expenseLines?: ExpenseLine[];
};
type Invoice = Pick<InvoicePurchase, 'invoiceNumber' | 'paymentStatus' | 'currency' | 'total'> & {
  notes: string | null; declaredTotal: string; expenseLines?: ExpenseLine[];
};
type PurchaseIssue = { line: number; field: string; code: string; message: string };

const invoiceTolerance = decimal('0.01');
const duplicateInvoice = () => new ApiError(409, 'duplicate_invoice', 'Ya se registró este número de factura para el proveedor.');

export async function createSupplier(db: PoolClient, input: SupplierInput) {
  if (typeof input.name !== 'string' || input.name.trim().length < 2 || input.name.trim().length > 100) throw new CatalogError('Completa el nombre del proveedor.');
  for (const key of ['document', 'contact'] as const) {
    const value = input[key];
    if (value !== undefined && (typeof value !== 'string' || value.trim().length > 160)) throw new CatalogError('Revisa los datos del proveedor.');
  }
  const id = randomUUID();
  const data = { name: input.name.trim(), document: input.document?.trim() || null, contact: input.contact?.trim() || null };
  await db.query('INSERT INTO suppliers(id,branch_id,data) VALUES($1,$2,$3)', [id, input.branchId, JSON.stringify(data)]);
  return { id, ...data };
}

async function purchaseReferences(db: Pool | PoolClient, input: PurchaseDetails & { warehouseId?: string }) {
  const { rows } = await db.query<{ warehouse: boolean; supplier: boolean }>(`SELECT
    EXISTS(SELECT 1 FROM warehouses WHERE id=$2 AND branch_id=$1) AS warehouse,
    EXISTS(SELECT 1 FROM suppliers WHERE id=$3 AND branch_id=$1) AS supplier`,
    [input.branchId, input.warehouseId ?? null, input.supplierId]);
  return rows[0]!;
}

async function purchaseItems(db: Pool | PoolClient, lines: { itemId: string }[]) {
  const { rows } = await db.query<{ id: string; baseUnit: BaseUnit; active: boolean }>(`SELECT id,base_unit AS "baseUnit",archived_at IS NULL AS active
    FROM inventory_items WHERE id=ANY($1::text[])`, [lines.map(line => line.itemId)]);
  return new Map(rows.map(item => [item.id, item]));
}

function duplicateLines(lines: { itemId: string }[]) {
  const seen = new Set<string>();
  return lines.map(({ itemId }) => {
    const duplicate = seen.has(itemId);
    seen.add(itemId);
    return duplicate;
  });
}

function calculateLine(line: CatalogLine, baseUnit: BaseUnit, fromInvoice = false): CalculatedLine {
  if (typeof line.unit !== 'string') throw new CatalogError('Selecciona un artículo y su unidad.');
  const baseQuantity = toBase(line.quantity, line.unit, baseUnit, line.conversion);
  if (decimal(line.quantity) <= 0n || decimal(line.unitPrice) < (fromInvoice ? 1n : 0n)) {
    throw new CatalogError(fromInvoice ? 'La cantidad y el costo unitario deben ser mayores que cero.' : 'Cantidad y precio inválidos.');
  }
  return { ...line, baseQuantity, lineTotal: multiply(line.quantity, line.unitPrice, fromInvoice) };
}

const sumLines = (lines: { lineTotal: string }[]) => lines.reduce((total, line) => total + decimal(line.lineTotal), 0n);

function positiveDecimal(value: string): bigint | null {
  try {
    const amount = decimal(value);
    return amount > 0n ? amount : null;
  } catch (error) {
    if (error instanceof CatalogError) return null;
    throw error;
  }
}

function differsByMoreThanTolerance(calculated: bigint, declared: bigint) {
  const difference = calculated - declared;
  return difference > invoiceTolerance || difference < -invoiceTolerance;
}

export async function checkInvoicePurchase(db: Pool | PoolClient, input: InvoicePurchase) {
  const errors: PurchaseIssue[] = [];
  const issue = (line: number, field: string, code: string, message: string) => errors.push({ line, field, code, message });
  const inventory = input.lines ?? [];
  const expenses = input.expenseLines ?? [];
  const lineCount = inventory.length + expenses.length;
  if (lineCount < 1 || lineCount > 100) issue(0, 'lines', 'invalid_line_count', 'Incluye entre 1 y 100 líneas de artículos y gastos en total.');
  const invoiceNumber = input.invoiceNumber.trim();
  if (!invoiceNumber) issue(0, 'invoiceNumber', 'invalid_invoice_number', 'Indica el número de factura del proveedor.');
  const date = new Date(input.purchasedOn + 'T00:00:00Z');
  if (input.purchasedOn.startsWith('0000-') || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== input.purchasedOn)
    issue(0, 'purchasedOn', 'invalid_date', 'Indica una fecha de factura válida en formato AAAA-MM-DD.');
  const refs = await purchaseReferences(db, input);
  if (inventory.length && !input.warehouseId) issue(0, 'warehouseId', 'warehouse_required', 'Selecciona una bodega para los artículos de la factura.');
  else if (input.warehouseId && !refs.warehouse) issue(0, 'warehouseId', 'invalid_warehouse', 'La bodega no existe en la sucursal indicada.');
  if (!refs.supplier) issue(0, 'supplierId', 'invalid_supplier', 'El proveedor no existe en la sucursal indicada.');
  if (refs.supplier && invoiceNumber && (await db.query(`SELECT 1 FROM purchases p
    WHERE supplier_id=$1 AND lower(data->>'invoiceNumber')=lower($2)
      AND NOT EXISTS(SELECT 1 FROM purchase_voids v WHERE v.purchase_id=p.id)`, [input.supplierId, invoiceNumber])).rowCount)
    throw duplicateInvoice();

  const items = await purchaseItems(db, inventory);
  const duplicates = duplicateLines(inventory);
  const lines: CalculatedLine[] = [];
  const declaredLineTotals: bigint[] = [];
  for (const [index, { itemId, quantity, unitPrice, lineTotal }] of inventory.entries()) {
    const lineNumber = index + 1;
    if (duplicates[index]) issue(lineNumber, 'itemId', 'duplicate_item', 'Incluye cada artículo en una sola línea.');
    const declared = positiveDecimal(lineTotal);
    if (declared === null) issue(lineNumber, 'lineTotal', 'invalid_line_total', 'El total de la línea debe ser un decimal mayor que cero.');
    else declaredLineTotals.push(declared);
    const item = items.get(itemId);
    if (!item?.active) {
      issue(lineNumber, 'itemId', 'invalid_item', 'El artículo no existe o está archivado.');
      continue;
    }
    try {
      const line = calculateLine({ itemId, quantity, unitPrice, unit: item.baseUnit, conversion: null }, item.baseUnit, true);
      if (declared !== null) {
        line.declaredLineTotal = formatted(declared);
        if (differsByMoreThanTolerance(decimal(line.lineTotal), declared))
          issue(lineNumber, 'lineTotal', 'line_total_mismatch', 'El total de la línea no coincide con la cantidad por el costo unitario.');
      }
      lines.push(line);
    } catch (error) {
      if (!(error instanceof CatalogError)) throw error;
      issue(lineNumber, 'line', 'invalid_line', error.message);
    }
  }
  const expenseLines: ExpenseLine[] = [];
  for (const [index, expense] of expenses.entries()) {
    const line = inventory.length + index + 1;
    const concept = expense.concept.trim();
    const category = canonicalCategory(expense.category.trim());
    const amount = positiveDecimal(expense.lineTotal);
    if (!concept) issue(line, 'concept', 'invalid_expense_concept', 'Indica el concepto del gasto.');
    if (!category) issue(line, 'category', 'invalid_expense_category', 'Indica la categoría del gasto.');
    if (amount === null) issue(line, 'lineTotal', 'invalid_line_total', 'El total de la línea debe ser un decimal mayor que cero.');
    else {
      declaredLineTotals.push(amount);
      expenseLines.push({ concept, category, lineTotal: formatted(amount) });
    }
  }

  const inventoryTotal = lines.length === inventory.length ? sumLines(lines) : null;
  const expenseTotal = expenseLines.length === expenses.length ? sumLines(expenseLines) : null;
  const total = inventoryTotal === null || expenseTotal === null ? null : inventoryTotal + expenseTotal;
  const declaredTotal = positiveDecimal(input.total);
  const declaredLinesTotal = declaredLineTotals.length === lineCount ? declaredLineTotals.reduce((sum, value) => sum + value, 0n) : null;
  if (declaredTotal === null) issue(0, 'total', 'invalid_total', 'El total de la factura debe ser un decimal mayor que cero.');
  else if ((total !== null && differsByMoreThanTolerance(total, declaredTotal))
    || (declaredLinesTotal !== null && differsByMoreThanTolerance(declaredLinesTotal, declaredTotal)))
    issue(0, 'total', 'total_mismatch', 'El total de la factura debe coincidir con la suma de las líneas.');

  const totals = {
    currency: input.currency,
    total: total === null ? null : formatted(total),
    declaredTotal: declaredTotal === null ? null : formatted(declaredTotal),
    declaredLinesTotal: declaredLinesTotal === null ? null : formatted(declaredLinesTotal),
    ...(expenses.length ? {
      inventoryTotal: inventoryTotal === null ? null : formatted(inventoryTotal),
      expenseTotal: expenseTotal === null ? null : formatted(expenseTotal)
    } : {})
  };
  const invoice: Invoice | null = !errors.length && totals.total !== null && totals.declaredTotal !== null
    ? { invoiceNumber, paymentStatus: input.paymentStatus, notes: input.notes?.trim() || null,
      currency: input.currency, total: totals.total, declaredTotal: totals.declaredTotal, ...(expenses.length ? { expenseLines } : {}) }
    : null;
  return { errors, lines, totals, invoice, ...(expenses.length ? { expenseLines } : {}) };
}

// The caller holds the catalog lock and transaction for the purchase, its movements and audit.
export async function insertPurchase(db: PoolClient, actorId: string, input: PurchaseDetails & { warehouseId?: string }, lines: CalculatedLine[], paidAmount: string, reason: string, invoice?: Invoice, extras?: PurchaseExtras) {
  const id = randomUUID();
  const paymentMethod = input.paymentMethod.trim();
  const warehouseId = lines.length ? input.warehouseId ?? null : null;
  // Una factura anulada puede registrarse otra vez: cada registro anulado previo sube la revisión.
  const revision = invoice ? Number((await db.query<{ count: string }>(`SELECT count(*) FROM purchases
    WHERE supplier_id=$1 AND lower(data->>'invoiceNumber')=lower($2)`, [input.supplierId, invoice.invoiceNumber])).rows[0]!.count) : 0;
  try {
    await db.query(`INSERT INTO purchases(id,branch_id,warehouse_id,supplier_id,actor_id,paid_amount,payment_method,purchased_on,data)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [id, input.branchId, warehouseId, input.supplierId, actorId, paidAmount,
      paymentMethod, input.purchasedOn, JSON.stringify({ ...invoice, ...(revision ? { invoiceRevision: String(revision) } : {}), ...extras, lines })]);
  } catch (error) {
    if ((error as { constraint?: string }).constraint === 'purchases_supplier_invoice_unique') throw duplicateInvoice();
    throw error;
  }
  // Purchase prices are recorded on the lines. Inventory valuation continues to use reconciliation.
  for (const line of lines) {
    const lineId = randomUUID();
    await db.query(`INSERT INTO purchase_lines(id,purchase_id,item_id,quantity,base_quantity,unit,conversion,unit_price,line_total)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [lineId, id, line.itemId, line.quantity, line.baseQuantity, line.unit, JSON.stringify(line.conversion), line.unitPrice, line.lineTotal]);
    await db.query(`INSERT INTO inventory_movements(id,item_id,warehouse_id,kind,quantity,purchase_id,reason,entry)
      VALUES($1,$2,$3,'purchase',$4,$5,$6,$7)`, [randomUUID(), line.itemId, warehouseId, line.baseQuantity, id, reason,
      JSON.stringify({ purchaseId: id, lineId, quantity: line.quantity, unit: line.unit, conversion: line.conversion })]);
  }
  return { id, supplierId: input.supplierId, warehouseId, purchasedOn: input.purchasedOn, paymentMethod, paidAmount,
    ...invoice, ...extras, lines: lines.map(({ conversion: _conversion, ...line }) => line) };
}

// Turno abierto de la caja de la sucursal al que se carga una compra pagada con su efectivo.
async function openCashShift(db: PoolClient, branchId: string, shiftId: unknown) {
  if (typeof shiftId !== 'string' || !shiftId) throw new CatalogError('Elige el turno de caja del que sale el efectivo.');
  const shift = (await db.query<{ id: string; deviceId: string }>(`SELECT id,device_id AS "deviceId" FROM pos_shifts
    WHERE id=$1 AND branch_id=$2 AND closed_at IS NULL`, [shiftId, branchId])).rows[0];
  if (!shift) throw new ApiError(409, 'cash_shift_closed', 'El turno de caja ya se cerró. Actualiza el formulario para usar el turno abierto o elige otro medio de pago.');
  return shift;
}

/**
 * Salidas de caja que una compra puede tomar como pago ya hecho: gastos de la Caja (manuales) o la salida de una
 * compra con caja que se anuló sin devolver el dinero (turno ya cerrado). Nunca una salida corregida ni una ya
 * ligada a otra compra vigente. SQL compartido con la clasificación y las proyecciones.
 */
export const reusableCashOutflowSql = (m: string) => `${m}.class='expense'
  AND NOT EXISTS(SELECT 1 FROM pos_cash_movements r WHERE r.reverses_id=${m}.id)
  AND (coalesce(${m}.data->>'source','')<>'purchase' OR EXISTS(SELECT 1 FROM purchase_voids v WHERE v.purchase_id=${m}.data->>'purchaseId'))
  AND NOT EXISTS(SELECT 1 FROM cash_movement_purchases l WHERE l.movement_id=${m}.id AND NOT EXISTS(SELECT 1 FROM purchase_voids v WHERE v.purchase_id=l.purchase_id))`;
/** Una salida de caja ya pasada a una compra vigente (no debe contarse también como gasto). */
export const convertedCashOutflowSql = (m: string) => `EXISTS(SELECT 1 FROM cash_movement_purchases l WHERE l.movement_id=${m}.id
  AND NOT EXISTS(SELECT 1 FROM purchase_voids v WHERE v.purchase_id=l.purchase_id))`;

async function recordedCashOutflow(db: PoolClient, branchId: string, movementId: unknown) {
  if (typeof movementId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_:-]{0,127}$/.test(movementId)) throw new CatalogError('Elige la salida de caja que pagó esta compra.');
  const movement = (await db.query<{ id: string; amount: string }>(`SELECT m.id,m.amount::text AS amount FROM pos_cash_movements m
    WHERE m.id=$1 AND m.branch_id=$2 AND ${reusableCashOutflowSql('m')}`, [movementId, branchId])).rows[0];
  if (!movement) throw new ApiError(409, 'cash_outflow_unavailable', 'Esa salida de caja ya no se puede usar: ya está en otra compra, se corrigió o es de otra sucursal.');
  return movement;
}

/** Turnos abiertos de la sucursal que pueden pagar una compra con su efectivo. */
export async function openCashShifts(db: Pool | PoolClient, branchId: string) {
  return (await db.query(`SELECT s.id,d.name AS "deviceName",u.name AS "actorName",s.opened_at AS "openedAt",
    (s.opening_cash+(SELECT coalesce(sum(cash_applied),0) FROM pos_sales WHERE shift_id=s.id)
      +(SELECT coalesce(sum(cash_applied),0) FROM pos_refunds WHERE shift_id=s.id)
      +(SELECT coalesce(sum(cash_delta),0) FROM pos_cash_movements WHERE shift_id=s.id)
      +(SELECT coalesce(sum(cash_applied),0) FROM pos_payment_corrections WHERE shift_id=s.id))::text AS "expectedCash"
    FROM pos_shifts s JOIN devices d ON d.id=s.device_id JOIN app_users u ON u.id=s.actor_id
    WHERE s.branch_id=$1 AND s.closed_at IS NULL ORDER BY s.opened_at`, [branchId])).rows;
}

// Gastos que no son inventario (gas, transporte, reparaciones) registrados en la misma compra (Leo, 13-12-2026).
function catalogExpenseLines(input: unknown): ExpenseLine[] {
  if (input === undefined) return [];
  if (!Array.isArray(input)) throw new CatalogError('Revisa las líneas de gasto.');
  return input.map((line: Partial<Record<keyof ExpenseLine, unknown>>) => {
    const concept = typeof line?.concept === 'string' ? line.concept.trim() : '';
    const category = typeof line?.category === 'string' ? canonicalCategory(line.category.trim()) : '';
    const amount = typeof line?.lineTotal === 'string' ? positiveDecimal(line.lineTotal) : null;
    if (concept.length < 2 || concept.length > 120) throw new CatalogError('Indica el concepto de cada gasto.');
    if (category.length < 2 || category.length > 60) throw new CatalogError('Indica la categoría de cada gasto.');
    if (amount === null) throw new CatalogError('El valor de cada gasto debe ser mayor que cero.');
    return { concept, category, lineTotal: formatted(amount) };
  });
}

export async function createCatalogPurchase(db: PoolClient, actor: Actor, input: CatalogPurchase) {
  const actorId = actor.user.id;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.purchasedOn ?? '') || typeof input.paymentMethod !== 'string' || input.paymentMethod.trim().length < 2 || input.paymentMethod.length > 50)
    throw new CatalogError('Revisa fecha y medio de pago.');
  const inventory = input.lines ?? [];
  const expenseLines = catalogExpenseLines(input.expenseLines);
  if (!Array.isArray(inventory) || inventory.length + expenseLines.length < 1 || inventory.length + expenseLines.length > 100 || duplicateLines(inventory).some(Boolean))
    throw new CatalogError('Incluye artículos distintos o gastos en la compra (entre 1 y 100 líneas).');
  const { warehouseId, ...details } = input;
  const refs = await purchaseReferences(db, inventory.length ? { ...details, warehouseId } : details);
  if ((inventory.length && !refs.warehouse) || !refs.supplier) throw notFound();
  const items = await purchaseItems(db, inventory);
  const lines = inventory.map(line => {
    const item = items.get(line.itemId);
    if (!item) throw notFound();
    const { itemId, quantity, unit, conversion, unitPrice, lineTotal } = line;
    if (lineTotal === undefined) return calculateLine({ itemId, quantity, unit, conversion, unitPrice: unitPrice as string }, item.baseUnit);
    // Valor total de la factura: se guarda exacto y el precio por unidad de compra se redondea a 6 decimales.
    if (typeof lineTotal !== 'string' || typeof quantity !== 'string' || decimal(lineTotal) < 0n) throw new CatalogError('Cantidad y valor inválidos.');
    if (typeof unit !== 'string') throw new CatalogError('Selecciona un artículo y su unidad.');
    const baseQuantity = toBase(quantity, unit, item.baseUnit, conversion);
    if (decimal(quantity) <= 0n) throw new CatalogError('Cantidad y valor inválidos.');
    return { itemId, quantity, unit, conversion, unitPrice: divide(lineTotal, quantity), baseQuantity, lineTotal: formatted(decimal(lineTotal)) };
  });
  const total = sumLines(lines) + sumLines(expenseLines);
  if (decimal(input.paidAmount) !== total) throw new CatalogError('El importe pagado debe coincidir exactamente con la suma de artículos y gastos.');
  const extras: PurchaseExtras = expenseLines.length ? { expenseLines } : {};
  if (input.paymentMethod.trim() === CASH_RECORDED_PAYMENT) {
    const movement = await recordedCashOutflow(db, input.branchId, input.cashMovementId);
    if (decimal(movement.amount) !== total)
      throw new CatalogError(`El valor de la compra debe ser igual a la salida de caja ($${formatted(decimal(movement.amount))}).`);
    const purchase = await insertPurchase(db, actorId, input, lines, formatted(total), input.reason, undefined, { ...extras, recordedCashMovementId: movement.id });
    await db.query('INSERT INTO cash_movement_purchases(purchase_id,movement_id,actor_id) VALUES($1,$2,$3)', [purchase.id, movement.id, actorId]);
    return purchase;
  }
  if (input.paymentMethod.trim() !== CASH_DRAWER_PAYMENT) return insertPurchase(db, actorId, input, lines, formatted(total), input.reason, undefined, extras);
  // Pagada con el efectivo de la caja: la compra y la salida del turno se guardan juntas, en la misma transacción.
  requireAccess(actor, input.branchId, 'cash.movement');
  if (total <= 0n) throw new CatalogError('Una compra sin valor no saca efectivo de la caja; elige otro medio de pago.');
  const shift = await openCashShift(db, input.branchId, input.cashShiftId);
  const cash = { cashShiftId: shift.id, cashMovementId: randomUUID() };
  const purchase = await insertPurchase(db, actorId, input, lines, formatted(total), input.reason, undefined, { ...extras, ...cash });
  const supplier = (await db.query<{ name: string }>(`SELECT data->>'name' AS name FROM suppliers WHERE id=$1`, [input.supplierId])).rows[0]!.name;
  const what = lines.length ? 'Compra' : 'Gasto';
  await db.query(`INSERT INTO pos_cash_movements(id,shift_id,device_id,branch_id,actor_id,class,payment_method,amount,cash_delta,reverses_id,reason,occurred_at,data)
    VALUES($1,$2,$3,$4,$5,'expense','cash',$6,-$6::numeric,NULL,$7,now(),$8)`, [cash.cashMovementId, shift.id, shift.deviceId, input.branchId, actorId,
    formatted(total), `${what} a ${supplier}${expenseLines.length ? ': ' + expenseLines.map(e => e.concept).join(', ') : ''}`.slice(0, 500), JSON.stringify({ source: 'purchase', purchaseId: purchase.id })]);
  return purchase;
}

// Anula una compra sin borrarla: guarda el motivo y contrarresta cada entrada de
// inventario con un movimiento 'purchase_void'. La compra deja de sumar en informes.
// El llamador tiene el bloqueo 7301, así que la comprobación previa es definitiva.
export async function voidPurchase(db: PoolClient, actorId: string, input: { branchId: string; purchaseId: string; reason: string }) {
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (reason.length < 3 || reason.length > 500) throw new CatalogError('Indica el motivo de la anulación.');
  const purchase = (await db.query<{ id: string; paidAmount: string; cashMovementId: string | null }>(`SELECT id,paid_amount::text AS "paidAmount",
    data->>'cashMovementId' AS "cashMovementId" FROM purchases WHERE id=$1 AND branch_id=$2`,
    [input.purchaseId, input.branchId])).rows[0];
  if (!purchase) throw notFound();
  if ((await db.query('SELECT 1 FROM purchase_voids WHERE purchase_id=$1', [purchase.id])).rowCount)
    throw new ApiError(409, 'purchase_already_voided', 'Esta compra ya fue anulada.');
  const entries = (await db.query<{ id: string; item_id: string; warehouse_id: string; quantity: string }>(`SELECT id,item_id,warehouse_id,quantity::text
    FROM inventory_movements WHERE purchase_id=$1 AND kind='purchase' ORDER BY id`, [purchase.id])).rows;
  const id = randomUUID();
  await db.query('INSERT INTO purchase_voids(id,purchase_id,actor_id,reason,data) VALUES($1,$2,$3,$4,$5)',
    [id, purchase.id, actorId, reason, JSON.stringify({ paidAmount: purchase.paidAmount, movements: entries.length })]);
  for (const entry of entries)
    await db.query(`INSERT INTO inventory_movements(id,item_id,warehouse_id,kind,quantity,purchase_id,reverses_id,reason,entry)
      VALUES($1,$2,$3,'purchase_void',-$4::numeric,$5,$6,$7,$8)`, [randomUUID(), entry.item_id, entry.warehouse_id, entry.quantity, purchase.id, entry.id, reason,
      JSON.stringify({ purchaseId: purchase.id, voidId: id })]);
  const cashReturned = purchase.cashMovementId ? await returnCashToShift(db, actorId, purchase.cashMovementId, reason) : null;
  const voidedAt = (await db.query<{ createdAt: Date }>('SELECT created_at AS "createdAt" FROM purchase_voids WHERE id=$1', [id])).rows[0]!.createdAt;
  return { id, purchaseId: purchase.id, reason, paidAmount: purchase.paidAmount, voidedAt: voidedAt.toISOString(), reversedMovements: entries.length,
    ...(purchase.cashMovementId ? { cashReturned } : {}) };
}

// Si el turno del que salió el efectivo sigue abierto, la anulación devuelve el dinero a ese turno con una
// corrección de la salida. Si ya cerró, ese cierre no se reabre: el dinero se maneja por fuera (devuelve null).
async function returnCashToShift(db: PoolClient, actorId: string, movementId: string, reason: string) {
  const original = (await db.query(`SELECT m.* FROM pos_cash_movements m JOIN pos_shifts s ON s.id=m.shift_id
    WHERE m.id=$1 AND s.closed_at IS NULL AND NOT EXISTS(SELECT 1 FROM pos_cash_movements c WHERE c.reverses_id=m.id)`, [movementId])).rows[0];
  if (!original) return null;
  const id = randomUUID();
  await db.query(`INSERT INTO pos_cash_movements(id,shift_id,device_id,branch_id,actor_id,class,payment_method,amount,cash_delta,reverses_id,reason,occurred_at,data)
    VALUES($1,$2,$3,$4,$5,'correction','cash',$6,$6,$7,$8,now(),$9)`, [id, original.shift_id, original.device_id, original.branch_id, actorId,
    original.amount, movementId, `Compra anulada: ${reason}`.slice(0, 500), JSON.stringify({ source: 'purchase', purchaseId: original.data.purchaseId })]);
  return { shiftId: original.shift_id as string, movementId: id };
}
