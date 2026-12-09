import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import fc from 'fast-check';
import { propertyOptions } from '../property-options.ts';
import { startLocalPostgres } from '../../scripts/local-postgres.ts';
import { migrate } from '../../src/server/db.ts';
import { createApp } from '../../src/server/app.ts';
import { normalizeAlegraInvoice } from '../../src/alegra-history.ts';
import { alegraInvoice } from '../alegra-fixture.ts';

const host = '127.0.0.1:4391';
const effects = ['inventory_movements', 'pos_shifts', 'pos_sales', 'loyalty_ledger', 'pos_cash_movements', 'customers'];

test('AC-011-02/03 — historial de Alegra idempotente, por corte y sin efectos operativos', { timeout: 240_000 }, async t => {
  const db = await startLocalPostgres(resolve('.local/test-alegra-' + randomUUID()), { password: randomBytes(32).toString('hex') });
  await migrate(db.pool);
  const app = await createApp({ pool: db.pool, origin: 'http://' + host });
  const password = randomBytes(24).toString('base64url');
  let cookie = '';
  const req = (method: 'GET' | 'POST', url: string, payload?: object) => app.inject({ method, url, headers: { host, cookie, 'x-nativos-request': '1' }, ...(payload ? { payload } : {}) });
  const upload = (invoices: unknown[], cutoff = '2026-12-08', operationId = randomUUID()) => req('POST', '/api/alegra-history/batches', { operationId, fileName: 'invoices.ndjson', cutoff, invoices });
  const counts = async () => Object.fromEntries(await Promise.all(effects.map(async table => [table, (await db.pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n])));
  const day = (index: number) => `2026-${String(10 + (index % 2)).padStart(2, '0')}-${String(1 + (index % 28)).padStart(2, '0')}`;
  const invoice = (id: number, extra: Record<string, unknown> = {}) => normalizeAlegraInvoice(alegraInvoice(id, { date: day(id), datetime: `${day(id)} 10:00:00`,
    station: id % 3 === 0 ? undefined : { name: id % 3 === 1 ? 'MILAN' : 'CENTRO' }, warehouse: id % 3 === 0 ? { id: '9', name: 'Desconocida' } : { id: '1', name: 'Principal' }, ...extra }));
  try {
    const setup = await req('POST', '/api/setup', { name: 'Dueño Historial', login: 'owner-alegra', password });
    assert.equal(setup.statusCode, 201, setup.body); cookie = `nativos_session=${setup.cookies[0]!.value}`;
    const before = await counts();

    await t.test('AC-011-02: repetir la carga conserva documentos únicos y no cambia inventario, turnos, caja ni puntos', async () => {
      const first = Array.from({ length: 120 }, (_, index) => invoice(1000 + index));
      const operationId = randomUUID();
      const created = await upload(first, '2026-12-08', operationId);
      assert.equal(created.statusCode, 200, created.body);
      assert.deepEqual({ ...(created.json() as object), id: undefined }, { id: undefined, received: 120, inserted: 120, duplicates: 0, conflicts: 0, conflictIds: [], replayed: false });
      const replay = await upload(first, '2026-12-08', operationId);
      assert.equal(replay.json().replayed, true);
      const again = await upload(first);
      assert.equal(again.json().inserted, 0); assert.equal(again.json().duplicates, 120);
      assert.equal((await db.pool.query('SELECT count(*)::int AS n FROM alegra_sales')).rows[0].n, 120);
      assert.equal((await db.pool.query('SELECT count(*)::int AS n FROM alegra_sale_lines')).rows[0].n, 120);
      assert.deepEqual(await counts(), before);
      const changed = await upload([{ ...first[0]!, total: '99999' }]);
      assert.equal(changed.json().conflicts, 1); assert.deepEqual(changed.json().conflictIds, [first[0]!.sourceId]);
      assert.equal((await db.pool.query('SELECT total::text FROM alegra_sales WHERE source_id=$1', [first[0]!.sourceId])).rows[0].total, '17000');
      await assert.rejects(db.pool.query('DELETE FROM alegra_sales'), /alegra_history_is_append_only/);
    });

    await t.test('AC-011-03 (propiedad): una extracción final que repite la primera carga y agrega documentos cubre el período sin omisiones ni duplicados', async () => {
      await fc.assert(fc.asyncProperty(fc.uniqueArray(fc.integer({ min: 5000, max: 9000 }), { minLength: 1, maxLength: 60 }), fc.integer({ min: 1, max: 250 }), async (ids, size) => {
        const all = ids.map(id => invoice(id));
        const known = new Set((await db.pool.query<{ id: string }>('SELECT source_id::text AS id FROM alegra_sales')).rows.map(r => r.id));
        const cut = Math.ceil(all.length / 2);
        await upload(all.slice(0, cut));
        for (let start = 0; start < all.length; start += size) assert.equal((await upload(all.slice(start, start + size))).json().conflicts, 0);
        const stored = (await db.pool.query<{ id: string }>('SELECT source_id::text AS id FROM alegra_sales WHERE source_id=ANY($1::bigint[])', [ids])).rows.map(r => r.id).sort();
        assert.deepEqual(stored, [...new Set(ids.map(String))].sort());
        assert.ok(ids.every(id => known.has(String(id)) || stored.includes(String(id))));
      }), propertyOptions(20));
      assert.deepEqual(await counts(), before);
    });

    await t.test('REQ-011-02: el corte rechaza facturas posteriores y documentos repetidos en el lote', async () => {
      const late = await upload([invoice(20001, { date: '2026-12-09' })], '2026-12-08');
      assert.equal(late.statusCode, 400); assert.equal(late.json().code, 'after_cutoff');
      const twice = await upload([invoice(20002), invoice(20002)]);
      assert.equal(twice.json().code, 'duplicate_in_batch');
      assert.equal((await req('POST', '/api/alegra-history/batches', { operationId: randomUUID(), fileName: 'x', cutoff: '2026-12-08', invoices: [{ sourceId: '1' }] })).statusCode, 400);
    });

    await t.test('REQ-011-02: consulta por mes, sede, producto y detalle; sin sede solo la ve el dueño', async () => {
      const summary = (await req('GET', '/api/alegra-history/summary?branchId=all')).json();
      const total = (await db.pool.query("SELECT count(*)::int AS n FROM alegra_sales")).rows[0].n;
      assert.equal(summary.coverage.documents, total);
      assert.equal(summary.months.reduce((n: number, m: { documents: number }) => n + m.documents, 0), total);
      const milan = (await req('GET', '/api/alegra-history/summary?branchId=milan')).json();
      const unassigned = (await req('GET', '/api/alegra-history/summary?branchId=unassigned')).json();
      const centro = (await req('GET', '/api/alegra-history/summary?branchId=centro')).json();
      assert.equal(milan.coverage.documents + centro.coverage.documents + unassigned.coverage.documents, total);
      assert.ok(unassigned.coverage.documents > 0);
      const seen = new Set<string>(); let after = '';
      do {
        const page = (await req('GET', `/api/alegra-history/sales?branchId=all&limit=37${after ? '&after=' + after : ''}`)).json();
        for (const item of page.items) { assert.ok(!seen.has(item.sourceId)); seen.add(item.sourceId); }
        after = page.nextCursor ?? '';
      } while (after);
      assert.equal(seen.size, total);
      const products = (await req('GET', '/api/alegra-history/products?branchId=all&from=2026-10-01&to=2026-10-31')).json();
      assert.equal(products.items[0].name, 'copo semillas chía');
      const filtered = (await req('GET', '/api/alegra-history/sales?branchId=all&product=semillas&seller=GABY&limit=5')).json();
      assert.equal(filtered.items.length, 5);
      const detail = await req('GET', `/api/alegra-history/sales/${filtered.items[0].sourceId}`);
      assert.equal(detail.statusCode, 200); assert.equal(detail.json().lines.length, 1); assert.equal(detail.json().payments.length, 1);

      const user = await req('POST', '/api/users', { name: 'Encargado Centro', login: 'alegra-manager', password, role: 'manager', branchIds: ['centro'], reason: 'Prueba de permisos' });
      assert.equal(user.statusCode, 201, user.body);
      const owner = cookie;
      const login = await app.inject({ method: 'POST', url: '/api/login', payload: { login: 'alegra-manager', password }, headers: { host, 'x-nativos-request': '1' } });
      cookie = `nativos_session=${login.cookies[0]!.value}`;
      assert.equal((await req('GET', '/api/alegra-history/summary?branchId=all')).json().coverage.documents, centro.coverage.documents);
      assert.equal((await req('GET', '/api/alegra-history/summary?branchId=milan')).statusCode, 403);
      assert.equal((await req('GET', '/api/alegra-history/summary?branchId=unassigned')).statusCode, 403);
      assert.equal((await upload([invoice(30001)])).statusCode, 403);
      const hidden = (await db.pool.query("SELECT source_id::text AS id FROM alegra_sales WHERE branch_id IS NULL LIMIT 1")).rows[0].id;
      assert.equal((await req('GET', `/api/alegra-history/sales/${hidden}`)).statusCode, 404);
      cookie = '';
      assert.equal((await req('GET', '/api/alegra-history/summary?branchId=all')).statusCode, 401);
      cookie = owner;
    });
  } finally { await app.close(); await db.stop(); }
});
