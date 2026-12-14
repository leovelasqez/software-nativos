import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { resolve, join } from 'node:path';
import { startLocalPostgres } from '../../scripts/local-postgres.ts';
import { migrate } from '../../src/server/db.ts';
import { createApp } from '../../src/server/app.ts';
import { PosEngine } from '../../src/pos/engine.ts';
import { emptyLine } from '../../src/orders-domain.ts';
import type { CommandEvent, SaleV2, PaymentCorrection } from '../../src/orders-domain.ts';
import { shiftReport } from '../../src/server/notification-reports.ts';
import { invariantReport } from '../../src/server/invariants.ts';

// Caso real (13-12-2026): el cajero registró una venta como transferencia y el cliente pagó en efectivo.
test('Corrección de medio de pago: registro inmutable, efectivo esperado y cierre cuadrado', { timeout: 240_000 }, async t => {
  const directory = resolve('.local/test-' + randomUUID()); const password = randomBytes(24).toString('base64url');
  const db = await startLocalPostgres(directory, { password: randomBytes(32).toString('hex') });
  await migrate(db.pool); const app = await createApp({ pool: db.pool, origin: 'http://127.0.0.1:4340' }); let cookie = '';
  const req = (method: 'GET' | 'POST', url: string, payload?: object) => app.inject({ method, url, ...(payload ? { payload } : {}), headers: { host: '127.0.0.1:4340', cookie, 'x-nativos-request': '1' } });
  // La caja de escritorio cifra con Windows DPAPI; en otras plataformas la prueba usa un protector de memoria.
  const protector = process.platform === 'win32' ? undefined : { encrypt: async (v: string) => Buffer.from(v).toString('base64'), decrypt: async (v: string) => Buffer.from(v, 'base64').toString() };
  const engine = await PosEngine.open(join(directory, 'pos'), 'http://127.0.0.1:4340', { ...(protector ? { protector } : {}), request: async (url, init) => {
    const headers = Object.fromEntries(new Headers(init.headers)); headers.host = '127.0.0.1:4340';
    const r = await app.inject({ method: init.method as 'POST' | 'GET', url: new URL(url).pathname + new URL(url).search, headers, ...(init.body ? { payload: String(init.body) } : {}) });
    return new Response(r.body, { status: r.statusCode, headers: r.headers as Record<string, string> });
  } });
  const send = (e: CommandEvent, id = randomUUID()) => engine.executeV2('cashier-fix', id, e);
  const sell = async (productId: string, method: 'transfer' | 'cash', received: string) => {
    const s = engine.stateV2('cashier-fix');
    const order = { ...s.order, lines: [emptyLine({ id: randomUUID(), productId, snapshotId: s.snapshot!.id, quantity: '1', optionIds: [] })] };
    await send({ kind: 'order.save', order }); const saved = engine.stateV2('cashier-fix').order;
    return (await send({ kind: 'sale.split', orderId: saved.id, revision: saved.revision, selection: [{ lineId: saved.lines[0]!.id, quantity: '1' }], customerId: null, tip: { kind: 'amount', value: '0' }, shipping: '0', payments: [{ method, received }] })).sale as SaleV2;
  };
  try {
    const setup = await req('POST', '/api/setup', { name: 'Dueño sintético', login: 'owner-fix', password }); assert.equal(setup.statusCode, 201, setup.body); cookie = `nativos_session=${setup.cookies[0]!.value}`;
    assert.equal((await req('POST', '/api/users', { name: 'Cajero sintético', login: 'cashier-fix', password, role: 'cashier', branchIds: ['centro'], reason: 'Permiso de prueba' })).statusCode, 201);
    const p = await req('POST', '/api/products', { operationId: randomUUID(), branchId: 'centro', reason: 'Prueba sintética', type: 'finished', name: 'Bebida sintética', reference: 'FIX-1', category: 'Prueba', presentation: '12 onz', unit: 'unit', price: '27000', tax: null, description: '' });
    assert.equal(p.statusCode, 200, p.body); const productId = p.json().id;
    const branch = (await req('GET', '/api/branches/centro')).json(); await engine.login('owner-fix', password); await engine.enroll(branch.devices[0].id, 'owner-fix');
    await engine.login('cashier-fix', password);
    await engine.execute('cashier-fix', 'shift.open', { operationId: randomUUID(), openingCash: '50000' });
    const sale = await sell(productId, 'transfer', '27000'); const shiftId = engine.store.shift()!.id;
    assert.equal(engine.store.shift()!.expected, '50000');

    let correction: PaymentCorrection;
    await t.test('el cajero cambia transferencia por efectivo y el esperado sube', async () => {
      await assert.rejects(send({ kind: 'sale.payment_correction', saleId: sale.id, payments: [{ method: 'transfer', received: '27000' }], reason: 'Sin cambio real' }), /distinto/);
      await assert.rejects(send({ kind: 'sale.payment_correction', saleId: sale.id, payments: [{ method: 'cash', received: '30000' }], reason: 'Con cambio' }), /exactamente/);
      const r = await send({ kind: 'sale.payment_correction', saleId: sale.id, payments: [{ method: 'cash', received: '27000' }], reason: 'El cliente pagó en efectivo' });
      correction = r.correction as PaymentCorrection;
      assert.deepEqual(correction.previousPayments.map(x => [x.method, x.applied]), [['transfer', '27000']]);
      assert.deepEqual(correction.payments.map(x => [x.method, x.applied]), [['cash', '27000']]);
      assert.equal(correction.cashDelta, '27000'); assert.equal(engine.store.shift()!.expected, '77000');
      await engine.sync(); assert.equal(engine.store.pending().length, 0, engine.message);
    });
    await t.test('el servidor guarda el registro sin tocar la venta, y el cierre cuadra', async () => {
      const stored = (await db.pool.query('SELECT sale_id,shift_id,reason,cash_applied::text,data FROM pos_payment_corrections')).rows;
      assert.equal(stored.length, 1); assert.equal(stored[0].sale_id, sale.id); assert.equal(stored[0].shift_id, shiftId);
      assert.equal(stored[0].reason, 'El cliente pagó en efectivo'); assert.equal(stored[0].cash_applied, '27000.000000'); assert.deepEqual(stored[0].data, correction);
      assert.deepEqual((await db.pool.query('SELECT data FROM pos_sales WHERE id=$1', [sale.id])).rows[0].data.payments, sale.payments);
      await assert.rejects(db.pool.query('DELETE FROM pos_payment_corrections'));
      const c = await db.pool.connect(); try {
        const preview = await shiftReport(c, shiftId, Date.now());
        assert.equal(preview!.shift.expected, '77000');
        const row = (m: string) => preview!.payments.find(x => x.method === m)!;
        assert.equal(row('transfer').sales, '27000'); assert.equal(row('transfer').correction, '-27000'); assert.equal(row('transfer').net, '0');
        assert.equal(row('cash').correction, '27000'); assert.equal(row('cash').net, '27000');
        const entry = preview!.movements.find(m => m.kind === 'payment_correction')!;
        assert.equal(entry.reason, 'El cliente pagó en efectivo'); assert.equal(entry.cashDelta, '27000');
      } finally { c.release(); }
      const report = await req('GET', '/api/reports/sales?branchId=centro&paymentMethod=cash');
      assert.equal(report.statusCode, 200, report.body);
      const item = report.json().items.find((i: { id: string }) => i.id === sale.id);
      assert.ok(item, 'la venta aparece con su medio corregido'); assert.equal(item.paymentCorrections.length, 1);
      // El resumen de Informes → Ventas cuenta la venta con el medio final, no con el original.
      const summary = report.json().summary;
      assert.deepEqual(summary.byMethod, [{ method: 'cash', amount: '27000', count: 1 }]); assert.equal(summary.corrected, 1);
      await engine.execute('cashier-fix', 'shift.close', { operationId: randomUUID(), counted: '77000' }); await engine.sync(); assert.equal(engine.store.pending().length, 0, engine.message);
      const shift = (await db.pool.query('SELECT expected::text,difference::text FROM pos_shifts WHERE id=$1', [shiftId])).rows[0];
      assert.equal(shift.expected, '77000.000000'); assert.equal(shift.difference, '0.000000');
      assert.deepEqual((await invariantReport(db.pool)).violations, []);
    });
    await t.test('no se corrige una venta de un turno ya cerrado', async () => {
      await engine.execute('cashier-fix', 'shift.open', { operationId: randomUUID(), openingCash: '0' });
      await assert.rejects(send({ kind: 'sale.payment_correction', saleId: sale.id, payments: [{ method: 'transfer', received: '27000' }], reason: 'Intento tardío' }), /turno abierto/);
    });
  } finally { engine.close(); await app.close(); await db.stop(); }
});
