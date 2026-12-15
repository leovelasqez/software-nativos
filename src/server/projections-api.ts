import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { audit, transaction } from './db.ts';
import type { Actor } from './db.ts';
import { ApiError, authenticate, requireAccess } from './security.ts';
import { categoryText, expenseCategoryFor } from '../classification.ts';
import { calculatorFields, calculatorResults, daysInMonth, profitAndLoss } from '../projections.ts';

// Fase 2 de la calculadora de proyecciones (Leo, 14-12-2026): el mes de cada sucursal con sus datos reales.
// Solo los dueños (Leo y Brenda) lo ven, como el resto de costos.

const monthPattern = '^20[0-9]{2}-(0[1-9]|1[0-2])$';
/** Nativos empezó en diciembre de 2026: no hay reportes de meses anteriores (respuesta 9 de Leo). */
export const FIRST_MONTH = '2026-12';
const toPesos = (value: string | number | null | undefined) => Number(value ?? 0);

function ownerOf(actor: Actor, branches: string[], action: 'cost.read' | 'cost.write') {
  if (actor.user.role !== 'owner') throw new ApiError(403, 'cost_denied', 'Las proyecciones son solo para los dueños.');
  if (!branches.length) throw new ApiError(400, 'branch_required', 'Selecciona una sucursal.');
  for (const branch of branches) requireAccess(actor, branch, action);
}

function bogotaMonth(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota', year: 'numeric', month: '2-digit' }).format(date);
}
function nextMonth(month: string) {
  const [year, m] = month.split('-').map(Number) as [number, number];
  return m === 12 ? `${year + 1}-01` : `${year}-${String(m + 1).padStart(2, '0')}`;
}

/** Valor del inventario de las bodegas de las sucursales en un instante, con el costo vigente ese día (último precio de compra). */
async function inventoryValue(db: Pool | PoolClient, branches: string[], instant: string) {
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

export async function monthProjection(db: Pool | PoolClient, branches: string[], month: string, now = new Date()) {
  const current = bogotaMonth(now);
  if (month > current) throw new ApiError(400, 'future_month', 'Ese mes todavía no empieza.');
  const from = `${month}-01`, to = `${nextMonth(month)}-01`;
  const bounds = (await db.query<{ start: Date; end: Date }>(`SELECT ($1::date::timestamp AT TIME ZONE 'America/Bogota') AS start,($2::date::timestamp AT TIME ZONE 'America/Bogota') AS "end"`, [from, to])).rows[0]!;
  const partial = month === current;
  // Mes en curso: hasta el reloj de la base (microsegundos), nunca antes de lo ya registrado aunque el reloj del proceso vaya atrás.
  const endInstant = partial
    ? (await db.query<{ t: string }>(`SELECT to_char(greatest($1::timestamptz, clock_timestamp()) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS t`, [now.toISOString()])).rows[0]!.t
    : bounds.end.toISOString();
  const range = [branches, bounds.start.toISOString(), bounds.end.toISOString()];

  // Ventas (respuesta 3): sin IVA, sin propinas, con domicilios. Cobrado − propina, menos devoluciones del mes − su propina.
  const sales = (await db.query<{ total: string; count: string }>(`SELECT coalesce(sum((data->>'total')::numeric-coalesce((data->>'tipPaid')::numeric,0)),0)::text AS total,count(*)::text AS count
    FROM pos_sales WHERE branch_id=ANY($1::text[]) AND occurred_at>=$2::timestamptz AND occurred_at<$3::timestamptz`, range)).rows[0]!;
  const refunds = (await db.query<{ total: string; count: string }>(`SELECT coalesce(sum((r.data->>'total')::numeric-coalesce((r.data->>'tip')::numeric,0)),0)::text AS total,count(*)::text AS count
    FROM pos_refunds r JOIN pos_sales s ON s.id=r.sale_id WHERE s.branch_id=ANY($1::text[])
      AND to_timestamp((r.data->>'occurredAtMs')::double precision/1000)>=$2::timestamptz AND to_timestamp((r.data->>'occurredAtMs')::double precision/1000)<$3::timestamptz`, range)).rows[0]!;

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
      AND NOT EXISTS(SELECT 1 FROM pos_cash_movements r WHERE r.reverses_id=m.id)`, range)).rows;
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

  const start = await inventoryValue(db, branches, bounds.start.toISOString());
  const end = await inventoryValue(db, branches, endInstant);
  const inputs = (await db.query<{ branch_id: string; employees: number | null }>(`SELECT branch_id,employees FROM projection_month_inputs WHERE branch_id=ANY($1::text[]) AND month=$2::date`, [branches, from])).rows;
  const employees = inputs.length === branches.length && inputs.every(r => r.employees !== null) ? inputs.reduce((a, r) => a + r.employees!, 0) : null;

  const days = daysInMonth(month);
  const input = { days, sales: toPesos(sales.total) - toPesos(refunds.total), employees, expenses, purchases, inventoryStart: start.value, inventoryEnd: end.value };
  const fields = calculatorFields(input);
  return {
    month, branchIds: branches, partial, from, to, days, asOf: endInstant,
    counts: { sales: Number(sales.count), refunds: Number(refunds.count) },
    calculator: { fields, results: calculatorResults(fields, days) },
    profitAndLoss: profitAndLoss(input),
    employees,
    employeesByBranch: Object.fromEntries(branches.map(id => [id, inputs.find(r => r.branch_id === id)?.employees ?? null])),
    warnings: {
      unclassifiedExpenses, unclassifiedPurchases,
      negativeItems: [...new Set([...start.negativeItems, ...end.negativeItems])].sort(),
      itemsWithoutCost: [...new Set([...start.itemsWithoutCost, ...end.itemsWithoutCost])].sort(),
    },
  };
}

export function registerProjections(app: FastifyInstance, pool: Pool) {
  const branchSchema = { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$' };
  app.get('/api/projections', { schema: { querystring: { type: 'object', additionalProperties: false, required: ['branchId', 'month'],
    properties: { branchId: branchSchema, month: { type: 'string', pattern: monthPattern } } } } }, async req => {
    const actor = await authenticate(pool, req); const q = req.query as { branchId: string; month: string };
    const branches = q.branchId === 'all' ? actor.user.branch_ids : [q.branchId];
    ownerOf(actor, branches, 'cost.read');
    if (q.month < FIRST_MONTH) throw new ApiError(400, 'month_before_start', 'Los reportes empiezan en diciembre de 2026.');
    return monthProjection(pool, branches, q.month);
  });
  app.put('/api/projections/inputs', { schema: { body: { type: 'object', additionalProperties: false, required: ['branchId', 'month', 'employees'],
    properties: { branchId: branchSchema, month: { type: 'string', pattern: monthPattern }, employees: { anyOf: [{ type: 'integer', minimum: 0, maximum: 1000 }, { type: 'null' }] } } } } },
  req => transaction(pool, async c => {
    await c.query('SELECT pg_advisory_xact_lock(7301)');
    const actor = await authenticate(c, req); const b = req.body as { branchId: string; month: string; employees: number | null };
    ownerOf(actor, [b.branchId], 'cost.write');
    if (b.month < FIRST_MONTH) throw new ApiError(400, 'month_before_start', 'Los reportes empiezan en diciembre de 2026.');
    await c.query(`INSERT INTO projection_month_inputs(branch_id,month,employees,actor_id) VALUES($1,$2::date,$3,$4)
      ON CONFLICT (branch_id,month) DO UPDATE SET employees=EXCLUDED.employees,actor_id=EXCLUDED.actor_id,updated_at=now()`, [b.branchId, `${b.month}-01`, b.employees, actor.user.id]);
    await audit(c, actor, 'classification.projection_input', 'Dato manual del mes para proyecciones', { month: b.month, employees: b.employees }, b.branchId, [b.branchId]);
    return { branchId: b.branchId, month: b.month, employees: b.employees };
  }));
}
