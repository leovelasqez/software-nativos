import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { startLocalPostgres } from '../../scripts/local-postgres.ts';
import { migrate } from '../../src/server/db.ts';
import { createApp } from '../../src/server/app.ts';

// UAT-1112-01: la Caja consulta /api/pos/authorize cada 15 s; si su catálogo, clientes y puntos ya están al día,
// el servidor solo renueva la concesión y no vuelve a enviar todo el catálogo.
test('UAT-1112-01 — authorize omite catálogo, clientes y puntos cuando la Caja ya los tiene', { timeout: 120_000 }, async () => {
  const db = await startLocalPostgres(resolve('.local/authorize-digest-' + randomUUID()), { password: randomBytes(32).toString('hex') });
  const app = await createApp({ pool: db.pool, origin: 'http://127.0.0.1:4363' });
  const base = { host: '127.0.0.1:4363', 'x-nativos-request': '1' };
  let cookie = '';
  const request = (url: string, payload: object, token?: string) => app.inject({ method: 'POST', url, payload, headers: { ...base, cookie, ...(token ? { 'x-pos-token': token } : {}) } });
  try {
    await migrate(db.pool);
    const setup = await request('/api/setup', { name: 'Dueño pruebas', login: 'digest-owner', password: randomBytes(24).toString('base64url') });
    assert.equal(setup.statusCode, 201, setup.body); cookie = `nativos_session=${setup.cookies[0]!.value}`;
    const enrolled = await request('/api/pos/enroll', { deviceId: 'centro-caja', installationId: randomUUID() }); assert.equal(enrolled.statusCode, 200, enrolled.body);
    const token = enrolled.json().token as string;
    const authorize = async (extra: object = {}) => { const r = await request('/api/pos/authorize', { deviceId: 'centro-caja', previous: null, sellerSupport: true, ...extra }, token); assert.equal(r.statusCode, 200, r.body); return r.json(); };

    const first = await authorize();
    assert.match(first.digest, /^[0-9a-f]{64}$/); assert.ok(first.snapshot); assert.ok(Array.isArray(first.customers)); assert.equal(first.unchanged, undefined);

    const same = await authorize({ knownDigest: first.digest });
    assert.equal(same.unchanged, true); assert.equal(same.digest, first.digest);
    assert.equal(same.snapshot, undefined); assert.equal(same.customers, undefined); assert.equal(same.loyalty, undefined);
    assert.ok(same.signed?.document); assert.notEqual(same.signed.document, first.signed.document, 'la concesión se renueva siempre');
    assert.ok('openShift' in same);

    // UAT-1612-01: turnos compartidos, cierres y salidas por compras tampoco se reenvían si no cambiaron.
    assert.match(first.shiftsDigest, /^[0-9a-f]{64}$/); assert.ok(Array.isArray(first.sharedShifts)); assert.ok(Array.isArray(first.closedShiftIds)); assert.equal(first.shiftsUnchanged, undefined);
    const sameShifts = await authorize({ knownDigest: first.digest, knownShiftsDigest: first.shiftsDigest });
    assert.equal(sameShifts.shiftsUnchanged, true); assert.equal(sameShifts.shiftsDigest, first.shiftsDigest);
    assert.equal(sameShifts.sharedShifts, undefined); assert.equal(sameShifts.closedShiftIds, undefined); assert.equal(sameShifts.purchaseCashMovements, undefined);
    assert.ok('openShift' in sameShifts);
    const staleShifts = await authorize({ knownShiftsDigest: '0'.repeat(64) });
    assert.equal(staleShifts.shiftsUnchanged, undefined); assert.deepEqual(staleShifts.closedShiftIds, first.closedShiftIds);

    const stale = await authorize({ knownDigest: '0'.repeat(64) });
    assert.equal(stale.unchanged, undefined); assert.equal(stale.digest, first.digest); assert.deepEqual(stale.snapshot, first.snapshot);

    const customer = await request('/api/customers', { operationId: randomUUID(), branchId: 'centro', name: 'Cliente sintético', document: 'DIGEST-1', phone: '3000000000', email: '', address: '' });
    assert.equal(customer.statusCode, 200, customer.body);
    const changed = await authorize({ knownDigest: first.digest });
    assert.equal(changed.unchanged, undefined); assert.notEqual(changed.digest, first.digest);
    assert.ok(changed.customers.some((c: { document?: string }) => c.document === 'DIGEST-1'));
  } finally { await app.close(); await db.stop(); }
});
