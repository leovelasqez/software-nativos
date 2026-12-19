import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { audit, transaction } from './db.ts';
import type { Actor } from './db.ts';
import { ApiError, authenticate, requireAccess } from './security.ts';
import { categoryText, expenseCategoryFor } from '../classification.ts';
import { calculatorFields, calculatorResults, daysInMonth, FIXED_EXPENSES, forecastMonth, profitAndLoss, PRODUCT_MARGIN_GOAL } from '../projections.ts';
import type { ForecastInput } from '../projections.ts';
import { consumption, decimal, multiply, formatted } from '../catalog.ts';
import type { Recipe } from '../catalog.ts';
import { warehouseCosts } from './catalog-api.ts';
import { convertedCashOutflowSql } from './purchase-operations.ts';
import { xlsx } from './xlsx.ts';

// Calculadora de proyecciones (Leo, 14 y 16-12-2026): el mes de cada sucursal con sus datos reales.
// Solo los dueños (Leo y Brenda) lo ven, como el resto de costos.

const monthPattern = '^20[0-9]{2}-(0[1-9]|1[0-2])$';
/** Nativos empezó en diciembre de 2026: no hay reportes de meses anteriores (respuesta 9 de Leo). */
export const FIRST_MONTH = '2026-12';
const toPesos = (value: string | number | null | undefined) => Number(value ?? 0);
type Db = Pool | PoolClient;

function ownerOf(actor: Actor, branches: string[], action: 'cost.read' | 'cost.write') {
  if (actor.user.role !== 'owner') throw new ApiError(403, 'cost_denied', 'Las proyecciones son solo para los dueños.');
  if (!branches.length) throw new ApiError(400, 'branch_required', 'Selecciona una sucursal.');
  for (const branch of branches) requireAccess(actor, branch, action);
}

export function bogotaMonth(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota', year: 'numeric', month: '2-digit' }).format(date);
}
export function nextMonth(month: string) {
  const [year, m] = month.split('-').map(Number) as [number, number];
  return m === 12 ? `${year + 1}-01` : `${year}-${String(m + 1).padStart(2, '0')}`;
}
export function previousMonth(month: string) {
  const [year, m] = month.split('-').map(Number) as [number, number];
  return m === 1 ? `${year - 1}-12` : `${year}-${String(m - 1).padStart(2, '0')}`;
}
function checkMonth(month: string, now: Date) {
  if (month < FIRST_MONTH) throw new ApiError(400, 'month_before_start', 'Los reportes empiezan en diciembre de 2026.');
  if (month > bogotaMonth(now)) throw new ApiError(400, 'future_month', 'Ese mes todavía no empieza.');
}

/** Valor del inventario de las bodegas de las sucursales en un instante, con el costo vigente ese día (último precio de compra). */
async function inventoryValue(db: Db, branches: string[], instant: string) {
  const rows = (await db.query<{ item_id: string; name: string; quantity: string; unit_cost: string | null }>(`
    WITH balances AS (
      SELECT m.warehouse_id,m.item_id,sum(m.quantity) AS quantity FROM inventory_movements m JOIN warehouses w ON w.id=m.warehouse_id
      WHERE w.branch_id=ANY($1::text[]) AND m.created_at<$2::timestamptz GROUP BY m.warehouse_id,m.item_id HAVING sum(m.quantity)<>0)
    SELECT b.item_id,i.name,b.quantity::text,coalesce(latest.unit_cost,initial.unit_cost)::text AS unit_cost FROM balances b JOIN inventory_items i ON i.id=b.item_id
    LEFT JOIN LATERAL (SELECT c.unit_cost FROM (
        SELECT r.unit_cost,r.effective_from AS day,r.created_at,r.id FROM inventory_cost_reconciliations r
          WHERE r.warehouse_id=b.warehouse_id AND r.item_id=b.item_id AND r.effective_from<=($2::timestamptz AT TIME ZONE 'America/Bogota')::date AND r.created_at<$2::timestamptz
        UNION ALL
        SELECT round(l.line_total/l.base_quantity,6),p.purchased_on,p.created_at,l.id FROM purchase_lines l JOIN purchases p ON p.id=l.purchase_id
          WHERE p.warehouse_id=b.warehouse_id AND l.item_id=b.item_id AND p.purchased_on<=($2::timestamptz AT TIME ZONE 'America/Bogota')::date AND p.created_at<$2::timestamptz
            AND NOT EXISTS(SELECT 1 FROM inventory_movements pm JOIN inventory_movements rv ON rv.reverses_id=pm.id WHERE pm.purchase_id=p.id AND pm.item_id=l.item_id)
      ) c ORDER BY c.day DESC,c.created_at DESC,c.id DESC LIMIT 1) latest ON true
    LEFT JOIN LATERAL (SELECT m.unit_cost FROM inventory_movements m
      WHERE m.item_id=b.item_id AND m.warehouse_id=b.warehouse_id AND m.kind='initial' AND m.created_at<$2::timestamptz
        AND NOT EXISTS(SELECT 1 FROM inventory_movements reversal WHERE reversal.reverses_id=m.id)
      ORDER BY m.created_at DESC,m.id DESC LIMIT 1) initial ON true`, [branches, instant])).rows;
  let value = 0; const negative = new Set<string>(); const withoutCost = new Set<string>();
  for (const row of rows) {
    const quantity = Number(row.quantity);
    // Un saldo negativo es un error de inventario (falta un inicial o un conteo): no resta valor, se avisa.
    if (quantity < 0) { negative.add(row.name); continue; }
    if (row.unit_cost === null) { withoutCost.add(row.name); continue; }
    value += quantity * Number(row.unit_cost);
  }
  return { value, negativeItems: [...negative].sort(), itemsWithoutCost: [...withoutCost].sort() };
}

/** Lo que se guarda al cerrar un mes de una sucursal, y lo que se calcula en vivo para uno abierto. */
export type BranchMonth = {
  version: 1;
  sales: number; employees: number | null; expenses: Record<string, number>; purchases: Record<string, number>;
  inventoryStart: number; inventoryEnd: number; inventoryStartSource: 'closed' | 'live';
  counts: { sales: number; refunds: number };
  warnings: { unclassifiedExpenses: number; unclassifiedPurchases: number; negativeItems: string[]; itemsWithoutCost: string[] };
  asOf: string;
};
type CloseRow = { id: string; data: BranchMonth; closedAt: string; closedBy: string };

async function activeClose(db: Db, branchId: string, month: string) {
  return (await db.query<CloseRow>(`SELECT c.id,c.data,c.closed_at AS "closedAt",u.name AS "closedBy" FROM projection_month_closes c JOIN app_users u ON u.id=c.actor_id
    WHERE c.branch_id=$1 AND c.month=$2::date AND c.reopened_at IS NULL`, [branchId, `${month}-01`])).rows[0] ?? null;
}

/** Ventas (respuesta 3): sin IVA, sin propinas, con domicilios. Cobrado − propina, menos devoluciones del rango − su propina. */
async function salesIn(db: Db, branches: string[], start: string, end: string) {
  const range = [branches, start, end];
  const sales = (await db.query<{ total: string; count: string }>(`SELECT coalesce(sum((data->>'total')::numeric-coalesce((data->>'tipPaid')::numeric,0)),0)::text AS total,count(*)::text AS count
    FROM pos_sales WHERE branch_id=ANY($1::text[]) AND occurred_at>=$2::timestamptz AND occurred_at<$3::timestamptz`, range)).rows[0]!;
  const refunds = (await db.query<{ total: string; count: string }>(`SELECT coalesce(sum((r.data->>'total')::numeric-coalesce((r.data->>'tip')::numeric,0)),0)::text AS total,count(*)::text AS count
    FROM pos_refunds r JOIN pos_sales s ON s.id=r.sale_id WHERE s.branch_id=ANY($1::text[])
      AND to_timestamp((r.data->>'occurredAtMs')::double precision/1000)>=$2::timestamptz AND to_timestamp((r.data->>'occurredAtMs')::double precision/1000)<$3::timestamptz`, range)).rows[0]!;
  return { sales: toPesos(sales.total) - toPesos(refunds.total), count: Number(sales.count), refunds: Number(refunds.count) };
}

/** El mes de una sucursal calculado con los datos de hoy. */
async function liveBranchMonth(db: Db, branchId: string, month: string, now: Date): Promise<BranchMonth> {
  const branches = [branchId];
  const from = `${month}-01`, to = `${nextMonth(month)}-01`;
  const bounds = (await db.query<{ start: Date; end: Date }>(`SELECT ($1::date::timestamp AT TIME ZONE 'America/Bogota') AS start,($2::date::timestamp AT TIME ZONE 'America/Bogota') AS "end"`, [from, to])).rows[0]!;
  // Mes en curso: hasta el reloj de la base (microsegundos), nunca antes de lo ya registrado aunque el reloj del proceso vaya atrás.
  const endInstant = month === bogotaMonth(now)
    ? (await db.query<{ t: string }>(`SELECT to_char(greatest($1::timestamptz, clock_timestamp()) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS t`, [now.toISOString()])).rows[0]!.t
    : bounds.end.toISOString();
  const range = [branches, bounds.start.toISOString(), bounds.end.toISOString()];

  const sold = await salesIn(db, branches, bounds.start.toISOString(), bounds.end.toISOString());

  // Gastos: los registrados en Compras (por la fecha de compra) y los de la Caja (por su hora).
  const aliases = new Map((await db.query<{ alias: string; category: string }>('SELECT alias,category FROM expense_category_aliases')).rows.map(r => [r.alias, r.category]));
  const expenses: Record<string, number> = {}; let unclassifiedExpenses = 0;
  const add = (bucket: Record<string, number>, key: string, value: number) => { bucket[key] = (bucket[key] ?? 0) + value; };
  const purchaseExpenses = (await db.query<{ category: string; amount: string }>(`SELECT e.line->>'category' AS category,e.line->>'lineTotal' AS amount FROM purchases p
    CROSS JOIN LATERAL jsonb_array_elements(coalesce(p.data->'expenseLines','[]'::jsonb)) AS e(line)
    WHERE p.branch_id=ANY($1::text[]) AND p.purchased_on>=$2::date AND p.purchased_on<$3::date AND NOT EXISTS(SELECT 1 FROM purchase_voids v WHERE v.purchase_id=p.id)`, [branches, from, to])).rows;
  for (const line of purchaseExpenses) {
    const key = expenseCategoryFor(line.category)?.key ?? aliases.get(categoryText(line.category));
    if (key) add(expenses, key, toPesos(line.amount)); else { unclassifiedExpenses += toPesos(line.amount); add(expenses, 'otrosGastos', toPesos(line.amount)); }
  }
  const cashExpenses = (await db.query<{ category: string | null; amount: string }>(`SELECT coalesce(m.data->>'category',c.category) AS category,m.amount::text AS amount
    FROM pos_cash_movements m LEFT JOIN cash_movement_categories c ON c.movement_id=m.id
    WHERE m.branch_id=ANY($1::text[]) AND m.class='expense' AND coalesce(m.data->>'source','')<>'purchase' AND m.occurred_at>=$2::timestamptz AND m.occurred_at<$3::timestamptz
      AND NOT EXISTS(SELECT 1 FROM pos_cash_movements r WHERE r.reverses_id=m.id) AND NOT ${convertedCashOutflowSql('m')}`, range)).rows;
  for (const line of cashExpenses) {
    if (line.category) add(expenses, line.category, toPesos(line.amount)); else { unclassifiedExpenses += toPesos(line.amount); add(expenses, 'otrosGastos', toPesos(line.amount)); }
  }

  // Compras de inventario por tipo de costo del artículo (respuesta 5).
  const purchases: Record<string, number> = {}; let unclassifiedPurchases = 0;
  for (const line of (await db.query<{ category: string | null; amount: string }>(`SELECT c.category,sum(l.line_total)::text AS amount FROM purchase_lines l JOIN purchases p ON p.id=l.purchase_id
    LEFT JOIN inventory_item_cost_categories c ON c.item_id=l.item_id
    WHERE p.branch_id=ANY($1::text[]) AND p.purchased_on>=$2::date AND p.purchased_on<$3::date AND NOT EXISTS(SELECT 1 FROM purchase_voids v WHERE v.purchase_id=p.id)
    GROUP BY c.category`, [branches, from, to])).rows) {
    if (line.category) add(purchases, line.category, toPesos(line.amount)); else { unclassifiedPurchases += toPesos(line.amount); add(purchases, 'otrosCostos', toPesos(line.amount)); }
  }

  // El inventario inicial es el final congelado del mes anterior si ese mes se cerró; si no, el valor en vivo.
  const previous = month > FIRST_MONTH ? await activeClose(db, branchId, previousMonth(month)) : null;
  const start = previous ? { value: previous.data.inventoryEnd, negativeItems: [], itemsWithoutCost: [] } : await inventoryValue(db, branches, bounds.start.toISOString());
  const end = await inventoryValue(db, branches, endInstant);
  const employees = (await db.query<{ employees: number | null }>('SELECT employees FROM projection_month_inputs WHERE branch_id=$1 AND month=$2::date', [branchId, from])).rows[0]?.employees ?? null;
  return {
    version: 1, sales: sold.sales, employees, expenses, purchases,
    inventoryStart: start.value, inventoryEnd: end.value, inventoryStartSource: previous ? 'closed' : 'live',
    counts: { sales: sold.count, refunds: sold.refunds },
    warnings: {
      unclassifiedExpenses, unclassifiedPurchases,
      negativeItems: [...new Set([...start.negativeItems, ...end.negativeItems])].sort(),
      itemsWithoutCost: [...new Set([...start.itemsWithoutCost, ...end.itemsWithoutCost])].sort(),
    },
    asOf: endInstant,
  };
}

const sumRecords = (records: Record<string, number>[]) => {
  const out: Record<string, number> = {};
  for (const r of records) for (const [k, v] of Object.entries(r)) out[k] = (out[k] ?? 0) + v;
  return out;
};

/** Cuántos meses cerrados se promedian para el % de costo y los gastos fijos de la proyección. */
const REFERENCE_MONTHS = 3;

/** Base de la proyección del mes: el ritmo de venta, el % de costo y los gastos fijos de los últimos meses cerrados. */
async function forecastInput(db: Db, branches: string[], month: string, now: Date, input: { days: number; sales: number; expenses: Record<string, number> }, monthCostRate: number): Promise<ForecastInput & { costRateSource: 'closed' | 'month'; referenceMonths: string[] }> {
  const closes = (await db.query<{ branch_id: string; month: string; data: BranchMonth }>(`SELECT branch_id,to_char(month,'YYYY-MM') AS month,data FROM (
      SELECT c.*,row_number() OVER (PARTITION BY c.branch_id ORDER BY c.month DESC) AS n FROM projection_month_closes c
      WHERE c.branch_id=ANY($1::text[]) AND c.month<$2::date AND c.reopened_at IS NULL) ranked WHERE n<=$3`, [branches, `${month}-01`, REFERENCE_MONTHS])).rows;
  const referenceMonths = [...new Set(closes.map(c => c.month))].sort();
  let fixedReference: Record<string, number> | null = null;
  if (closes.length) {
    fixedReference = {};
    for (const branchId of branches) {
      const own = closes.filter(c => c.branch_id === branchId);
      for (const key of FIXED_EXPENSES) fixedReference[key] = (fixedReference[key] ?? 0) + (own.length ? own.reduce((a, c) => a + (c.data.expenses[key] ?? 0), 0) / own.length : 0);
    }
  }
  const closedSales = closes.reduce((a, c) => a + c.data.sales, 0);
  const closedCost = closes.reduce((a, c) => a + c.data.inventoryStart + Object.values(c.data.purchases).reduce((x, y) => x + y, 0) - c.data.inventoryEnd, 0);
  const current = month === bogotaMonth(now);
  const base = { days: input.days, sales: input.sales, expenses: input.expenses, fixedReference, referenceMonths };
  if (!current) return { ...base, completedDays: input.days, salesCompleted: input.sales, elapsedDays: input.days, costRate: monthCostRate, costRateSource: 'month' };
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const elapsedDays = Number(today.slice(8, 10));
  const bounds = (await db.query<{ start: Date; today: Date }>(`SELECT ($1::date::timestamp AT TIME ZONE 'America/Bogota') AS start,($2::date::timestamp AT TIME ZONE 'America/Bogota') AS today`, [`${month}-01`, today])).rows[0]!;
  const salesCompleted = elapsedDays > 1 ? (await salesIn(db, branches, bounds.start.toISOString(), bounds.today.toISOString())).sales : 0;
  const useClosed = closedSales > 0;
  return { ...base, completedDays: elapsedDays - 1, salesCompleted, elapsedDays, costRate: useClosed ? closedCost / closedSales * 100 : monthCostRate, costRateSource: useClosed ? 'closed' : 'month' };
}

export async function monthProjection(db: Db, branches: string[], month: string, now = new Date()) {
  checkMonth(month, now);
  const parts = await Promise.all(branches.map(async branchId => {
    const close = await activeClose(db, branchId, month);
    return { branchId, close, data: close ? close.data : await liveBranchMonth(db, branchId, month, now) };
  }));
  const data = parts.map(p => p.data);
  const days = daysInMonth(month);
  const employees = data.every(d => d.employees !== null) ? data.reduce((a, d) => a + d.employees!, 0) : null;
  const input = {
    days, sales: data.reduce((a, d) => a + d.sales, 0), employees,
    expenses: sumRecords(data.map(d => d.expenses)), purchases: sumRecords(data.map(d => d.purchases)),
    inventoryStart: data.reduce((a, d) => a + d.inventoryStart, 0), inventoryEnd: data.reduce((a, d) => a + d.inventoryEnd, 0),
  };
  const fields = calculatorFields(input);
  const closed = parts.every(p => p.close !== null);
  const pnl = profitAndLoss(input);
  const base = await forecastInput(db, branches, month, now, input, pnl.metrics.find(m => m.key === 'costoProduccion')!.value);
  return {
    month, branchIds: branches, partial: month === bogotaMonth(now) && !closed, closed, canClose: month < bogotaMonth(now),
    from: `${month}-01`, to: `${nextMonth(month)}-01`, days, asOf: data.map(d => d.asOf).sort().at(-1)!,
    closes: Object.fromEntries(parts.map(p => [p.branchId, p.close ? { closedAt: p.close.closedAt, closedBy: p.close.closedBy } : null])),
    inventoryStartFromClose: data.every(d => d.inventoryStartSource === 'closed'),
    counts: { sales: data.reduce((a, d) => a + d.counts.sales, 0), refunds: data.reduce((a, d) => a + d.counts.refunds, 0) },
    calculator: { fields, results: calculatorResults(fields, days) },
    profitAndLoss: pnl,
    forecast: { input: base, result: forecastMonth(base) },
    employees,
    employeesByBranch: Object.fromEntries(parts.map(p => [p.branchId, p.data.employees])),
    manual: ['numEmpleados'],
    warnings: {
      unclassifiedExpenses: data.reduce((a, d) => a + d.warnings.unclassifiedExpenses, 0),
      unclassifiedPurchases: data.reduce((a, d) => a + d.warnings.unclassifiedPurchases, 0),
      negativeItems: [...new Set(data.flatMap(d => d.warnings.negativeItems))].sort(),
      itemsWithoutCost: [...new Set(data.flatMap(d => d.warnings.itemsWithoutCost))].sort(),
    },
  };
}
export type MonthProjection = Awaited<ReturnType<typeof monthProjection>>;

function monthsUntil(now: Date, count: number) {
  const months: string[] = [];
  for (let m = bogotaMonth(now); m >= FIRST_MONTH && months.length < count; m = previousMonth(m)) months.unshift(m);
  return months;
}
const summaryOf = (p: MonthProjection) => ({
  month: p.month, closed: p.closed, partial: p.partial, ventas: p.profitAndLoss.ventas, costoVendido: p.profitAndLoss.costoVendido,
  totalGastos: p.profitAndLoss.totalGastos, utilidadNeta: p.profitAndLoss.utilidadNeta, inventarioFinal: p.profitAndLoss.inventarioFinal,
  margenNeto: p.profitAndLoss.metrics.find(m => m.key === 'margenNeto')!.value, costoProduccion: p.profitAndLoss.metrics.find(m => m.key === 'costoProduccion')!.value,
});

async function branchNames(db: Db, ids: string[]) {
  return new Map((await db.query<{ id: string; name: string }>('SELECT id,name FROM branches WHERE id=ANY($1::text[])', [ids])).rows.map(r => [r.id, r.name]));
}

/** Margen de cada producto con receta activa: precio contra el costo de su receta al último precio de compra de la bodega de venta. */
export async function productMargins(db: Db, branchId: string) {
  const warehouse = (await db.query<{ id: string }>('SELECT id FROM warehouses WHERE branch_id=$1 AND is_default', [branchId])).rows[0];
  if (!warehouse) throw new ApiError(404, 'not_found', 'La sucursal no tiene bodega de venta.');
  const costs = new Map((await warehouseCosts(db, warehouse.id, '', 100_000)).map(r => [r.itemId, r.unitCost]));
  const names = new Map((await db.query<{ id: string; name: string }>('SELECT id,name FROM inventory_items')).rows.map(r => [r.id, r.name]));
  const rows = (await db.query<{ id: string; name: string; category: string; price: string; recipe: Recipe }>(`SELECT p.id,v.data->>'name' AS name,coalesce(v.data->>'category','') AS category,v.data->>'price' AS price,r.data AS recipe
    FROM catalog_products p JOIN product_versions v ON v.product_id=p.id AND v.version=p.current_version
    JOIN recipe_versions r ON r.product_id=p.id AND r.version=p.active_recipe_version WHERE p.archived_at IS NULL ORDER BY v.data->>'name'`)).rows;
  const items = rows.map(row => {
    let total = 0n; const missing: string[] = [];
    try {
      for (const line of consumption(row.recipe).items) {
        const unitCost = costs.get(line.itemId);
        if (unitCost === null || unitCost === undefined) { missing.push(names.get(line.itemId) ?? line.itemId); continue; }
        total += decimal(multiply(line.quantity, unitCost));
      }
    } catch { missing.push('Receta sin consumo validado'); }
    const price = Number(row.price); const cost = missing.length ? null : Number(formatted(total));
    const margin = cost === null || price <= 0 ? null : (price - cost) / price * 100;
    return { productId: row.id, name: row.name, category: row.category, price, cost, margin, ok: margin === null ? null : margin >= PRODUCT_MARGIN_GOAL, missing };
  });
  items.sort((a, b) => (a.margin ?? Infinity) - (b.margin ?? Infinity) || a.name.localeCompare(b.name, 'es'));
  return { branchId, goal: PRODUCT_MARGIN_GOAL, items };
}

function projectionWorkbook(p: MonthProjection, branchLabel: string) {
  const f = p.calculator.fields; const r = p.calculator.results; const s = p.profitAndLoss;
  const pct = (v: number) => Math.round(v * 10) / 10;
  return xlsx([
    { name: 'Para la calculadora', rows: [
      ['Campo', 'Valor'], ['Sucursal', branchLabel], ['Mes de análisis', p.month], ['Ventas del mes', f.ventasMes], ['Número de empleados (escrito a mano)', f.numEmpleados ?? ''],
      ...f.gastos.map(g => [g.label, g.value]), ...f.costos.map(c => [`Costo: ${c.label}`, c.value]),
      ['Inventario', f.inventario], ['Días objetivo inventario', f.diasObjetivoInventario],
      [], ['Lo que mostrará la calculadora', ''], ['Total gastos', r.totalGastos], ['Total costos', r.totalCostos], ['% costos', pct(r.pctCostos)],
      ['Utilidad bruta (suma el inventario)', r.utilidadBruta], ['Utilidad operacional', r.utilidadOperacional], ['Utilidad neta', r.utilidadNeta],
      ['Utilidad neta − inventario', r.utilidadNetaMenosInv], ['% utilidad neta − inventario', pct(r.ratioUtilInvVentas)],
    ] },
    { name: 'Estado de resultados', rows: [
      ['Concepto', 'Valor'], ['Ventas', s.ventas], ['Promedio por día', Math.round(s.promedioVentaDia)], ['Inventario inicial', s.inventarioInicial], ['Compras del mes', s.compras],
      ['Inventario final', s.inventarioFinal], ['Costo de lo vendido', s.costoVendido], ['Utilidad bruta', s.utilidadBruta], ['Gastos operacionales', s.gastosOp],
      ['Utilidad operacional', s.utilidadOperacional], ['Gastos no operacionales', s.gastosNoOp], ['Utilidad neta', s.utilidadNeta], ['Inventario sugerido', Math.round(s.inventarioSugerido)],
    ] },
    { name: 'Metas', rows: [['Métrica', '% de las ventas', 'Meta', 'Estado'],
      ...s.metrics.map(m => [m.label, pct(m.value), `${m.comparison === 'lt' ? 'menor a' : 'mayor a'} ${m.target} %`, m.ok ? 'Cumple' : 'No cumple']),
      [], ['Participación dentro de las compras', '%', 'Meta', 'Estado'],
      ...s.costShare.map(m => [m.label, pct(m.value), `menor a ${m.target} %`, m.ok ? 'Cumple' : 'No cumple'])] },
    { name: 'Contexto', rows: [['Dato', 'Valor'], ['Sucursal', branchLabel], ['Mes', p.month], ['Estado', p.closed ? 'Mes cerrado (copia fija)' : p.partial ? 'Mes en curso' : 'Mes abierto'],
      ['Cifras hasta', p.asOf], ['Ventas', p.counts.sales], ['Devoluciones', p.counts.refunds],
      ['Gastos sin clasificar', p.warnings.unclassifiedExpenses], ['Compras sin clasificar', p.warnings.unclassifiedPurchases],
      ['Artículos con existencias negativas', p.warnings.negativeItems.join(', ')], ['Artículos sin costo', p.warnings.itemsWithoutCost.join(', ')]] },
  ]);
}

/** clock: reloj para decidir qué mes está en curso (las pruebas lo adelantan para cerrar un mes). */
export function registerProjections(app: FastifyInstance, pool: Pool, clock: () => Date = () => new Date()) {
  const branchSchema = { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$' };
  const monthSchema = { type: 'string', pattern: monthPattern };
  const scope = (actor: Actor, branchId: string) => branchId === 'all' ? actor.user.branch_ids : [branchId];
  const query = { querystring: { type: 'object', additionalProperties: false, required: ['branchId', 'month'], properties: { branchId: branchSchema, month: monthSchema } } };

  app.get('/api/projections', { schema: query }, async req => {
    const actor = await authenticate(pool, req); const q = req.query as { branchId: string; month: string };
    const branches = scope(actor, q.branchId); ownerOf(actor, branches, 'cost.read');
    return monthProjection(pool, branches, q.month, clock());
  });

  app.get('/api/projections/export', { schema: query }, async (req, reply) => {
    const actor = await authenticate(pool, req); const q = req.query as { branchId: string; month: string };
    const branches = scope(actor, q.branchId); ownerOf(actor, branches, 'cost.read');
    const projection = await monthProjection(pool, branches, q.month, clock());
    const names = await branchNames(pool, branches);
    const label = q.branchId === 'all' ? 'Todas las sucursales' : names.get(q.branchId) ?? q.branchId;
    return reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', `attachment; filename="nativos-proyecciones-${q.branchId}-${q.month}.xlsx"`).send(projectionWorkbook(projection, label));
  });

  // Comparar: las sucursales lado a lado en un mes.
  app.get('/api/projections/compare', { schema: { querystring: { type: 'object', additionalProperties: false, required: ['month'], properties: { month: monthSchema } } } }, async req => {
    const actor = await authenticate(pool, req); const q = req.query as { month: string };
    const branches = actor.user.branch_ids; ownerOf(actor, branches, 'cost.read');
    const names = await branchNames(pool, branches);
    const each = await Promise.all(branches.map(async id => ({ branchId: id, name: names.get(id) ?? id, projection: await monthProjection(pool, [id], q.month, clock()) })));
    const total = await monthProjection(pool, branches, q.month, clock());
    const view = (p: MonthProjection) => ({ ...summaryOf(p), profitAndLoss: p.profitAndLoss, employees: p.employees });
    return { month: q.month, branches: each.sort((a, b) => a.name.localeCompare(b.name, 'es')).map(b => ({ branchId: b.branchId, name: b.name, ...view(b.projection) })), total: view(total) };
  });

  // Mes a mes: los últimos 12 meses (desde diciembre de 2026) de una sucursal o de todas.
  app.get('/api/projections/history', { schema: { querystring: { type: 'object', additionalProperties: false, required: ['branchId'], properties: { branchId: branchSchema } } } }, async req => {
    const actor = await authenticate(pool, req); const q = req.query as { branchId: string };
    const branches = scope(actor, q.branchId); ownerOf(actor, branches, 'cost.read');
    const months = monthsUntil(clock(), 12);
    const items = [];
    for (const month of months) items.push(summaryOf(await monthProjection(pool, branches, month, clock())));
    return { branchId: q.branchId, items };
  });

  app.get('/api/projections/product-margins', { schema: { querystring: { type: 'object', additionalProperties: false, required: ['branchId'], properties: { branchId: branchSchema } } } }, async req => {
    const actor = await authenticate(pool, req); const q = req.query as { branchId: string };
    if (q.branchId === 'all') throw new ApiError(400, 'branch_required', 'Elige una sucursal: el costo depende de su bodega.');
    ownerOf(actor, [q.branchId], 'cost.read');
    return productMargins(pool, q.branchId);
  });

  app.put('/api/projections/inputs', { schema: { body: { type: 'object', additionalProperties: false, required: ['branchId', 'month', 'employees'],
    properties: { branchId: branchSchema, month: monthSchema, employees: { anyOf: [{ type: 'integer', minimum: 0, maximum: 1000 }, { type: 'null' }] } } } } },
  req => transaction(pool, async c => {
    await c.query('SELECT pg_advisory_xact_lock(7301)');
    const actor = await authenticate(c, req); const b = req.body as { branchId: string; month: string; employees: number | null };
    ownerOf(actor, [b.branchId], 'cost.write'); checkMonth(b.month, clock());
    if (await activeClose(c, b.branchId, b.month)) throw new ApiError(409, 'month_closed', 'Ese mes está cerrado. Reábrelo para cambiar el número de empleados.');
    await c.query(`INSERT INTO projection_month_inputs(branch_id,month,employees,actor_id) VALUES($1,$2::date,$3,$4)
      ON CONFLICT (branch_id,month) DO UPDATE SET employees=EXCLUDED.employees,actor_id=EXCLUDED.actor_id,updated_at=now()`, [b.branchId, `${b.month}-01`, b.employees, actor.user.id]);
    await audit(c, actor, 'classification.projection_input', 'Dato manual del mes para proyecciones', { month: b.month, employees: b.employees }, b.branchId, [b.branchId]);
    return { branchId: b.branchId, month: b.month, employees: b.employees };
  }));

  // Cerrar mes: congela el reporte de la sucursal. Solo meses que ya terminaron.
  app.post('/api/projections/close', { schema: { body: { type: 'object', additionalProperties: false, required: ['branchId', 'month'], properties: { branchId: branchSchema, month: monthSchema } } } },
  req => transaction(pool, async c => {
    await c.query('SELECT pg_advisory_xact_lock(7301)');
    const actor = await authenticate(c, req); const b = req.body as { branchId: string; month: string }; const now = clock();
    ownerOf(actor, [b.branchId], 'cost.write'); checkMonth(b.month, now);
    if (b.month >= bogotaMonth(now)) throw new ApiError(409, 'month_open', 'Solo se cierra un mes que ya terminó.');
    if (await activeClose(c, b.branchId, b.month)) throw new ApiError(409, 'month_closed', 'Ese mes ya está cerrado.');
    const data = await liveBranchMonth(c, b.branchId, b.month, now);
    await c.query('INSERT INTO projection_month_closes(id,branch_id,month,data,actor_id) VALUES($1,$2,$3::date,$4,$5)', [randomUUID(), b.branchId, `${b.month}-01`, JSON.stringify(data), actor.user.id]);
    await audit(c, actor, 'projection.month_closed', 'Cierre del mes en proyecciones', { month: b.month, sales: data.sales, inventoryEnd: data.inventoryEnd }, b.branchId, [b.branchId]);
    return monthProjection(c, [b.branchId], b.month, now);
  }));

  app.post('/api/projections/reopen', { schema: { body: { type: 'object', additionalProperties: false, required: ['branchId', 'month', 'reason'],
    properties: { branchId: branchSchema, month: monthSchema, reason: { type: 'string', minLength: 3, maxLength: 500 } } } } },
  req => transaction(pool, async c => {
    await c.query('SELECT pg_advisory_xact_lock(7301)');
    const actor = await authenticate(c, req); const b = req.body as { branchId: string; month: string; reason: string }; const now = clock();
    ownerOf(actor, [b.branchId], 'cost.write'); checkMonth(b.month, now);
    if (b.reason.trim().length < 3) throw new ApiError(422, 'reason_required', 'Escribe por qué reabres el mes.');
    const close = await activeClose(c, b.branchId, b.month);
    if (!close) throw new ApiError(409, 'month_not_closed', 'Ese mes no está cerrado.');
    await c.query('UPDATE projection_month_closes SET reopened_at=now(),reopened_by=$2,reopen_reason=$3 WHERE id=$1', [close.id, actor.user.id, b.reason.trim()]);
    await audit(c, actor, 'projection.month_reopened', b.reason.trim(), { month: b.month, closedAt: close.closedAt }, b.branchId, [b.branchId]);
    return monthProjection(c, [b.branchId], b.month, now);
  }));
}
