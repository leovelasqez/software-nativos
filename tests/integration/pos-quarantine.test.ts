import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { startLocalPostgres } from '../../scripts/local-postgres.ts';
import { migrate } from '../../src/server/db.ts';
import { createApp } from '../../src/server/app.ts';
import { findViolations } from '../../src/server/invariants.ts';
import { payloadHash } from '../../src/pos-crypto.ts';
import type { Authorization, Signed } from '../../src/pos-domain.ts';

// UAT-1212-02 (Centro, 10-12-2026): una operación auténtica que el servidor rechaza por reglas de negocio
// dejaba la Caja bloqueada. A pedido de la Caja se guarda íntegra para revisión del dueño, la cadena de
// secuencia sigue y no se aplica nada al negocio. Sin el pedido, el rechazo es el mismo de siempre.
test('UAT-1212-02 — una operación rechazada se aparta para revisión sin bloquear la Caja', { timeout: 180_000 }, async () => {
  const db = await startLocalPostgres(resolve('.local/test-' + randomUUID()), { password: randomBytes(32).toString('hex') });
  const host = '127.0.0.1:4383'; const app = await createApp({ pool: db.pool, origin: 'http://' + host, notificationScheduler: false });
  let cookie = '';
  const post = (url: string, payload: object, token?: string) => app.inject({ method: 'POST', url, payload,
    headers: { host, cookie, 'x-nativos-request': '1', ...(token ? { 'x-pos-token': token } : {}) } });
  const get = (url: string) => app.inject({ method: 'GET', url, headers: { host, cookie } });
  try {
    await migrate(db.pool);
    const setup = await post('/api/setup', { name: 'Dueña cuarentena', login: 'q-owner', password: randomBytes(24).toString('base64url') });
    assert.equal(setup.statusCode, 201, setup.body); cookie = `nativos_session=${setup.cookies[0]!.value}`;
    const enrolled = await post('/api/pos/enroll', { deviceId: 'centro-caja', installationId: randomUUID() }); assert.equal(enrolled.statusCode, 200, enrolled.body);
    const token = enrolled.json().token as string;
    const authorized = await post('/api/pos/authorize', { deviceId: 'centro-caja', previous: null }, token); assert.equal(authorized.statusCode, 200, authorized.body);
    const signed = authorized.json().signed as Signed; const grant = (JSON.parse(signed.document) as Authorization).grant;
    let sequence = authorized.json().snapshot.serverSequence as number, previous = authorized.json().snapshot.serverOperationId as string | null;
    const envelope = (event: object) => {
      const payload = JSON.stringify({ ...event, occurredAtMs: Date.now() });
      return { operation: { version: 1, operationId: randomUUID(), deviceId: 'centro-caja', branchId: 'centro', actorId: grant.actorId,
        sequence: sequence + 1, previousOperationId: previous, payloadHash: payloadHash(payload), payloadVersion: 1 }, payload, signed };
    };
    const advance = (body: ReturnType<typeof envelope>) => { sequence = body.operation.sequence; previous = body.operation.operationId; };

    const shiftId = randomUUID(); const open = envelope({ kind: 'shift.open', shiftId, openingCash: '50000' });
    assert.equal((await post('/api/pos/sync', open, token)).statusCode, 200); advance(open);

    // El turno de prueba borrado del servidor: su cierre es rechazado y, sin el pedido, nada cambia.
    const ghost = envelope({ kind: 'shift.close', shiftId: randomUUID(), counted: '62600' });
    const rejected = await post('/api/pos/sync', ghost, token);
    assert.equal(rejected.statusCode, 409); assert.equal(rejected.json().code, 'shift_conflict');
    assert.equal((await db.pool.query('SELECT count(*)::int AS n FROM pos_quarantine')).rows[0].n, 0);

    // El pedido no salta la autenticidad: una firma alterada sigue rechazada.
    const forged = { ...ghost, signed: { ...signed, signature: signed.signature.slice(0, -4) + 'AAAA' }, quarantine: true };
    assert.equal((await post('/api/pos/sync', forged, token)).statusCode, 403);

    // A pedido de la Caja se aparta: respuesta aceptada con el motivo, recibo en la cadena y nada aplicado.
    const kept = await post('/api/pos/sync', { ...ghost, quarantine: true }, token);
    assert.equal(kept.statusCode, 200, kept.body);
    assert.deepEqual(kept.json().quarantined, { code: 'shift_conflict', message: rejected.json().message });
    assert.equal(kept.json().reviewRequired, true); assert.deepEqual(kept.json().receipt, ghost.operation); advance(ghost);
    const row = (await db.pool.query('SELECT * FROM pos_quarantine')).rows[0];
    assert.equal(row.operation_id, ghost.operation.operationId); assert.equal(row.payload, ghost.payload); assert.equal(row.kind, 'shift.close');
    assert.equal((await db.pool.query('SELECT count(*)::int AS n FROM pos_shifts WHERE closed_at IS NOT NULL')).rows[0].n, 0);
    // Reenviar la misma operación devuelve el mismo acuse, sin duplicar.
    assert.deepEqual((await post('/api/pos/sync', { ...ghost, quarantine: true }, token)).json(), kept.json());
    assert.equal((await db.pool.query('SELECT count(*)::int AS n FROM pos_quarantine')).rows[0].n, 1);

    // La fila sigue: el cierre real del turno se aplica normalmente.
    const close = envelope({ kind: 'shift.close', shiftId, counted: '50000' });
    const closed = await post('/api/pos/sync', close, token); assert.equal(closed.statusCode, 200, closed.body);
    assert.equal(closed.json().quarantined, undefined); advance(close);
    assert.equal((await db.pool.query('SELECT (counted=50000) AS ok FROM pos_shifts WHERE id=$1', [shiftId])).rows[0].ok, true);
    assert.deepEqual(await findViolations(db.pool), []);

    // El dueño la ve en Administración y la marca revisada.
    for (const branchId of ['centro', 'all']) {
      const list = await get(`/api/pos/quarantine?branchId=${branchId}`); assert.equal(list.statusCode, 200, list.body);
      assert.deepEqual(list.json().items.map((i: { operationId: string; amount: string | null; kind: string }) => [i.operationId, i.kind, i.amount]),
        [[ghost.operation.operationId, 'shift.close', '62600']]);
    }
    const url = `/api/pos/quarantine/${ghost.operation.operationId}/review`;
    assert.equal((await post(url, { note: 'Turno de prueba borrado en la limpieza del 9-12' })).statusCode, 200);
    assert.equal((await post(url, { note: 'otra vez' })).statusCode, 409);
    assert.deepEqual((await get('/api/pos/quarantine?branchId=centro')).json().items, []);
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM audit_events WHERE action IN ('pos.sync.quarantined','pos.quarantine.reviewed')")).rows[0].n, 2);
  } finally { await app.close(); await db.stop(); }
});
