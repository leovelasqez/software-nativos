import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { authenticate, authenticateAgent, requireAccess, ApiError } from './security.ts';
import { decimal, formatted } from '../catalog.ts';
import { reportWorkbook } from './report-workbook.ts';
import type { ReportContext } from './report-workbook.ts';
import { reportNames } from '../report-labels.ts';
import type { ReportKind } from '../report-labels.ts';
import { legacySale, effectiveSale } from '../orders-domain.ts';
import { payloadHash } from '../pos-crypto.ts';
import { shiftReport } from './notification-reports.ts';
import { summarizeSales } from '../sales-summary.ts';
import type { SalesSummaryInput } from '../sales-summary.ts';
import { summarizeProductSales } from '../product-sales.ts';
import type { ProductStatus } from '../product-sales.ts';
import { summarizeInventory, summarizeLoyalty, summarizePurchases, summarizeWaste, sortInventory } from '../report-summaries.ts';

import { sellerSaleMovement, sellerRefundMovement, summarizeSellers } from '../seller-report.ts';
import type { SellerReportMovement } from '../seller-report.ts';
import type { SaleV2, RefundV2, PaymentCorrection } from '../orders-domain.ts';
import { loadSnapshots } from './pos-snapshots.ts';

type Query = { branchId?: string; from?: string; to?: string; after?: string; limit?: string; productId?: string; customerId?: string; supplierId?: string; paymentMethod?: string; sellerId?: string; status?: string };
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const cursorPattern = /^[a-zA-Z0-9][a-zA-Z0-9_:-]{0,256}$/;
const paymentMethods = new Set(['cash', 'card', 'transfer', 'breb', 'daviplata', 'nequi']);
const purchaseMethods: Record<string, string[]> = {
  cash: ['cash', 'efectivo'], efectivo: ['cash', 'efectivo'],
  card: ['card', 'tarjeta'], tarjeta: ['card', 'tarjeta'],
  transfer: ['transfer', 'transferencia'], transferencia: ['transfer', 'transferencia'],
  other: ['other', 'otro'], otro: ['other', 'otro'],
};
const zero = () => ({ products: 0n, discounts: 0n, redemption: 0n, tips: 0n, shipping: 0n, refunds: 0n, cash: 0n, digital: 0n });
const text = (value: unknown) => typeof value === 'string' && /^(0|[1-9][0-9]{0,23})(\.[0-9]{1,6})?$/.test(value) ? decimal(value) : 0n;
const signed = (value: unknown) => typeof value === 'string' && /^-?(0|[1-9][0-9]{0,23})(\.[0-9]{1,6})?$/.test(value) ? (value.startsWith('-') ? -decimal(value.slice(1)) : decimal(value)) : 0n;
const totals = (value: ReturnType<typeof zero>) => Object.fromEntries(Object.entries(value).map(([key, amount]) => [key, formatted(amount)]));
const bogotaDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' });
function validDate(value: string) {
  if (!datePattern.test(value) || value.startsWith('0000-')) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
function saleData(data: Record<string, unknown>) {
  if ('products' in data) return data;
  const { products, payments } = legacySale(data, []);
  return { ...data, products, payments };
}
function refundLines(lines: RefundV2['lines'], originalLines: SaleV2['lines']) {
  const originals = new Map((originalLines ?? []).map(line => [line.id, line]));
  return lines.map(line => {
    const original = originals.get(line.lineId);
    if (!original) return line;
    const { name, presentation, options } = original;
    return { ...line, name, presentation, options };
  });
}
function localRange(column: string, q: Query, parameters: unknown[]) {
  const clauses: string[] = [];
  if (q.from) clauses.push(`${column} >= ${bogotaMidnight(parameters.push(q.from))}`);
  if (q.to) clauses.push(`${column} < ${bogotaMidnight(parameters.push(q.to), true)}`);
  return clauses.length ? ' AND ' + clauses.join(' AND ') : '';
}
function bogotaMidnight(parameter: number, nextDay = false) {
  return `(($${parameter}::date${nextDay ? ' + 1' : ''})::timestamp AT TIME ZONE 'America/Bogota')`;
}
function refundRange(q: Query, parameters: unknown[]) {
  const column = 'pos_refund_occurred_ms(r.data)';
  const clauses: string[] = [];
  if (q.from) clauses.push(`${column} >= (extract(epoch FROM ${bogotaMidnight(parameters.push(q.from))}) * 1000)::bigint`);
  if (q.to) clauses.push(`${column} < (extract(epoch FROM ${bogotaMidnight(parameters.push(q.to), true)}) * 1000)::bigint`);
  return clauses.length ? ` AND ((${clauses.join(' AND ')}) OR ${column} IS NULL)` : '';
}
function purchaseDateRange(q: Query, parameters: unknown[]) {
  return (q.from ? ` AND p.purchased_on >= $${parameters.push(q.from)}::date` : '')
    + (q.to ? ` AND p.purchased_on <= $${parameters.push(q.to)}::date` : '');
}
async function summarizeSupplierExpenses(db: Pool | PoolClient, branches: string[], query: Query) {
  const params: unknown[] = [branches];
  const { rows } = await db.query<{ branchId: string; category: string; lineTotal: string; paymentStatus: 'paid' | 'pending'; concept: string; purchasedOn: string; supplier: string; paymentMethod: string }>(`
    SELECT p.branch_id AS "branchId",e.line->>'category' AS category,
      e.line->>'lineTotal' AS "lineTotal",p.data->>'paymentStatus' AS "paymentStatus",
      e.line->>'concept' AS concept,p.purchased_on::text AS "purchasedOn",s.data->>'name' AS supplier,p.payment_method AS "paymentMethod"
    FROM purchases p JOIN suppliers s ON s.id=p.supplier_id
    CROSS JOIN LATERAL jsonb_array_elements(p.data->'expenseLines') WITH ORDINALITY AS e(line, position)
    WHERE p.branch_id=ANY($1::text[]) AND NOT EXISTS(SELECT 1 FROM purchase_voids v WHERE v.purchase_id=p.id)${purchaseDateRange(query, params)}
    ORDER BY p.purchased_on,p.id,e.position`, params);
  const zero = { paidAmount: 0n, pendingAmount: 0n };
  const total = { ...zero };
  type Entry = { purchasedOn: string; supplier: string; concept: string; paymentMethod: string; paymentStatus: 'paid' | 'pending'; lineTotal: string };
  const groups = new Map<string, { id: string; branchId: string; category: string; entries: Entry[] } & typeof zero>();
  for (const row of rows) {
    const categoryKey = row.category.normalize('NFC').toLocaleLowerCase('es-CO');
    const id = payloadHash(JSON.stringify([row.branchId, categoryKey]));
    const group = groups.get(id) ?? { id, branchId: row.branchId, category: row.category, entries: [], ...zero };
    // Detalle de cada gasto de la categoría (Leo, 17-12-2026): fecha, a quién, concepto y valor.
    group.entries.push({ purchasedOn: row.purchasedOn, supplier: row.supplier, concept: row.concept, paymentMethod: row.paymentMethod, paymentStatus: row.paymentStatus === 'pending' ? 'pending' : 'paid', lineTotal: formatted(decimal(row.lineTotal)) });
    const status = row.paymentStatus === 'pending' ? 'pendingAmount' : 'paidAmount';
    const amount = decimal(row.lineTotal);
    group[status] += amount;
    total[status] += amount;
    groups.set(id, group);
  }
  const amounts = ({ paidAmount, pendingAmount }: typeof zero) => ({
    amount: formatted(paidAmount + pendingAmount), paidAmount: formatted(paidAmount), pendingAmount: formatted(pendingAmount)
  });
  return {
    items: Array.from(groups.values(), group => ({ id: group.id, branchId: group.branchId, category: group.category, ...amounts(group), entries: group.entries.reverse() })),
    totals: amounts(total)
  };
}
// Informes de operaciones: lo más reciente primero. El cursor "<ms 15 dígitos>_<id>" es
// estable aunque lleguen operaciones offline con fecha anterior a otras ya sincronizadas.
const chronologicalKinds = new Set(['sales', 'cash', 'purchases', 'waste', 'loyalty']);
export function recentKey(item: { id: string; [key: string]: unknown }) {
  const value = item.occurredAt ?? item.openedAt ?? item.purchasedOn ?? item.occurredAtMs;
  const ms = typeof value === 'number' ? value : typeof value === 'string' ? (/^-?\d+$/.test(value) ? Number(value) : Date.parse(value)) : NaN;
  return `${String(Number.isFinite(ms) && ms > 0 ? Math.trunc(ms) : 0).padStart(15, '0')}_${item.id}`;
}
// Fecha descendente; a igual fecha, id ascendente (el orden histórico de los informes).
export function compareRecent(x: string, y: string) {
  const tx = x.slice(0, 15), ty = y.slice(0, 15);
  if (tx !== ty) return tx < ty ? 1 : -1;
  const ix = x.slice(16), iy = y.slice(16);
  return ix < iy ? -1 : ix > iy ? 1 : 0;
}
// Informes ordenados por otra cosa que la fecha (inventario por atención, vendedores y gastos por importe):
// el cursor es la posición dentro de la consulta ("p000020").
const positionalKinds = new Set(['inventory', 'sellers', 'expenses', 'products']);
/** Lo más reciente primero, calculando la clave de cada fila una sola vez. */
export function sortRecent<T extends { id: string; [key: string]: unknown }>(items: T[]) {
  return items.map(item => ({ item, key: recentKey(item) })).sort((a, b) => compareRecent(a.key, b.key));
}
function page<T extends { id: string; [key: string]: unknown }>(items: T[], q: Query, recent: ReturnType<typeof sortRecent<T>> | null, positional = false) {
  const limit = Number(q.limit ?? 20); const after = q.after ?? '';
  if (positional) {
    const start = /^p\d{1,9}$/.test(after) ? Number(after.slice(1)) : 0;
    return { items: items.slice(start, start + limit), nextCursor: items.length > start + limit ? `p${String(start + limit).padStart(6, '0')}` : null };
  }
  if (recent) {
    const matching = after ? recent.filter(entry => compareRecent(entry.key, after) > 0) : recent;
    return { items: matching.slice(0, limit).map(entry => entry.item), nextCursor: matching.length > limit ? matching[limit - 1]!.key : null };
  }
  const matching = items.filter(item => item.id > after).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return { items: matching.slice(0, limit), nextCursor: matching.length > limit ? matching[limit - 1]!.id : null };
}
export function registerReports(app: FastifyInstance, pool: Pool) {
  async function report(req: FastifyRequest, db: Pool | PoolClient, agent = false) {
    const kind = (req.params as { kind: string }).kind as ReportKind;
    if (!Object.hasOwn(reportNames, kind) || (agent && kind === 'expenses')) throw new ApiError(404, 'not_found', 'Informe no disponible.');
    const q = req.query as Query; const actor = agent ? await authenticateAgent(db, req) : await authenticate(db, req); const permitted = new Set(['branchId', 'from', 'to', 'after', 'limit', ...((kind === 'sales' || kind === 'sellers') ? ['productId', 'customerId', 'paymentMethod', 'sellerId'] : kind === 'purchases' ? ['supplierId', 'paymentMethod'] : kind === 'waste' ? ['productId'] : kind === 'products' ? ['productId', 'status'] : kind === 'loyalty' ? ['customerId'] : [])]);
    if (Object.keys(q).some(key => !permitted.has(key)) || (q.from !== undefined && (typeof q.from !== 'string' || !validDate(q.from))) || (q.to !== undefined && (typeof q.to !== 'string' || !validDate(q.to))) || (q.from && q.to && q.from > q.to) || [q.productId, q.customerId, q.supplierId, q.sellerId].some(value => value !== undefined && !idPattern.test(value)) || (q.status !== undefined && q.status !== 'sold' && q.status !== 'unsold') || (q.paymentMethod && !paymentMethods.has(q.paymentMethod) && !(kind === 'purchases' && Object.hasOwn(purchaseMethods, q.paymentMethod))) || (q.limit !== undefined && (typeof q.limit !== 'string' || !/^\d+$/.test(q.limit) || !Number.isInteger(Number(q.limit)) || Number(q.limit) < 1 || Number(q.limit) > 100)) || (q.after !== undefined && (typeof q.after !== 'string' || !cursorPattern.test(q.after)))) throw new ApiError(400, 'invalid_filter', 'Revisa los filtros del informe.');
    const branches = q.branchId === 'all' ? actor.user.branch_ids : q.branchId ? [q.branchId] : [];
    if (!branches.length) throw new ApiError(400, 'branch_required', 'Selecciona una sucursal.');
    for (const branchId of branches) requireAccess(actor, branchId, kind === 'purchases' || kind === 'expenses' ? 'purchase.read' : 'data.read');
    const branchRows = (await db.query<{ id: string; name: string }>('SELECT id,name FROM branches WHERE id=ANY($1::text[])', [branches])).rows;
    const branchNames = new Map(branchRows.map(row => [row.id, row.name]));
    const synchronization = new Map<string, string | null>(branchRows.map(row => [row.id, null]));
    for (const row of (await db.query(`SELECT d.branch_id,max(t.last_sync_at) AS synchronized FROM pos_terminals t JOIN devices d ON d.id=t.device_id WHERE d.branch_id=ANY($1::text[]) GROUP BY d.branch_id`, [branches])).rows)
      synchronization.set(row.branch_id, row.synchronized instanceof Date ? row.synchronized.toISOString() : row.synchronized ?? null);
    const context: ReportContext = { kind, branchIds: branches, from: q.from ?? null, to: q.to ?? null, filters: { productId: q.productId ?? null, customerId: q.customerId ?? null, supplierId: q.supplierId ?? null, paymentMethod: q.paymentMethod ?? null, sellerId: q.sellerId ?? null, ...(kind === 'products' ? { status: q.status ?? null } : {}) }, timeZone: 'America/Bogota', lastSynchronizedAt: Object.fromEntries(synchronization) };
    const amount = zero(); let items: { id: string; [key: string]: unknown }[] = [];
    let customTotals: Record<string, string> | null = null;
    let summary: object | undefined;
    if (kind === 'sales' || kind === 'sellers') {
      const sellerMovements: SellerReportMovement[] = [];
      const params: unknown[] = [branches]; const rows = (await db.query(`SELECT id,branch_id,data,occurred_at FROM pos_sales WHERE branch_id=ANY($1::text[])${localRange('occurred_at', q, params)} ORDER BY id`, params)).rows.map(row => ({ ...row, data: saleData(row.data as Record<string, unknown>) }));
      // Las ventas con medio corregido se informan con el medio final y llevan el historial de correcciones.
      const corrections = rows.length ? (await db.query<{ data: PaymentCorrection }>('SELECT data FROM pos_payment_corrections WHERE sale_id=ANY($1::text[]) ORDER BY occurred_at,id', [rows.map(row => row.id)])).rows.map(row => row.data) : [];
      if (corrections.length) for (const row of rows) row.data = effectiveSale(row.data as unknown as SaleV2, corrections) as unknown as typeof row.data;
      const selected = rows.filter(row => { const data = row.data as Record<string, unknown>; const customer = data.customer as { id?: string } | null; const lines = (data.lines as { productId?: string }[] | undefined) ?? []; const payments = (data.payments as { method?: string }[] | undefined) ?? []; return (!q.sellerId || (q.sellerId === 'unassigned' ? !data.sellerId : data.sellerId === q.sellerId)) && (!q.productId || lines.some(line => line.productId === q.productId)) && (!q.customerId || customer?.id === q.customerId) && (!q.paymentMethod || payments.some(payment => payment.method === q.paymentMethod)); });
      items = selected.map(row => { const data = row.data as Record<string, unknown>; if (kind === 'sellers') sellerMovements.push(sellerSaleMovement(data as unknown as SaleV2)); amount.products += text(data.products); amount.discounts += text(data.discount); amount.redemption += text((data.loyalty as { redeemedAmount?: string } | undefined)?.redeemedAmount); amount.tips += text(data.tipPaid); amount.shipping += text(data.shippingPaid); amount.cash += signed(data.cashApplied); for (const payment of (data.payments as { method?: string; applied?: string }[] | undefined) ?? []) if (payment.method !== 'cash') amount.digital += signed(payment.applied); return { id: row.id, kind: 'sale', branchId: row.branch_id, occurredAt: row.occurred_at.toISOString(), ...data, sellerName: data.sellerName ?? 'Sin vendedor registrado' }; });
      const refundParams: unknown[] = [branches];
      const candidates = (await db.query(`SELECT r.id,r.sale_id,r.data,s.branch_id,s.receipt_number,s.data AS sale_data
        FROM pos_refunds r JOIN pos_sales s ON s.id=r.sale_id
        WHERE s.branch_id=ANY($1::text[])${refundRange(q, refundParams)} ORDER BY r.id`, refundParams)).rows;
      const refunds = candidates.filter(row => {
        const data = row.data as RefundV2;
        const sale = row.sale_data as SaleV2;
        if (q.from || q.to) {
          const occurred = Number(data.occurredAtMs);
          const day = Number.isSafeInteger(occurred) && Math.abs(occurred) <= 8_640_000_000_000_000 ? bogotaDay.format(occurred) : '';
          if (q.from && day < q.from || q.to && day > q.to) return false;
        }
        return (!q.sellerId || (q.sellerId === 'unassigned' ? !sale.sellerId : sale.sellerId === q.sellerId))
          && (!q.productId || sale.lines?.some(line => line.productId === q.productId))
          && (!q.customerId || sale.customer?.id === q.customerId)
          && (!q.paymentMethod || data.payments?.some(payment => payment.method === q.paymentMethod));
      });
      const refundHistory = new Map<string, RefundV2[]>();
      if (kind === 'sellers' && refunds.length) {
        const historyRows = refunds.length === candidates.length && !q.from && !q.to ? refunds
          : (await db.query('SELECT sale_id,data FROM pos_refunds WHERE sale_id=ANY($1::text[]) ORDER BY id',
            [[...new Set(refunds.map(row => row.sale_id))]])).rows;
        for (const row of historyRows) {
          const history = refundHistory.get(row.sale_id) ?? [];
          history.push(row.data as RefundV2);
          refundHistory.set(row.sale_id, history);
        }
      }
      for (const row of refunds) { const data = row.data as Record<string, unknown>;
        const original = saleData(row.sale_data as Record<string, unknown>) as unknown as SaleV2;
        if (kind === 'sellers') {
          const occurred = Number(data.occurredAtMs);
          const prior = (refundHistory.get(row.sale_id) ?? []).filter(r => r.occurredAtMs < occurred || r.occurredAtMs === occurred && r.id < row.id);
          sellerMovements.push(sellerRefundMovement(original, data as unknown as RefundV2, prior));
        }
        amount.refunds += text(data.total); amount.tips -= text(data.tip); amount.shipping -= text(data.shipping); amount.cash += signed(data.cashApplied);
        for (const payment of (data.payments as { method?: string; received?: string }[] | undefined) ?? []) if (payment.method !== 'cash') amount.digital -= text(payment.received);
        if (kind === 'sales') items.push({
          id: `refund-${row.id}`, kind: 'refund', saleId: row.sale_id, branchId: row.branch_id,
          occurredAt: Number.isSafeInteger(Number(data.occurredAtMs)) ? new Date(Number(data.occurredAtMs)).toISOString() : null,
          ...data, receiptNumber: row.receipt_number,
          ...(Array.isArray(data.lines) ? { lines: refundLines(data.lines, original.lines) } : {}),
          sellerId: original.sellerId ?? null, sellerName: original.sellerName ?? 'Sin vendedor registrado',
        });
      }
      if (kind === 'sellers') {
        const summary = summarizeSellers(sellerMovements).sort((a, b) => Number(b.products) - Number(a.products) || String(a.sellerName).localeCompare(String(b.sellerName), 'es')); items = summary;
        const sum = (key: 'products' | 'tips' | 'shipping' | 'commissionKnown') => formatted(summary.reduce((total, row) => total + signed(row[key]), 0n));
        customTotals = { products: sum('products'), tips: sum('tips'), shipping: sum('shipping'), commissionKnown: sum('commissionKnown'),
          commissionPending: String(summary.reduce((count, row) => count + row.commissionPending, 0)) };
      } else items.sort((a, b) => a.id.localeCompare(b.id));
    } else if (kind === 'products') {
      // Ventas por producto: todo el catálogo (activo) con las unidades vendidas en el período, también lo que no se vendió.
      const catalog = (await db.query<{ id: string; name: string; reference: string; category: string | null; archived: boolean }>(`SELECT p.id,coalesce(v.data->>'name','') AS name,p.reference,v.data->>'category' AS category,p.archived_at IS NOT NULL AS archived
        FROM catalog_products p JOIN product_versions v ON v.product_id=p.id AND v.version=p.current_version`)).rows.map(row => ({ ...row, category: row.category ?? '' }));
      const params: unknown[] = [branches];
      const sales = (await db.query(`SELECT id,data,occurred_at FROM pos_sales WHERE branch_id=ANY($1::text[])${localRange('occurred_at', q, params)}`, params)).rows
        .map(row => ({ id: row.id as string, occurredAt: (row.occurred_at as Date).toISOString(), lines: (saleData(row.data as Record<string, unknown>) as unknown as SaleV2).lines }));
      const refundParams: unknown[] = [branches];
      const refunds = (await db.query(`SELECT r.data,s.data AS sale_data FROM pos_refunds r JOIN pos_sales s ON s.id=r.sale_id
        WHERE s.branch_id=ANY($1::text[])${refundRange(q, refundParams)}`, refundParams)).rows.filter(row => {
        if (!q.from && !q.to) return true;
        const occurred = Number((row.data as RefundV2).occurredAtMs);
        const day = Number.isSafeInteger(occurred) && Math.abs(occurred) <= 8_640_000_000_000_000 ? bogotaDay.format(occurred) : '';
        return !(q.from && day < q.from || q.to && day > q.to);
      }).map(row => { const data = row.data as RefundV2; return { lines: data.lines, saleLines: (saleData(row.sale_data as Record<string, unknown>) as unknown as SaleV2).lines }; });
      const result = summarizeProductSales(catalog, sales, refunds, { productId: q.productId ?? null, status: (q.status as ProductStatus | undefined) ?? null });
      items = result.items; summary = result.summary; customTotals = result.totals;
    } else if (kind === 'cash') {
      const params: unknown[] = [branches]; const rows = (await db.query(`SELECT s.id,s.branch_id,s.opening_cash::text,s.expected::text,s.counted::text,s.difference::text,s.opened_at,s.closed_at,u.name AS actor_name FROM pos_shifts s JOIN app_users u ON u.id=s.actor_id WHERE s.branch_id=ANY($1::text[])${localRange('s.opened_at', q, params)} ORDER BY s.id`, params)).rows;
      items = rows.map(row => ({ id: row.id, kind: 'shift', branchId: row.branch_id, openingCash: row.opening_cash, expected: row.expected, counted: row.counted, difference: row.difference, openedAt: row.opened_at instanceof Date ? row.opened_at.toISOString() : row.opened_at, closedAt: row.closed_at instanceof Date ? row.closed_at.toISOString() : row.closed_at ?? null, actorName: row.actor_name }));
      const movements = await db.query(`SELECT payment_method,cash_delta::text FROM pos_cash_movements WHERE branch_id=ANY($1::text[])${localRange('occurred_at', q, [branches])}`, [branches, ...(q.from ? [q.from] : []), ...(q.to ? [q.to] : [])]); for (const movement of movements.rows) { if (movement.payment_method === 'cash') amount.cash += text(movement.cash_delta.replace('-', '')) * (String(movement.cash_delta).startsWith('-') ? -1n : 1n); else amount.digital += text(movement.cash_delta); }
      const movementParams: unknown[] = [branches]; const movementRows = (await db.query(`SELECT m.id,m.shift_id,m.branch_id,m.class,m.payment_method,m.amount::text,m.cash_delta::text,m.reason,m.occurred_at,u.name AS actor_name FROM pos_cash_movements m JOIN app_users u ON u.id=m.actor_id WHERE m.branch_id=ANY($1::text[])${localRange('m.occurred_at', q, movementParams)} ORDER BY m.id`, movementParams)).rows;
      items.push(...movementRows.map(row => ({ id: row.id, kind: 'movement', shiftId: row.shift_id, branchId: row.branch_id, class: row.class, paymentMethod: row.payment_method, amount: row.amount, cashDelta: row.cash_delta, reason: row.reason, actorName: row.actor_name, occurredAt: row.occurred_at.toISOString() })));
      items.sort((a, b) => a.id.localeCompare(b.id));
    } else if (kind === 'inventory') {
      const rows = (await db.query(`SELECT w.id AS warehouse_id,w.name AS warehouse_name,i.id AS item_id,i.name,i.reference,i.base_unit,coalesce(m.quantity,0)::numeric(30,6)::text AS quantity,minimums.minimum::text AS minimum FROM inventory_items i CROSS JOIN (SELECT id,name FROM warehouses WHERE branch_id=ANY($1::text[])) w LEFT JOIN inventory_balances m ON m.item_id=i.id AND m.warehouse_id=w.id LEFT JOIN inventory_minimums minimums ON minimums.warehouse_id=w.id AND minimums.item_id=i.id WHERE i.archived_at IS NULL OR coalesce(m.quantity,0)<>0 ORDER BY w.id,i.id`, [branches])).rows;
      // Lo que necesita atención primero (negativos, bajo mínimo), luego por bodega y nombre. Los archivados sin existencia no salen.
      items = sortInventory(rows.map(row => ({ id: `${row.warehouse_id}:${row.item_id}`, warehouseId: row.warehouse_id, warehouse: row.warehouse_name, itemId: row.item_id, name: row.name, reference: row.reference, unit: row.base_unit, quantity: row.quantity, minimum: row.minimum })));
      summary = summarizeInventory(items as { quantity?: string; minimum?: string | null }[]);
    } else if (kind === 'purchases') {
      const params: unknown[] = [branches]; const rows = (await db.query(`SELECT p.id,p.branch_id,p.supplier_id,p.purchased_on::text,s.data->>'name' AS supplier,p.payment_method,p.paid_amount::text,p.data->>'invoiceNumber' AS invoice_number,p.data->>'paymentStatus' AS payment_status,jsonb_array_length(coalesce(p.data->'lines','[]'::jsonb)) AS line_count,
        (SELECT coalesce(jsonb_agg(jsonb_build_object('kind','item','name',coalesce(i.name,'Artículo'),'quantity',l.line->>'quantity','unit',l.line->>'unit','baseUnit',i.base_unit,'package',l.line->'conversion'->>'source','lineTotal',l.line->>'lineTotal') ORDER BY l.position),'[]'::jsonb)
          FROM jsonb_array_elements(coalesce(p.data->'lines','[]'::jsonb)) WITH ORDINALITY AS l(line, position) LEFT JOIN inventory_items i ON i.id=l.line->>'itemId')
        || (SELECT coalesce(jsonb_agg(jsonb_build_object('kind','expense','name',e.line->>'concept','category',e.line->>'category','lineTotal',e.line->>'lineTotal') ORDER BY e.position),'[]'::jsonb)
          FROM jsonb_array_elements(coalesce(p.data->'expenseLines','[]'::jsonb)) WITH ORDINALITY AS e(line, position)) AS detail FROM purchases p JOIN suppliers s ON s.id=p.supplier_id WHERE p.branch_id=ANY($1::text[]) AND p.warehouse_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM purchase_voids v WHERE v.purchase_id=p.id)${purchaseDateRange(q, params)}${q.supplierId ? ` AND p.supplier_id=$${params.push(q.supplierId)}` : ''}${q.paymentMethod ? ` AND p.payment_method=ANY($${params.push(purchaseMethods[q.paymentMethod] ?? [q.paymentMethod])}::text[])` : ''} ORDER BY p.id`, params)).rows; items = rows.map(row => ({ id: row.id, branchId: row.branch_id, supplierId: row.supplier_id, purchasedOn: row.purchased_on, supplier: row.supplier, paymentMethod: row.payment_method, paidAmount: row.paid_amount, invoiceNumber: row.invoice_number ?? null, paymentStatus: row.payment_status ?? 'paid', lineCount: Number(row.line_count), ...(agent ? {} : { detail: row.detail }) }));
      summary = summarizePurchases(items as { supplier?: string; paymentMethod?: string; paidAmount?: string; paymentStatus?: string }[]);
    } else if (kind === 'expenses') {
      const summary = await summarizeSupplierExpenses(db, branches, q);
      items = summary.items.sort((a, b) => Number(b.amount) - Number(a.amount) || a.category.localeCompare(b.category, 'es'));
      customTotals = summary.totals;
    } else if (kind === 'waste') {
      const params: unknown[] = [branches]; const rows = (await db.query(`SELECT m.id,m.item_id,w.branch_id,i.name,i.base_unit,m.kind,m.quantity::text,m.reason,m.created_at FROM inventory_movements m JOIN warehouses w ON w.id=m.warehouse_id JOIN inventory_items i ON i.id=m.item_id WHERE w.branch_id=ANY($1::text[]) AND m.kind IN ('waste','internal_consumption')${localRange('m.created_at', q, params)}${q.productId ? ` AND m.item_id=$${params.push(q.productId)}` : ''} ORDER BY m.id`, params)).rows; items = rows.map(row => ({ id: row.id, itemId: row.item_id, branchId: row.branch_id, item: row.name, unit: row.base_unit, kind: row.kind, quantity: row.quantity, reason: row.reason, occurredAt: row.created_at.toISOString() }));
      summary = summarizeWaste(items as { itemId?: string; item?: string; unit?: string; kind?: string; quantity?: string }[]);
    } else {
      const params: unknown[] = [branches]; const rows = (await db.query(`SELECT l.id,l.customer_id,l.sale_id,l.data,c.data->>'name' AS customer_name,s.receipt_number FROM loyalty_ledger l LEFT JOIN customers c ON c.id=l.customer_id LEFT JOIN pos_sales s ON s.id=l.sale_id WHERE (l.data->>'branchId')=ANY($1::text[])${localRange("to_timestamp((l.data->>'occurredAtMs')::double precision / 1000)", q, params)}${q.customerId ? ` AND l.customer_id=$${params.push(q.customerId)}` : ''} ORDER BY l.id`, params)).rows; items = rows.map(row => ({ id: row.id, customerId: row.customer_id, customerName: row.customer_name ?? null, saleId: row.sale_id, receiptNumber: row.receipt_number ?? null, ...row.data }));
      summary = summarizeLoyalty(items as { customerId?: string }[]);
    }
    const recent = chronologicalKinds.has(kind) ? sortRecent(items) : null;
    if (recent) items = recent.map(entry => entry.item);
    if (kind === 'sales') summary = summarizeSales(items as unknown as SalesSummaryInput[]);
    return { context, ...page(items, q, recent, positionalKinds.has(kind)), totals: customTotals ?? totals(amount), ...(summary ? { summary } : {}), allItems: items, branchNames };
  }
  async function snapshot(req: FastifyRequest, agent = false) {
    const db = await pool.connect();
    try { await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'); const value = await report(req, db, agent); await db.query('COMMIT'); return value; }
    catch (error) { await db.query('ROLLBACK'); throw error; } finally { db.release(); }
  }
  app.get('/api/reports/:kind', async req => { const { context, items, totals, summary, nextCursor } = await snapshot(req); return { context, items, totals, ...(summary ? { summary } : {}), nextCursor }; });
  app.get('/api/agent/v1/reports/:kind', async req => { const { context, items, totals, summary, nextCursor } = await snapshot(req, true); return { context, items, totals, ...(summary ? { summary } : {}), nextCursor }; });
  // Cierre completo de un turno (el mismo comprobante de la Caja) para consultarlo desde Informes → Caja.
  app.get('/api/shifts/:shiftId/report', async req => {
    const { shiftId } = req.params as { shiftId: string };
    if (!idPattern.test(shiftId)) throw new ApiError(404, 'not_found', 'Turno no encontrado.');
    const db = await pool.connect();
    try {
      await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const actor = await authenticate(db, req);
      const branch = (await db.query<{ branch_id: string }>('SELECT branch_id FROM pos_shifts WHERE id=$1', [shiftId])).rows[0]?.branch_id;
      if (!branch) throw new ApiError(404, 'not_found', 'Turno no encontrado.');
      requireAccess(actor, branch, 'data.read');
      const report = await shiftReport(db, shiftId, Date.now());
      await db.query('COMMIT');
      return report;
    } catch (error) { await db.query('ROLLBACK'); throw error; } finally { db.release(); }
  });
  // Comprobantes sincronizados de un turno (abierto o cerrado), para que un administrador los consulte
  // desde otro navegador sin tomar el turno. Solo lectura; requiere data.read en la sucursal del turno.
  app.get('/api/shifts/:shiftId/sales', async req => {
    const { shiftId } = req.params as { shiftId: string };
    if (!idPattern.test(shiftId)) throw new ApiError(404, 'not_found', 'Turno no encontrado.');
    const db = await pool.connect();
    try {
      await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const actor = await authenticate(db, req);
      const shift = (await db.query<{ branch_id: string; device_id: string }>('SELECT branch_id,device_id FROM pos_shifts WHERE id=$1', [shiftId])).rows[0];
      if (!shift) throw new ApiError(404, 'not_found', 'Turno no encontrado.');
      requireAccess(actor, shift.branch_id, 'data.read');
      const rawSales = (await db.query<{ data: Record<string, unknown> }>('SELECT data FROM pos_sales WHERE shift_id=$1 ORDER BY occurred_at DESC,id DESC', [shiftId])).rows.map(row => row.data);
      const snapshotIds = [...new Set(rawSales.filter(sale => !('products' in sale)).flatMap(sale => (sale.lines as { snapshotId: string }[]).map(line => line.snapshotId)))];
      const snapshots = snapshotIds.length ? await loadSnapshots(db, shift.device_id, snapshotIds) : [];
      const items = rawSales.map(sale => legacySale(sale, snapshots));
      await db.query('COMMIT');
      return { items };
    } catch (error) { await db.query('ROLLBACK'); throw error; } finally { db.release(); }
  });
  app.get('/api/reports/:kind/export', async (req, reply) => {
    const { context, branchNames, allItems, totals } = await snapshot(req);
    const name = `nativos-${context.kind}-${context.from ?? 'todo'}-${context.to ?? 'actual'}.xlsx`;
    const file = reportWorkbook(context, branchNames, allItems, totals);
    return reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('Content-Disposition', `attachment; filename="${name}"`).send(file);
  });
}
