import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { startLocalPostgres } from '../../scripts/local-postgres.ts';
import { migrate, refundsBetween } from '../../src/server/db.ts';
import { createApp } from '../../src/server/app.ts';
import type { SharedShift } from '../../src/shift-continuation.ts';

// La Caja pregunta cada 15 s si algo cambió. Antes cada pregunta leía el catálogo y todos los turnos cerrados, y
// esperaba el mismo bloqueo que los cobros: el costo crecía con cada cierre.
test('la consulta periódica de Caja no espera a los cobros, detecta todo cambio y solo recibe los cierres que le faltan', { timeout: 120_000 }, async () => {
  const db = await startLocalPostgres(resolve('.local/authorize-efficiency-' + randomUUID()), { password: randomBytes(32).toString('hex') });
  const app = await createApp({ pool: db.pool, origin: 'http://127.0.0.1:4363', notificationScheduler: false });
  const base = { host: '127.0.0.1:4363', 'x-nativos-request': '1' }; const q = (text: string, values?: unknown[]) => db.pool.query(text, values);
  try {
    await migrate(db.pool);
    const post = (url: string, payload: object, headers: object = {}) => app.inject({ method: 'POST', url, payload, headers: { ...base, ...headers } });
    const setup = await post('/api/setup', { name: 'Dueño pruebas', login: 'poll-owner', password: randomBytes(24).toString('base64url') });
    const cookie = `nativos_session=${setup.cookies[0]!.value}`, actorId = setup.json().actorId as string, installationId = randomUUID();
    const token = (await post('/api/pos/enroll', { deviceId: 'centro-caja', installationId }, { cookie })).json().token as string;
    type Answer = { signed: object; digest: string; shiftsDigest: string; unchanged?: true; shiftsUnchanged?: true; snapshot?: { id: string }; sharedShifts?: SharedShift[]; closedShiftIds?: string[] };
    let known: { previous: object | null; knownDigest?: string; knownShiftsDigest?: string } = { previous: null };
    const poll = async (headers: object = {}): Promise<Answer> => {
      const response = await post('/api/pos/authorize', { deviceId: 'centro-caja', sellerSupport: true, ...known }, { 'x-pos-token': token, ...headers });
      assert.equal(response.statusCode, 200, response.body); const answer = response.json() as Answer;
      known = { previous: answer.signed, knownDigest: answer.digest, knownShiftsDigest: answer.shiftsDigest }; return answer;
    };
    const quiet = async (label: string) => { const answer = await poll(); assert.ok(answer.unchanged && answer.shiftsUnchanged, label); };
    await poll({ cookie }); await quiet('nada cambió');

    // Un cobro en curso tiene el bloqueo general: la consulta sin cambios responde igual.
    const busy = await db.pool.connect();
    try {
      await busy.query('BEGIN'); await busy.query('SELECT pg_advisory_xact_lock(7301)');
      const answer = await Promise.race([poll(), new Promise<null>(done => setTimeout(done, 5_000, null).unref())]);
      assert.ok(answer?.unchanged, 'respondió sin esperar el bloqueo');
    } finally { await busy.query('ROLLBACK'); busy.release(); }

    // Cualquier cambio que la Caja deba conocer rompe el "sin cambios" una vez, y luego vuelve.
    const warehouse = (await q("SELECT id FROM warehouses WHERE branch_id='centro' AND is_default")).rows[0].id as string;
    const product = (version: number, price: string) => JSON.stringify({ id: 'cafe', version, name: 'Café', reference: 'CAFE', category: '', unit: 'unit', presentation: 'Taza', type: 'finished', price, tax: null, description: '' });
    const changes: Record<string, () => Promise<unknown>> = {
      'artículo nuevo': () => q("INSERT INTO inventory_items(id,reference,name,kind,base_unit) VALUES('cafe','CAFE','Café','finished','unit')"),
      'producto nuevo': async () => { await q("INSERT INTO catalog_products(id,reference,kind,current_version) VALUES('cafe','CAFE','finished',1)"); await q("INSERT INTO product_versions(product_id,version,data) VALUES('cafe',1,$1)", [product(1, '5000')]); },
      'cambio de precio': async () => { await q("INSERT INTO product_versions(product_id,version,data) VALUES('cafe',2,$1)", [product(2, '6000')]); await q("UPDATE catalog_products SET current_version=2 WHERE id='cafe'"); },
      'existencias': () => q("INSERT INTO inventory_movements(id,item_id,warehouse_id,kind,quantity,reason) VALUES($1,'cafe',$2,'initial',7,'Inicial')", [randomUUID(), warehouse]),
      'cliente': () => q(`INSERT INTO customers VALUES('cliente','cc-1','{"id":"cliente","name":"Cliente","document":"1","phone":"","email":"","address":""}')`),
      'inscripción': () => q("INSERT INTO loyalty_members VALUES('cliente',1,0)"), 'puntos': () => q("UPDATE loyalty_members SET balance=5 WHERE customer_id='cliente'"),
      'producto archivado': () => q("UPDATE catalog_products SET archived_at=now() WHERE id='cafe'"),
    };
    for (const [name, change] of Object.entries(changes)) {
      await change(); const answer = await poll();
      assert.equal(answer.unchanged, undefined, name); assert.ok(answer.snapshot, name); await quiet('después de: ' + name);
    }
    // Un catálogo que ya no está guardado no se da por conocido: el servidor lo vuelve a escribir para aceptar sus ventas.
    await q('ALTER TABLE pos_snapshots DISABLE TRIGGER USER'); await q('DELETE FROM pos_snapshots'); await q('ALTER TABLE pos_snapshots ENABLE TRIGGER USER');
    await poll(); assert.equal((await q('SELECT count(*)::int AS n FROM pos_snapshots')).rows[0].n, 1);

    // Turnos: cada cierre se envía una sola vez; una Caja que perdió el hilo recibe los recientes y todos los ids.
    const shift = (n: number, closed = true) => q(`INSERT INTO pos_shifts(id,device_id,branch_id,actor_id,opening_cash,opened_at,installation_id,closed_at,counted,expected,difference)
      VALUES($1,'centro-caja','centro',$2,100,$3,$4,$5,$6,$6,$7)`, [`turno-${String(n).padStart(2, '0')}`, actorId, new Date(1.7e12 + n * 1e7), installationId, closed ? new Date(1.7e12 + n * 1e7 + 1e6) : null, closed ? 100 : null, closed ? 0 : null]);
    const ids = (answer: Answer) => answer.sharedShifts?.map(s => s.shift.id);
    for (let n = 0; n < 40; n++) await shift(n);
    const reopened = await poll(); assert.equal(reopened.closedShiftIds?.length, 40);
    assert.deepEqual(ids(reopened), Array.from({ length: 40 }, (_, n) => `turno-${String(n).padStart(2, '0')}`), 'ya no conocía ninguno: el digest anterior lo dice');
    await quiet('después de 40 cierres');
    await shift(40); await shift(41);
    const next = await poll(); assert.deepEqual(ids(next), ['turno-40', 'turno-41']); assert.equal(next.closedShiftIds?.length, 42); assert.ok(next.unchanged, 'el catálogo no cambió');
    known.knownShiftsDigest = 'f'.repeat(64);
    const lost = await poll(); assert.equal(lost.sharedShifts?.length, 30); assert.equal(ids(lost)?.at(-1), 'turno-41'); assert.equal(lost.closedShiftIds?.length, 42);
    assert.deepEqual(lost.sharedShifts?.at(-1), next.sharedShifts?.at(-1)); await quiet('retoma el hilo');

    // El turno abierto que otra instalación continuó viaja completo cada vez que cambia.
    await shift(42, false); await q("UPDATE pos_shifts SET resumed_installations=ARRAY[$1] WHERE id='turno-42'", [randomUUID()]);
    assert.deepEqual(ids(await poll()), ['turno-42']); await quiet('turno abierto sin cambios');
    await q(`INSERT INTO pos_cash_movements(id,shift_id,device_id,branch_id,actor_id,class,payment_method,amount,cash_delta,reason,data,occurred_at) VALUES('mov-1','turno-42','centro-caja','centro',$1,'income','cash',50,50,'Ingreso sintético','{}',now())`, [actorId]);
    const moved = await poll(); assert.equal(moved.sharedShifts?.[0]?.shift.expected, '150'); assert.equal(moved.sharedShifts?.[0]?.cashMovements.length, 1); await quiet('movimiento aplicado');

    // El filtro indexado de devoluciones elige exactamente las mismas filas que la comparación anterior.
    const start = '2026-12-10T05:00:00.000Z', end = '2026-12-11T05:00:00.000Z', ms = Date.parse(start), last = Date.parse(end);
    const dates = [ms - 1, ms, ms + 1, last - 1, last, last + 1, String(ms), `${ms}.5`, String(last - 0.5), null];
    const selected = async (condition: string) => (await q(`SELECT i FROM unnest($3::jsonb[]) WITH ORDINALITY AS r(data,i) WHERE ${condition} AND $1::text<>$2::text ORDER BY i`, [start, end, dates.map(occurredAtMs => JSON.stringify({ occurredAtMs }))])).rows.map(row => Number(row.i));
    const before = await selected(`to_timestamp((r.data->>'occurredAtMs')::numeric/1000)>=$1::timestamptz AND to_timestamp((r.data->>'occurredAtMs')::numeric/1000)<$2::timestamptz`);
    assert.deepEqual(before, [2, 3, 4, 7, 8, 9]); assert.deepEqual(await selected(refundsBetween('r.data', '$1::timestamptz', '$2::timestamptz')), before);
  } finally { await app.close(); await db.stop(); }
});
