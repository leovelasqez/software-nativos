import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { CatalogError, decimal, formatted, multiply, toBase } from '../catalog.ts';
import type { BaseUnit, Conversion } from '../catalog.ts';
import { ApiError, notFound } from './security.ts';

export type SupplierInput = { branchId: string; name: string; document?: string; contact?: string };
type PurchaseDetails = { branchId: string; supplierId: string; purchasedOn: string; paymentMethod: string };
type LineAmounts = { itemId: string; quantity: string; unitPrice: string };
type CatalogLine = LineAmounts & { unit: string; conversion: Conversion | null };
type CalculatedLine = CatalogLine & { baseQuantity: string; lineTotal: string; declaredLineTotal?: string };
type ExpenseLine = { concept: string; category: string; lineTotal: string };
export type CatalogPurchase = PurchaseDetails & { warehouseId: string; paidAmount: string; reason: string; lines: CatalogLine[] };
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

async function purchaseItems(db: Pool | PoolClient, lines: LineAmounts[]) {
  const { rows } = await db.query<{ id: string; baseUnit: BaseUnit; active: boolean }>(`SELECT id,base_unit AS "baseUnit",archived_at IS NULL AS active
    FROM inventory_items WHERE id=ANY($1::text[])`, [lines.map(line => line.itemId)]);
  return new Map(rows.map(item => [item.id, item]));
}

function duplicateLines(lines: LineAmounts[]) {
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
    const category = expense.category.trim();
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
export async function insertPurchase(db: PoolClient, actorId: string, input: PurchaseDetails & { warehouseId?: string }, lines: CalculatedLine[], paidAmount: string, reason: string, invoice?: Invoice) {
  const id = randomUUID();
  const paymentMethod = input.paymentMethod.trim();
  const warehouseId = lines.length ? input.warehouseId ?? null : null;
  // Una factura anulada puede registrarse otra vez: cada registro anulado previo sube la revisión.
  const revision = invoice ? Number((await db.query<{ count: string }>(`SELECT count(*) FROM purchases
    WHERE supplier_id=$1 AND lower(data->>'invoiceNumber')=lower($2)`, [input.supplierId, invoice.invoiceNumber])).rows[0]!.count) : 0;
  try {
    await db.query(`INSERT INTO purchases(id,branch_id,warehouse_id,supplier_id,actor_id,paid_amount,payment_method,purchased_on,data)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [id, input.branchId, warehouseId, input.supplierId, actorId, paidAmount,
      paymentMethod, input.purchasedOn, JSON.stringify({ ...invoice, ...(revision ? { invoiceRevision: String(revision) } : {}), lines })]);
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
    ...invoice, lines: lines.map(({ conversion: _conversion, ...line }) => line) };
}

export async function createCatalogPurchase(db: PoolClient, actorId: string, input: CatalogPurchase) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.purchasedOn ?? '') || typeof input.paymentMethod !== 'string' || input.paymentMethod.trim().length < 2 || input.paymentMethod.length > 50)
    throw new CatalogError('Revisa fecha y medio de pago.');
  if (!Array.isArray(input.lines) || input.lines.length < 1 || input.lines.length > 100 || duplicateLines(input.lines).some(Boolean))
    throw new CatalogError('Incluye líneas de artículos distintas para la compra.');
  const refs = await purchaseReferences(db, input);
  if (!refs.warehouse || !refs.supplier) throw notFound();
  const items = await purchaseItems(db, input.lines);
  const lines = input.lines.map(line => {
    const item = items.get(line.itemId);
    if (!item) throw notFound();
    const { itemId, quantity, unit, conversion, unitPrice } = line;
    return calculateLine({ itemId, quantity, unit, conversion, unitPrice }, item.baseUnit);
  });
  const total = sumLines(lines);
  if (decimal(input.paidAmount) !== total) throw new CatalogError('El importe pagado debe coincidir exactamente con las líneas.');
  return insertPurchase(db, actorId, input, lines, formatted(total), input.reason);
}

// Anula una compra sin borrarla: guarda el motivo y contrarresta cada entrada de
// inventario con un movimiento 'purchase_void'. La compra deja de sumar en informes.
// El llamador tiene el bloqueo 7301, así que la comprobación previa es definitiva.
export async function voidPurchase(db: PoolClient, actorId: string, input: { branchId: string; purchaseId: string; reason: string }) {
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (reason.length < 3 || reason.length > 500) throw new CatalogError('Indica el motivo de la anulación.');
  const purchase = (await db.query<{ id: string; paidAmount: string }>(`SELECT id,paid_amount::text AS "paidAmount" FROM purchases WHERE id=$1 AND branch_id=$2`,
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
  const voidedAt = (await db.query<{ createdAt: Date }>('SELECT created_at AS "createdAt" FROM purchase_voids WHERE id=$1', [id])).rows[0]!.createdAt;
  return { id, purchaseId: purchase.id, reason, paidAmount: purchase.paidAmount, voidedAt: voidedAt.toISOString(), reversedMovements: entries.length };
}
