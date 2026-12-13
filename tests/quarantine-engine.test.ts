import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// UAT-1212-02: un rechazo de negocio ya no deja la Caja sin salida. El cajero lo aparta con un botón,
// la Caja reenvía la misma operación pidiendo apartarla, las siguientes con el mismo problema también se
// apartan, la fila se vacía y la caja vuelve a cobrar con un aviso de lo que quedó para el dueño.
test('UAT-1212-02 — la Caja aparta un rechazo de negocio y vuelve a cobrar', () => {
  const script = String.raw`
import { createRequire } from 'node:module';
import { generateKeyPairSync } from 'node:crypto';
import assert from 'node:assert/strict';
globalThis.require = createRequire(import.meta.url);
const { BrowserEngine, blankData, RemoteError } = await import('./web/offline/engine.ts');
const { signAuthorization } = await import('./src/pos-crypto.ts');
const pair = generateKeyPairSync('ed25519');
const publicKey = pair.publicKey.export({ type:'spki', format:'pem' }).toString();
const privateKey = pair.privateKey.export({ type:'pkcs8', format:'pem' }).toString();
const actions = ['data.read','order.write','sale.charge','shift.open','shift.close'];
const clock = Date.now()-60000;
const signed = signAuthorization({actorName:'actor-a',
  principal:{version:1,actorId:'actor-a',kind:'human',role:'cashier',active:true,branchIds:['centro'],actions},
  grant:{version:1,grantId:'grant-1',actorId:'actor-a',deviceId:'centro-caja',branchId:'centro',validatedAtMs:clock,expiresAtMs:clock+7*86400000,actions}},privateKey);
const snapshot = {id:'snap-1',createdAtMs:clock,branchId:'centro',deviceId:'centro-caja',warehouseId:'centro-venta',serverSequence:0,serverOperationId:null,products:[],recipes:[],stock:[]};
const loyalty = {rule:{id:'rule',earnEvery:'1000',pointValue:'10',maxPercent:'20',createdAtMs:1},members:[],asOfMs:clock};
const data = blankData();
data.terminal = {deviceId:'centro-caja',branchId:'centro',installationId:data.installationId,token:'synthetic',publicKey};
data.session = {login:'actor-a',expires:Date.now()+3600000};
const engine = new BrowserEngine({},data); engine.save = async()=>{};
await engine.accept('actor-a','verifier',{signed,snapshot,customers:[],loyalty,openShift:null,sharedShifts:[],closedShiftIds:[]});
const ghost = {id:'turno-borrado',actorId:'actor-a',actorName:'actor-a',openingCash:'0',expected:'0',openedAtMs:clock,closedAtMs:null,counted:null,difference:null};
data.shifts.push(ghost);
// Dos operaciones locales en un turno que el servidor ya no tiene.
await engine.shiftCommand(crypto.randomUUID(),'shift.close','62600').catch(()=>{});
const second = await engine.entry(crypto.randomUUID(),{kind:'shift.close',shiftId:ghost.id,counted:'1',occurredAtMs:engine.now()},await engine.auth(),1);
engine.record(second,'f',{});
assert.equal(engine.data.outbox.length, 2);
const sent = [];
engine.remote = async (path, body) => {
  if (path === '/me') return {};
  if (path === '/pos/authorize') return {signed,snapshot,customers:[],loyalty,openShift:null,sharedShifts:[],closedShiftIds:[]};
  assert.equal(path,'/pos/sync'); sent.push(body);
  if (!body.quarantine) throw new RemoteError(409,'shift_conflict','El turno no pertenece al usuario o ya está cerrado.');
  return {kind:'accepted',receipt:body.operation,reviewRequired:true,quarantined:{code:'shift_conflict',message:'El turno no pertenece al usuario o ya está cerrado.'}};
};
// Sin pedido: el rechazo de siempre, la caja no cobra y ofrece apartarlo.
await engine.sync(false);
assert.equal(engine.data.outbox[0].state, 'reconciliation_required');
let state = await engine.state();
assert.equal(state.canCharge, false); assert.equal(state.canRetryBusinessRejection, true);
assert.equal(sent.length, 1); assert.equal(sent[0].quarantine, undefined);
// El cajero aparta: ambas operaciones viajan con el pedido y la fila queda vacía.
state = await engine.retryBusinessRejection();
assert.equal(engine.data.outbox.length, 0);
assert.deepEqual(sent.slice(1).map(b => [b.quarantine, b.operation.operationId]), engine.data.quarantined.map(q => [true, q.operationId]));
assert.equal(engine.data.quarantined.length, 2);
assert.equal(engine.data.quarantineUntilEmpty, undefined, 'el pedido no queda activo después de vaciar la fila');
assert.equal(state.quarantined.length, 2); assert.equal(state.canRetryBusinessRejection, false);
assert.equal(state.restriction === 'Concilia las operaciones pendientes antes de continuar.', false);
// Una operación nueva viaja sin el pedido.
engine.record(await engine.entry(crypto.randomUUID(),{kind:'shift.open',shiftId:crypto.randomUUID(),openingCash:'0',occurredAtMs:engine.now()},await engine.auth(),1),'g',{});
await engine.sync(false);
assert.equal(sent.at(-1).quarantine, undefined);
console.log('verified');
`;
  const result = spawnSync(process.execPath, ['--experimental-transform-types', '--input-type=module'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), input: script, encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'verified');
});
