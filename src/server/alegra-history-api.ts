import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { audit, transaction } from './db.ts';
import type { Actor } from './db.ts';
import { authenticate, requireAccess, requireAdmin, ApiError, notFound } from './security.ts';
import { historyInvoiceSchema, invoiceFingerprint, historyBranch, MAX_BATCH_INVOICES } from '../alegra-history.ts';
import type { HistoryInvoice } from '../alegra-history.ts';

// Consulta del historial de Alegra. Importar requiere al dueño; consultar, acceso de lectura
// a la sucursal. Las facturas sin sede identificable solo las ve el dueño.
const branchSchema = { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$' };
const dateSchema = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' };
const filterProperties = { branchId: branchSchema, from: dateSchema, to: dateSchema };
type Filters = { branchId: string; from?: string; to?: string; product?: string; seller?: string; q?: string; status?: string };
const owner = (actor: Actor) => actor.user.role === 'owner' && actor.user.actions.includes('settings.manage');

function scope(actor: Actor, branchId: string) {
  if (branchId === 'all') {
    for (const id of actor.user.branch_ids) requireAccess(actor, id);
    return { branches: actor.user.branch_ids, unassigned: owner(actor) };
  }
  if (branchId === 'unassigned') { requireAdmin(actor); return { branches: [] as string[], unassigned: true }; }
  requireAccess(actor, branchId);
  return { branches: [branchId], unassigned: false };
}
function where(actor: Actor, q: Filters, params: unknown[]) {
  const { branches, unassigned } = scope(actor, q.branchId);
  const clauses = [`(s.branch_id = ANY($${params.push(branches)}::text[]) OR ($${params.push(unassigned)} AND s.branch_id IS NULL))`];
  if (q.from) clauses.push(`s.issued_on >= $${params.push(q.from)}::date`);
  if (q.to) clauses.push(`s.issued_on <= $${params.push(q.to)}::date`);
  if (q.status) clauses.push(`s.status = $${params.push(q.status)}`);
  if (q.seller) clauses.push(`s.seller_name = $${params.push(q.seller)}`);
  if (q.product) clauses.push(`EXISTS (SELECT 1 FROM alegra_sale_lines l WHERE l.source_id=s.source_id AND l.item_name ILIKE '%' || $${params.push(q.product)} || '%')`);
  if (q.q) clauses.push(`(s.number = $${params.push(q.q)} OR s.client_name ILIKE '%' || $${params.length} || '%' OR s.client_identification = $${params.length})`);
  return clauses.join(' AND ');
}

export function registerAlegraHistory(app: FastifyInstance, pool: Pool) {
  app.post('/api/alegra-history/batches', {
    bodyLimit: 2 * 1024 * 1024, config: { rateLimit: { max: 600, timeWindow: '1 minute' } },
    schema: { body: { type: 'object', additionalProperties: false, required: ['operationId', 'fileName', 'cutoff', 'invoices'], properties: {
      operationId: { type: 'string', pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' },
      fileName: { type: 'string', minLength: 1, maxLength: 200 },
      cutoff: dateSchema,
      invoices: { type: 'array', minItems: 1, maxItems: MAX_BATCH_INVOICES, items: historyInvoiceSchema },
    } } },
  }, req => transaction(pool, async c => {
    const actor = await authenticate(c, req); requireAdmin(actor);
    const b = req.body as { operationId: string; fileName: string; cutoff: string; invoices: HistoryInvoice[] };
    const prior = (await c.query('SELECT id,received,inserted,duplicates,conflicts,conflict_ids AS "conflictIds" FROM alegra_history_batches WHERE operation_id=$1', [b.operationId])).rows[0];
    if (prior) return { ...prior, replayed: true };
    const ids = new Set<string>();
    for (const invoice of b.invoices) {
      if (ids.has(invoice.sourceId)) throw new ApiError(400, 'duplicate_in_batch', `La factura ${invoice.number} aparece dos veces en el lote.`);
      ids.add(invoice.sourceId);
      if (invoice.date > b.cutoff) throw new ApiError(400, 'after_cutoff', `La factura ${invoice.number} es posterior a la fecha de corte.`);
    }
    const id = randomUUID();
    const rows = b.invoices.map(invoice => ({ ...invoice, branchId: historyBranch(invoice), fingerprint: invoiceFingerprint(invoice) }));
    // Lote registrado primero (las facturas lo referencian); los conteos se completan al final.
    await c.query(`INSERT INTO alegra_history_batches(id,actor_id,operation_id,file_name,cutoff,received,inserted,duplicates,conflicts)
      VALUES($1,$2,$3,$4,$5,$6,0,0,0)`, [id, actor.user.id, b.operationId, b.fileName, b.cutoff, rows.length]);
    const inserted = new Set((await c.query<{ source_id: string }>(`INSERT INTO alegra_sales(source_id,number,issued_on,issued_at,status,branch_id,station_name,warehouse_id,warehouse_name,
        seller_id,seller_name,client_id,client_name,client_identification,subtotal,discount,tax,total,total_paid,balance,payment_form,payment_method,fingerprint,batch_id)
      SELECT x."sourceId"::bigint,x.number,x.date::date,(coalesce(x.datetime, x.date || ' 00:00:00')::timestamp AT TIME ZONE 'America/Bogota'),x.status,x."branchId",
        x."stationName",x."warehouseId",x."warehouseName",x."sellerId",x."sellerName",x."clientId",x."clientName",x."clientIdentification",
        x.subtotal::numeric,x.discount::numeric,x.tax::numeric,x.total::numeric,x."totalPaid"::numeric,x.balance::numeric,x."paymentForm",x."paymentMethod",x.fingerprint,$2
      FROM jsonb_to_recordset($1::jsonb) AS x("sourceId" text,number text,date text,datetime text,status text,"branchId" text,"stationName" text,"warehouseId" text,"warehouseName" text,
        "sellerId" text,"sellerName" text,"clientId" text,"clientName" text,"clientIdentification" text,subtotal text,discount text,tax text,total text,"totalPaid" text,balance text,
        "paymentForm" text,"paymentMethod" text,fingerprint text)
      ON CONFLICT (source_id) DO NOTHING RETURNING source_id::text`, [JSON.stringify(rows.map(({ lines: _l, payments: _p, ...rest }) => rest)), id])).rows.map(r => r.source_id));
    const fresh = rows.filter(row => inserted.has(row.sourceId));
    const lines = fresh.flatMap(row => row.lines.map((line, index) => ({ ...line, sourceId: row.sourceId, position: index + 1 })));
    const payments = fresh.flatMap(row => row.payments.map((payment, index) => ({ ...payment, sourceId: row.sourceId, position: index + 1 })));
    if (lines.length) await c.query(`INSERT INTO alegra_sale_lines(source_id,position,item_id,item_name,quantity,price,discount_percent,total)
      SELECT "sourceId"::bigint,position,"itemId",name,quantity::numeric,price::numeric,"discountPercent"::numeric,total::numeric
      FROM jsonb_to_recordset($1::jsonb) AS x("sourceId" text,position int,"itemId" text,name text,quantity text,price text,"discountPercent" text,total text)`, [JSON.stringify(lines)]);
    if (payments.length) await c.query(`INSERT INTO alegra_sale_payments(source_id,position,payment_id,paid_on,method,amount,status)
      SELECT "sourceId"::bigint,position,id,date::date,method,amount::numeric,status
      FROM jsonb_to_recordset($1::jsonb) AS x("sourceId" text,position int,id text,date text,method text,amount text,status text)`, [JSON.stringify(payments)]);
    const existing = rows.filter(row => !inserted.has(row.sourceId));
    const stored = new Map((await c.query<{ source_id: string; fingerprint: string }>('SELECT source_id::text,fingerprint FROM alegra_sales WHERE source_id=ANY($1::bigint[])',
      [existing.map(row => row.sourceId)])).rows.map(r => [r.source_id, r.fingerprint]));
    const conflictIds = existing.filter(row => stored.get(row.sourceId) !== row.fingerprint).map(row => row.sourceId);
    const result = { id, received: rows.length, inserted: fresh.length, duplicates: existing.length - conflictIds.length, conflicts: conflictIds.length, conflictIds };
    await c.query('UPDATE alegra_history_batches SET inserted=$2,duplicates=$3,conflicts=$4,conflict_ids=$5 WHERE id=$1',
      [id, result.inserted, result.duplicates, result.conflicts, conflictIds]);
    await audit(c, actor, 'alegra_history.import', 'Carga de historial de ventas de Alegra',
      { batchId: id, fileName: b.fileName, cutoff: b.cutoff, received: result.received, inserted: result.inserted, duplicates: result.duplicates, conflicts: result.conflicts });
    return { ...result, replayed: false };
  }));

  app.get('/api/alegra-history/summary', { schema: { querystring: { type: 'object', additionalProperties: false, required: ['branchId'], properties: filterProperties } } }, async req => {
    const actor = await authenticate(pool, req); const q = req.query as Filters; const params: unknown[] = [];
    const filter = where(actor, q, params);
    const months = (await pool.query(`SELECT to_char(s.issued_on,'YYYY-MM') AS month, count(*)::int AS documents,
        count(*) FILTER (WHERE s.status='void')::int AS voided, count(*) FILTER (WHERE s.status='open')::int AS open,
        coalesce(sum(s.total) FILTER (WHERE s.status<>'void'),0)::text AS total, coalesce(sum(s.discount) FILTER (WHERE s.status<>'void'),0)::text AS discount,
        coalesce(sum(s.balance) FILTER (WHERE s.status='open'),0)::text AS balance
      FROM alegra_sales s WHERE ${filter} GROUP BY 1 ORDER BY 1 DESC`, params)).rows;
    const coverage = (await pool.query(`SELECT min(s.issued_at) AS first, max(s.issued_at) AS last, count(*)::int AS documents,
        coalesce(sum(s.total) FILTER (WHERE s.status<>'void'),0)::text AS total FROM alegra_sales s WHERE ${filter}`, params)).rows[0];
    const batches = owner(actor) ? (await pool.query(`SELECT b.id,b.created_at AS "createdAt",b.file_name AS "fileName",to_char(b.cutoff,'YYYY-MM-DD') AS cutoff,
        b.received,b.inserted,b.duplicates,b.conflicts FROM alegra_history_batches b ORDER BY b.created_at DESC LIMIT 20`)).rows : [];
    return { months, coverage, batches };
  });

  app.get('/api/alegra-history/products', { schema: { querystring: { type: 'object', additionalProperties: false, required: ['branchId'], properties: {
    ...filterProperties, seller: { type: 'string', minLength: 1, maxLength: 200 } } } } }, async req => {
    const actor = await authenticate(pool, req); const q = req.query as Filters; const params: unknown[] = [];
    const filter = where(actor, q, params);
    const items = (await pool.query(`SELECT l.item_name AS name, sum(l.quantity)::text AS quantity, sum(l.total)::text AS total, count(DISTINCT s.source_id)::int AS documents
      FROM alegra_sales s JOIN alegra_sale_lines l ON l.source_id=s.source_id
      WHERE ${filter} AND s.status<>'void' GROUP BY l.item_name ORDER BY sum(l.total) DESC, l.item_name LIMIT 100`, params)).rows;
    return { items };
  });

  app.get('/api/alegra-history/sales', { schema: { querystring: { type: 'object', additionalProperties: false, required: ['branchId'], properties: {
    ...filterProperties, product: { type: 'string', minLength: 1, maxLength: 100 }, seller: { type: 'string', minLength: 1, maxLength: 200 },
    q: { type: 'string', minLength: 1, maxLength: 100 }, status: { enum: ['open', 'closed', 'void', 'draft'] },
    after: { type: 'string', pattern: '^\\d{1,16}_[1-9][0-9]{0,17}$' }, limit: { type: 'string', pattern: '^([1-9]|[1-9][0-9]|100)$' },
  } } } }, async req => {
    const actor = await authenticate(pool, req); const q = req.query as Filters & { after?: string; limit?: string }; const params: unknown[] = [];
    let filter = where(actor, q, params);
    if (q.after) {
      const [micros, sourceId] = q.after.split('_');
      filter += ` AND (s.issued_at, s.source_id) < (to_timestamp($${params.push(micros)}::numeric / 1000000), $${params.push(sourceId)}::bigint)`;
    }
    const limit = Number(q.limit ?? 50);
    const rows = (await pool.query(`SELECT s.source_id::text AS "sourceId",s.number,s.issued_at AS "issuedAt",s.status,s.branch_id AS "branchId",s.station_name AS "stationName",
        s.seller_name AS "sellerName",s.client_name AS "clientName",s.total::text AS total,s.balance::text AS balance,s.payment_form AS "paymentForm",
        (SELECT count(*)::int FROM alegra_sale_lines l WHERE l.source_id=s.source_id) AS "lineCount",
        (extract(epoch FROM s.issued_at) * 1000000)::bigint::text AS micros
      FROM alegra_sales s WHERE ${filter} ORDER BY s.issued_at DESC, s.source_id DESC LIMIT ${limit + 1}`, params)).rows;
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return { items: page.map(({ micros: _m, ...item }) => item), nextCursor: rows.length > limit && last ? `${last.micros}_${last.sourceId}` : null };
  });

  app.get('/api/alegra-history/sales/:sourceId', { schema: { params: { type: 'object', additionalProperties: false, required: ['sourceId'],
    properties: { sourceId: { type: 'string', pattern: '^[1-9][0-9]{0,17}$' } } } } }, async req => {
    const actor = await authenticate(pool, req); const { sourceId } = req.params as { sourceId: string };
    const sale = (await pool.query(`SELECT s.source_id::text AS "sourceId",s.number,s.issued_at AS "issuedAt",s.status,s.branch_id AS "branchId",s.station_name AS "stationName",
        s.warehouse_name AS "warehouseName",s.seller_name AS "sellerName",s.client_name AS "clientName",s.client_identification AS "clientIdentification",
        s.subtotal::text AS subtotal,s.discount::text AS discount,s.tax::text AS tax,s.total::text AS total,s.total_paid::text AS "totalPaid",s.balance::text AS balance,
        s.payment_form AS "paymentForm",s.payment_method AS "paymentMethod"
      FROM alegra_sales s WHERE s.source_id=$1::bigint`, [sourceId])).rows[0];
    if (!sale) throw notFound();
    if (sale.branchId) requireAccess(actor, sale.branchId); else if (!owner(actor)) throw notFound();
    const lines = (await pool.query(`SELECT position,item_name AS name,quantity::text AS quantity,price::text AS price,discount_percent::text AS "discountPercent",total::text AS total
      FROM alegra_sale_lines WHERE source_id=$1::bigint ORDER BY position`, [sourceId])).rows;
    const payments = (await pool.query(`SELECT position,to_char(paid_on,'YYYY-MM-DD') AS date,method,amount::text AS amount,status
      FROM alegra_sale_payments WHERE source_id=$1::bigint ORDER BY position`, [sourceId])).rows;
    return { ...sale, lines, payments };
  });
}
