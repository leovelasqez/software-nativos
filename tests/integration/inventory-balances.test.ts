import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import fc from 'fast-check';
import { propertyOptions } from '../property-options.ts';
import { startLocalPostgres } from '../../scripts/local-postgres.ts';
import { migrate } from '../../src/server/db.ts';
import { createApp } from '../../src/server/app.ts';

test('Rendimiento (propiedad): el saldo derivado coincide con la suma de movimientos y el historial reciente no omite ni repite filas', { timeout: 180_000 }, async () => {
  const db = await startLocalPostgres(resolve('.local/inventory-balances-test-' + randomUUID()), { password: randomBytes(32).toString('hex') });
  const origin = 'http://127.0.0.1:4362'; const app = await createApp({ pool: db.pool, origin, notificationScheduler: false });
  try {
    await migrate(db.pool);
    const writeHeaders = { host: '127.0.0.1:4362', 'x-nativos-request': '1' };
    const setup = await app.inject({ method: 'POST', url: '/api/setup', headers: writeHeaders, payload: { name: 'Dueño Saldos', login: 'balance-owner', password: randomBytes(24).toString('base64url') } });
    assert.equal(setup.statusCode, 201, setup.body);
    const headers = { ...writeHeaders, cookie: `nativos_session=${setup.cookies[0]!.value}` };
    const actor = (await db.pool.query("SELECT id FROM app_users WHERE login='balance-owner'")).rows[0].id;
    await db.pool.query("INSERT INTO pos_shifts(id,device_id,branch_id,actor_id,opening_cash,opened_at) VALUES('bal-shift','centro-caja','centro',$1,0,now())", [actor]);
    await db.pool.query("INSERT INTO pos_sales(id,order_id,shift_id,device_id,branch_id,actor_id,receipt_number,data,cash_applied,occurred_at,review_required) VALUES('bal-sale','bal-sale','bal-shift','centro-caja','centro',$1,'bal-sale','{}',0,now(),false)", [actor]);
    for (const item of ['bal-a', 'bal-b', 'bal-c']) await db.pool.query("INSERT INTO inventory_items(id,name,reference,kind,base_unit) VALUES($1,$1,$1,'raw','g')", [item]);
    const quantity = fc.tuple(fc.integer({ min: -9_999_999, max: 9_999_999 }), fc.integer({ min: 0, max: 999_999 }))
      .map(([whole, fraction]) => `${whole}.${String(fraction).padStart(6, '0')}`);
    const movement = fc.record({ item: fc.constantFrom('bal-a', 'bal-b', 'bal-c'), warehouse: fc.constantFrom('centro-venta', 'milan-venta'),
      quantity, at: fc.integer({ min: 0, max: 5 }) });
    let run = 0;
    await fc.assert(fc.asyncProperty(fc.array(movement, { maxLength: 40 }), fc.integer({ min: 1, max: 7 }), async (moves, limit) => {
      run++;
      for (const [index, m] of moves.entries()) {
        // Entries and sale consumption; repeated timestamps exercise the id tiebreak of the cursor.
        const negative = m.quantity.startsWith('-');
        await db.pool.query("INSERT INTO inventory_movements(id,item_id,warehouse_id,kind,quantity,reason,sale_id,created_at) VALUES($1,$2,$3,$4,$5,'Saldo sintético',$6,$7)",
          [`bal-${run}-${index}`, m.item, m.warehouse, negative ? 'sale' : 'initial', m.quantity, negative ? 'bal-sale' : null, new Date(Date.UTC(2026, 0, 1, 0, 0, m.at, run % 7))]);
      }
      const mismatches = await db.pool.query(`SELECT * FROM (SELECT warehouse_id,item_id,sum(quantity) AS total FROM inventory_movements GROUP BY 1,2) s
        FULL JOIN inventory_balances b USING(warehouse_id,item_id) WHERE s.total::text IS DISTINCT FROM b.quantity::text`);
      assert.deepEqual(mismatches.rows, []);
      const stock = await app.inject({ url: '/api/warehouses/centro-venta/stock?branchId=centro&limit=100', headers });
      assert.equal(stock.statusCode, 200, stock.body);
      const totals = new Map((await db.pool.query("SELECT item_id,coalesce(sum(quantity),0)::text AS q FROM inventory_movements WHERE warehouse_id='centro-venta' GROUP BY 1")).rows.map(r => [r.item_id, r.q]));
      for (const row of stock.json().items as { itemId: string; quantity: string }[]) assert.equal(row.quantity, totals.get(row.itemId) ?? '0');
      const seen: string[] = []; let before: string | null = null;
      do {
        const page: Awaited<ReturnType<typeof app.inject>> = await app.inject({ url: `/api/warehouses/centro-venta/movements?branchId=centro&order=recent&limit=${limit}` + (before ? '&before=' + encodeURIComponent(before) : ''), headers });
        assert.equal(page.statusCode, 200, page.body);
        const body = page.json() as { items: { id: string }[]; nextCursor: string | null };
        assert.ok(body.items.length <= limit);
        seen.push(...body.items.map(item => item.id)); before = body.nextCursor;
      } while (before);
      const expected = (await db.pool.query("SELECT id FROM inventory_movements WHERE warehouse_id='centro-venta' ORDER BY created_at DESC,id DESC")).rows.map(r => r.id);
      assert.deepEqual(seen, expected);
    }), propertyOptions(25));
  } finally { await app.close(); await db.stop(); }
});
