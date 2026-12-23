import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// UAT-2312-01 (Milán, 23-12-2026): con internet lento, la Caja quedaba en "Procesando…" mientras enviaba los
// pendientes. Aquí corre el motor completo del navegador (bloqueos y almacenamiento incluidos) contra una central
// mínima que valida secuencia, cadena e idempotencia, y cuyas respuestas se retienen a voluntad.
const setup = String.raw`
import { createRequire } from 'node:module';
import { generateKeyPairSync } from 'node:crypto';
import assert from 'node:assert/strict';
globalThis.require = createRequire(import.meta.url);
const rows = new Map();
const request = (run) => { const r = {}; queueMicrotask(() => { r.result = run(); r.onsuccess?.(); }); return r; };
globalThis.indexedDB = { open: () => request(() => ({ close() {}, createObjectStore() {}, transaction() {
  const t = { objectStore: () => ({ get: key => request(() => rows.get(key)), put: (value, key) => { rows.set(key, value); } }) };
  setTimeout(() => t.oncomplete?.(), 0); return t; } })) };
globalThis.localStorage = { setItem() {} };
const { BrowserEngine, blankData, browserCall, useEngine } = await import('./web/offline/engine.ts');
const { writeState } = await import('./web/offline/storage.ts');
const { upgradeOrder, emptyLine } = await import('./src/orders-domain.ts');
const { signAuthorization } = await import('./src/pos-crypto.ts');
const pair = generateKeyPairSync('ed25519');
const publicKey = pair.publicKey.export({ type:'spki', format:'pem' }).toString();
const privateKey = pair.privateKey.export({ type:'pkcs8', format:'pem' }).toString();
const actions = ['data.read','order.write','sale.cancel','sale.charge','shift.open','shift.close'];
const tick = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms));
const until = async (done, what) => { for (let i = 0; i < 400; i++) { if (await done()) return; await tick(); } throw new Error('No ocurrió: ' + what); };

// Central sintética.
const central = { accepted: [], receipts: new Map(), catalog: 1, price: '5000', openShift: null, closed: [], calls: [], authorized: 0 };
const snapshot = () => ({ id: String(central.catalog).padStart(64,'0'), createdAtMs: Date.now()-60000, branchId:'milan', deviceId:'milan-caja', warehouseId:'milan-venta',
  serverSequence: central.accepted.length, serverOperationId: central.accepted.at(-1)?.operationId ?? null,
  products: [{name:'Café',reference:'CAFE',category:'Bebidas',unit:'unit',presentation:'Taza',price:central.price,tax:null,description:'',id:'cafe',type:'finished',version:1,activeRecipeVersion:null,sellable:true}],
  recipes: [], stock: [{itemId:'cafe',quantity:String(100-central.accepted.filter(o=>o.kind==='sale.split').length)}], commissions: [],
  sellers: [{id:'erika',name:'Erika',active:true,branchIds:['milan'],version:1}] });
const signed = (actorId='actor-a') => signAuthorization({ actorName: actorId, principal:{version:1,actorId,kind:'human',role:'cashier',active:true,branchIds:['milan'],actions},
  grant:{version:1,grantId:crypto.randomUUID(),actorId,deviceId:'milan-caja',branchId:'milan',validatedAtMs:Date.now(),expiresAtMs:Date.now()+7*86400000,actions} }, privateKey);
const authorization = () => ({ signed: signed(), snapshot: snapshot(), customers: [], loyalty: {rule:{id:'rule',earnEvery:'1000',pointValue:'10',maxPercent:'20',createdAtMs:1},members:[],asOfMs:Date.now()},
  openShift: central.openShift, sharedShifts: [], closedShiftIds: [...central.closed] });
function answer(path, body) {
  if (path === '/api/pos/authorize') { central.authorized++; return [200, authorization()]; }
  if (path === '/api/logout' || path === '/api/me') return [200, { user: { id:'actor-a', login:'actor-a' }, branches: [] }];
  assert.equal(path, '/api/pos/sync');
  const o = body.operation, known = central.receipts.get(o.operationId);
  if (known) return known === JSON.stringify(body) ? [200, { kind:'accepted', receipt:o }] : [409, { code:'operation_conflict', message:'La operación ya existe con otro contenido.' }];
  const last = central.accepted.at(-1);
  if (o.sequence !== central.accepted.length+1 || o.previousOperationId !== (last?.operationId ?? null)) return [409, { code:'sequence_conflict', message:'Secuencia fuera de orden.' }];
  const event = JSON.parse(body.payload);
  central.receipts.set(o.operationId, JSON.stringify(body)); central.accepted.push({ operationId:o.operationId, kind:event.kind });
  if (event.kind === 'shift.open') central.openShift = { id:event.shiftId, actorId:'actor-a', actorName:'actor-a' };
  if (event.kind === 'shift.close') { central.openShift = null; central.closed.push(event.shiftId); }
  if (event.kind === 'sale.split') central.catalog++;
  return [200, { kind:'accepted', receipt:o }];
}
// Cada petición la atiende la central al llegar; la respuesta espera en la red hasta soltarla.
const wire = []; let hold = false;
globalThis.fetch = async (url, init) => {
  const path = String(url), body = init?.body ? JSON.parse(init.body) : undefined; central.calls.push(path);
  const [status, value] = network.offline ? [0] : answer(path, body);
  if (hold) await new Promise(release => wire.push({ path, release }));
  if (network.offline || status === 0) throw new TypeError('Failed to fetch');
  return new Response(JSON.stringify(value), { status, headers: { 'Content-Type':'application/json' } });
};
const network = { offline: false };
const release = () => wire.shift().release();
const waitWire = path => until(() => wire[0]?.path === path, 'petición a ' + path);

const data = blankData();
data.terminal = {deviceId:'milan-caja',branchId:'milan',installationId:data.installationId,token:'synthetic',publicKey};
data.session = {login:'actor-a',expires:Date.now()+3600000};
const first = new BrowserEngine({}, data); first.save = async () => {}; await first.accept('actor-a','verifier',authorization());
await writeState(await new Promise(r => { const q = indexedDB.open(); q.onsuccess = () => r(q.result); }), first.data);
const stored = () => useEngine(async e => structuredClone(e.data));
const state = () => browserCall('/v2/state');
const command = event => browserCall('/v2/command', { operationId: crypto.randomUUID(), event });
const add = async () => { const s = await state(); await command({ kind:'order.save', order:{ ...s.order, lines:[...s.order.lines, emptyLine({ id:crypto.randomUUID(), productId:'cafe', snapshotId:s.snapshot.id, quantity:'1', optionIds:[] })] } }); };
const charge = async () => { const s = await state(); const total = s.preview.total;
  return (await command({ kind:'sale.split', orderId:s.order.id, revision:s.order.revision, selection:s.order.lines.map(l=>({lineId:l.id,quantity:l.quantity})), customerId:null, tip:{kind:'amount',value:'0'}, shipping:'0', payments:[{method:'cash',received:total}], sellerId:'erika', sellerSnapshotId:s.snapshot.id })).sale; };
const openShift = async () => { network.offline = true; await browserCall('/shift/open', { operationId: crypto.randomUUID(), openingCash:'0' }); };
const kinds = () => central.accepted.map(o => o.kind);
`;
const run = (body: string) => {
  const result = spawnSync(process.execPath, ['--experimental-transform-types', '--input-type=module'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), input: setup + body + "\nconsole.log('verified');", encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'verified');
};

test('UAT-2312-01 — se puede vender mientras los pendientes viajan, y cada operación llega una vez y en orden', () => run(String.raw`
await openShift(); await add(); await charge(); network.offline = false; hold = true;
assert.equal((await stored()).outbox.length, 3);
const sync = browserCall('/sync'); await waitWire('/api/pos/sync');
// La primera petición sigue sin respuesta: agregar y cobrar no la esperan.
await add(); const sale = await charge();
assert.equal(sale.total, '5000'); assert.equal(wire.length, 1, 'ninguna acción de venta usó la red');
assert.equal((await stored()).outbox.length, 5);
hold = false; release(); const done = await sync;
assert.deepEqual(kinds(), ['shift.open','order.save','sale.split','order.save','sale.split']);
assert.deepEqual([done.pending.length, done.message, done.shift.expected, done.stock[0].quantity], [0, '', '10000', '98']);
`));

test('UAT-2312-01 — una venta hecha mientras viaja la actualización no se pierde ni la pisa la respuesta anterior', () => run(String.raw`
await openShift(); network.offline = false; await browserCall('/sync');
hold = true; central.catalog++; const sync = browserCall('/sync'); await waitWire('/api/pos/authorize');
await add(); await charge(); hold = false; release(); let current = await sync;
assert.equal(current.pending.length, 2); assert.equal(current.shift.expected, '5000');
assert.equal(current.stock[0].quantity, '99', 'la venta local sigue descontada');
assert.equal(current.orphanedShift, null);
current = await browserCall('/sync');
assert.deepEqual([current.pending.length, current.stock[0].quantity, current.shift.expected], [0, '99', '5000']);

// Un turno abierto y enviado por otro camino mientras viaja una respuesta vieja no se da por borrado.
await browserCall('/shift/close', { operationId: crypto.randomUUID(), counted:'5000' }); await browserCall('/sync');
hold = true; const old = browserCall('/sync'); await waitWire('/api/pos/authorize'); hold = false;
await openShift(); network.offline = false; await useEngine(e => e.sync(false));
release(); current = await old;
assert.equal(current.pending.length, 0); assert.equal(current.orphanedShift, null); assert.ok(current.shift);

// Si otra acción ya trajo un catálogo más reciente, la respuesta anterior no lo devuelve al viejo.
hold = true; const late = browserCall('/sync'); await waitWire('/api/pos/authorize'); hold = false;
central.catalog++; central.price = '6000'; await useEngine(e => e.refresh()); release(); current = await late;
assert.deepEqual([current.snapshot.id, current.snapshot.products[0].price], [snapshot().id, '6000']);
`));

test('UAT-2312-01 — el mismo envío por dos caminos cuenta una vez', () => run(String.raw`
await openShift(); await add(); await charge(); network.offline = false; hold = true;
const sync = browserCall('/sync'); await waitWire('/api/pos/sync'); hold = false;
await useEngine(e => e.sync()); assert.equal((await stored()).outbox.length, 0);
release(); const done = await sync;
assert.deepEqual(kinds(), ['shift.open','order.save','sale.split']);
assert.deepEqual([done.pending.length, done.reconciliationRequired, done.shift.expected], [0, false, '5000']);
`));

test('UAT-2312-01 — salir mientras se envía conserva lo pendiente y lo confirmado', () => run(String.raw`
await openShift(); await add(); await charge(); network.offline = false; hold = true;
const sync = browserCall('/sync'); const outcome = sync.then(() => 'terminó', error => error.message);
await waitWire('/api/pos/sync'); hold = false; await browserCall('/logout'); release();
assert.equal(await outcome, 'Inicia sesión en esta caja.');
const kept = await stored(); assert.equal(kept.session, null); assert.equal(kept.outbox.length, 2); assert.deepEqual(kinds(), ['shift.open']);
await useEngine(async e => { e.data.session = { login:'actor-a', expires: Date.now()+3600000 }; await e.save(); });
assert.equal((await browserCall('/sync')).pending.length, 0); assert.deepEqual(kinds(), ['shift.open','order.save','sale.split']);
`));

test('UAT-2312-01 — un corte a mitad del envío deja vender y reanuda donde quedó', () => run(String.raw`
await openShift(); await add(); await charge(); network.offline = false; hold = true;
const sync = browserCall('/sync'); await waitWire('/api/pos/sync');
// La central guardó la operación, pero su respuesta se perdió.
network.offline = true; hold = false; release(); let current = await sync;
assert.equal(current.online, false); assert.match(current.message, /^Sin conexión/); assert.equal(current.pending[0].state, 'retry');
assert.equal(current.canCharge, true); await add(); await charge();
network.offline = false; current = await browserCall('/sync');
assert.deepEqual([current.pending.length, current.message], [0, '']);
assert.deepEqual(kinds(), ['shift.open','order.save','sale.split','order.save','sale.split']);
`));

test('UAT-2312-01 — las sincronizaciones pedidas mientras una espera comparten el siguiente turno', () => run(String.raw`
hold = true; const running = browserCall('/sync'); await waitWire('/api/pos/authorize');
const waiting = Array.from({ length: 5 }, () => browserCall('/sync')); hold = false; release();
await running; await Promise.all(waiting); assert.equal(central.authorized, 2, 'la que corría y una más');
`));
