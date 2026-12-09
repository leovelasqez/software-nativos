import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { startLocalPostgres } from '../../scripts/local-postgres.ts';
import { migrate } from '../../src/server/db.ts';
import { createApp } from '../../src/server/app.ts';
import { findViolations } from '../../src/server/invariants.ts';
import { payloadHash } from '../../src/pos-crypto.ts';
import { emptyLine, upgradeOrder } from '../../src/orders-domain.ts';
import type { Authorization, Signed, Snapshot } from '../../src/pos-domain.ts';

// Contraejemplos encontrados al buscar invariantes implícitos (docs/invariants.md).
// Cada prueba reproduce la secuencia que antes violaba la regla y comprueba que ahora se rechaza.
test('Invariantes: contraejemplos corregidos', { timeout: 240_000 }, async t => {
  const db = await startLocalPostgres(resolve('.local/test-' + randomUUID()), { password: randomBytes(32).toString('hex') });
  const host = '127.0.0.1:4372'; const app = await createApp({ pool: db.pool, origin: 'http://' + host, notificationScheduler: false });
  const password = randomBytes(24).toString('base64url');
  const call = (method: 'POST' | 'PATCH' | 'GET', url: string, cookie: string, payload?: object, token?: string) => app.inject({ method, url, ...(payload ? { payload } : {}),
    headers: { host, cookie, 'x-nativos-request': '1', ...(token ? { 'x-pos-token': token } : {}) } });
  try {
    await migrate(db.pool);
    const setup = await call('POST', '/api/setup', '', { name: 'Dueña A', login: 'owner-a', password }); assert.equal(setup.statusCode, 201, setup.body);
    const a = `nativos_session=${setup.cookies[0]!.value}`; const aId = (await call('GET', '/api/me', a)).json().user.id as string;

    await t.test('INV-20: ninguna sucursal queda sin un dueño activo que la administre', async () => {
      const branch = await call('POST', '/api/branches', a, { name: 'Sucursal sintética', reason: 'Prueba de invariantes' }); assert.equal(branch.statusCode, 201, branch.body);
      const created = await call('POST', '/api/users', a, { name: 'Dueño B', login: 'owner-b', password, role: 'owner', branchIds: ['centro', 'milan'], reason: 'Segundo dueño sintético' });
      assert.equal(created.statusCode, 201, created.body);
      // Antes: A podía retirarse la sucursal nueva o desactivarse; B no la ve y nadie podía volver a administrarla.
      const narrowed = await call('PATCH', `/api/users/${aId}`, a, { branchIds: ['centro', 'milan'], reason: 'Quitar sucursal propia' });
      assert.equal(narrowed.statusCode, 409, narrowed.body); assert.equal(narrowed.json().code, 'branch_without_admin');
      const disabled = await call('PATCH', `/api/users/${aId}`, a, { active: false, reason: 'Desactivar dueña' });
      assert.equal(disabled.statusCode, 409, disabled.body);
      assert.deepEqual(await findViolations(db.pool), []);
      // Las demás sucursales siguen administrables por B, así que A sí puede retirarse de ellas.
      const narrowedOk = await call('PATCH', `/api/users/${aId}`, a, { branchIds: ['milan', branch.json().id], reason: 'Quitar Centro a la dueña A' });
      assert.equal(narrowedOk.statusCode, 200, narrowedOk.body);
    });

    await t.test('INV-21: un pedido de Caja no se cobra dos veces mezclando el cobro v1 y el pedido v2', async () => {
      const login = await call('POST', '/api/login', '', { login: 'owner-b', password }); assert.equal(login.statusCode, 200, login.body);
      const b = `nativos_session=${login.cookies[0]!.value}`;
      const product = await call('POST', '/api/products', b, { operationId: randomUUID(), branchId: 'centro', reason: 'Producto para contraejemplo', type: 'finished',
        name: 'Producto sintético', reference: 'INV-CX', category: 'Pruebas', presentation: 'Unidad', unit: 'unit', price: '10000', tax: null, description: '' });
      assert.equal(product.statusCode, 200, product.body);
      const enrolled = await call('POST', '/api/pos/enroll', b, { deviceId: 'centro-caja', installationId: randomUUID() }); assert.equal(enrolled.statusCode, 200, enrolled.body);
      const token = enrolled.json().token as string;
      const authorized = await call('POST', '/api/pos/authorize', b, { deviceId: 'centro-caja', previous: null }, token); assert.equal(authorized.statusCode, 200, authorized.body);
      const signed = authorized.json().signed as Signed; const snapshot = authorized.json().snapshot as Snapshot;
      let sequence = 0; let previous: string | null = null;
      const sync = async (event: object, version: number) => {
        const payload = JSON.stringify({ occurredAtMs: Date.now(), ...event }); const grant = (JSON.parse(signed.document) as Authorization).grant;
        const operation = { version: 1, operationId: randomUUID(), deviceId: 'centro-caja', branchId: 'centro', actorId: grant.actorId, sequence: sequence + 1,
          previousOperationId: previous, payloadHash: payloadHash(payload), payloadVersion: version };
        const r = await call('POST', '/api/pos/sync', b, { operation, payload, signed }, token);
        if (r.statusCode === 200) { sequence++; previous = operation.operationId; } return r;
      };
      const shiftId = randomUUID(); assert.equal((await sync({ kind: 'shift.open', shiftId, openingCash: '0' }, 1)).statusCode, 200);
      const line = emptyLine({ id: randomUUID(), productId: product.json().id, snapshotId: snapshot.id, quantity: '1', optionIds: [] });
      const charge = (orderId: string) => ({ kind: 'sale.charge', shiftId, orderId, snapshotId: snapshot.id, lines: [{ ...line, id: randomUUID() }].map(({ id, productId, snapshotId, quantity, optionIds }) => ({ id, productId, snapshotId, quantity, optionIds })),
        payment: { method: 'cash', received: '10000' } });
      // Pedido v2 abierto y luego un cobro v1 con el mismo identificador: antes se aceptaba y el pedido seguía cobrable.
      const order = { ...upgradeOrder({ id: randomUUID(), revision: 0, snapshotId: snapshot.id, lines: [] }), lines: [line] };
      assert.equal((await sync({ kind: 'order.save', order, shiftId }, 2)).statusCode, 200);
      const legacy = await sync(charge(order.id), 1); assert.equal(legacy.statusCode, 409, legacy.body); assert.equal(legacy.json().code, 'order_already_charged');
      // Cobro v1 y luego un pedido v2 nuevo con el mismo identificador.
      const charged = randomUUID(); assert.equal((await sync(charge(charged), 1)).statusCode, 200);
      const reused = await sync({ kind: 'order.save', order: { ...order, id: charged }, shiftId }, 2);
      assert.equal(reused.statusCode, 409, reused.body); assert.equal(reused.json().code, 'order_already_charged');
      assert.equal((await db.pool.query('SELECT count(*)::int AS n FROM pos_sales')).rows[0].n, 1);
      assert.deepEqual(await findViolations(db.pool), []);
      // INV-23: con el reloj del navegador atrasado, el cierre no queda antes de la última venta del turno.
      const later = Date.now() + 60_000;
      assert.equal((await sync({ ...charge(randomUUID()), occurredAtMs: later }, 1)).statusCode, 200);
      assert.equal((await sync({ kind: 'shift.close', shiftId, counted: '20000', occurredAtMs: later - 30_000 }, 1)).statusCode, 200);
      const closed = (await db.pool.query('SELECT closed_at FROM pos_shifts WHERE id=$1', [shiftId])).rows[0].closed_at as Date;
      assert.equal(closed.getTime(), later);
      assert.deepEqual(await findViolations(db.pool), []);
      // INV-22: un ajuste no deja el saldo de puntos en negativo.
      const customer = await call('POST', '/api/customers', b, { operationId: randomUUID(), branchId: 'centro', name: 'Cliente sintético', document: 'INV-CX-1', phone: '3000000000', email: '', address: 'Dirección sintética' });
      assert.equal(customer.statusCode, 200, customer.body);
      assert.equal((await call('POST', '/api/loyalty/enroll', b, { operationId: randomUUID(), branchId: 'centro', customerId: customer.json().id })).statusCode, 200);
      const adjust = (delta: string) => call('POST', '/api/loyalty/adjust', b, { operationId: randomUUID(), branchId: 'centro', customerId: customer.json().id, delta, reason: 'Ajuste sintético' });
      assert.equal((await adjust('30')).statusCode, 200);
      const negative = await adjust('-31'); assert.equal(negative.statusCode, 409, negative.body); assert.equal(negative.json().code, 'insufficient_points');
      assert.equal((await adjust('-30')).statusCode, 200);
      assert.deepEqual(await findViolations(db.pool), []);
    });
  } finally { await app.close(); await db.stop(); }
});
