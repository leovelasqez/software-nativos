import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// UAT-1212-01 (Centro, 10-12-2026): un turno guardado en el navegador que el servidor ya no tiene
// (borrado en la limpieza de datos de prueba) dejaba la caja sin poder abrir turno. Sin pendientes,
// la Caja lo retira de este equipo y permite abrir otro; con pendientes o sin datos completos no toca nada.
test('UAT-1212-01 — la Caja retira un turno local que el servidor ya no tiene y deja abrir otro', () => {
  const script = String.raw`
import { createRequire } from 'node:module';
import { generateKeyPairSync } from 'node:crypto';
import assert from 'node:assert/strict';
globalThis.require = createRequire(import.meta.url);
const { BrowserEngine, blankData } = await import('./web/offline/engine.ts');
const { signAuthorization } = await import('./src/pos-crypto.ts');
const pair = generateKeyPairSync('ed25519');
const publicKey = pair.publicKey.export({ type:'spki', format:'pem' }).toString();
const privateKey = pair.privateKey.export({ type:'pkcs8', format:'pem' }).toString();
const actions = ['data.read','order.write','sale.charge','shift.open','shift.close'];
const clock = Date.now()-60000;
const signed = () => signAuthorization({actorName:'actor-a',
  principal:{version:1,actorId:'actor-a',kind:'human',role:'cashier',active:true,branchIds:['centro'],actions},
  grant:{version:1,grantId:crypto.randomUUID(),actorId:'actor-a',deviceId:'centro-caja',branchId:'centro',validatedAtMs:clock,expiresAtMs:clock+7*86400000,actions}},privateKey);
const product = {name:'Café',reference:'CAFE',category:'Bebidas',unit:'unit',presentation:'Taza',price:'5000',tax:null,description:'',id:'cafe',type:'finished',version:1,activeRecipeVersion:null,sellable:true};
const snapshot = {id:'snap-1',createdAtMs:clock,branchId:'centro',deviceId:'centro-caja',warehouseId:'centro-venta',serverSequence:0,serverOperationId:null,products:[product],recipes:[],stock:[]};
const loyalty = {rule:{id:'rule',earnEvery:'1000',pointValue:'10',maxPercent:'20',createdAtMs:1},members:[],asOfMs:clock};
const response = extra => ({signed:signed(),snapshot,customers:[],loyalty,openShift:null,sharedShifts:[],closedShiftIds:[],...extra});
const ghost = {id:'turno-prueba-18-11',actorId:'actor-a',actorName:'Leo',openingCash:'62600',expected:'62600',openedAtMs:clock-20*86400000,closedAtMs:null,counted:null,difference:null};
const make = () => {
  const data = blankData();
  data.terminal = {deviceId:'centro-caja',branchId:'centro',installationId:data.installationId,token:'synthetic',publicKey};
  data.session = {login:'actor-a',expires:Date.now()+3600000};
  data.shifts = [structuredClone(ghost)];
  const engine = new BrowserEngine({},data); engine.save = async()=>{};
  return engine;
};

// 1. Sin pendientes y el servidor no lo tiene abierto ni cerrado: se retira y la caja queda libre.
let engine = make();
assert.equal(engine.shift()?.id, ghost.id, 'antes del arreglo la caja cree que el turno sigue abierto');
await engine.accept('actor-a','verifier',response({}));
assert.equal(engine.shift(), null);
assert.deepEqual(engine.data.orphanedShifts.map(o=>o.id), [ghost.id]);
assert.equal(engine.data.shifts[0].closedAtMs, null, 'no inventa un cierre');
assert.equal(engine.data.outbox.length, 0, 'no envía ninguna operación');
const state = await engine.state();
assert.equal(state.orphanedShift.id, ghost.id, 'la Caja avisa qué turno retiró');
// Se puede abrir un turno nuevo; la apertura queda en la cola para enviarse.
engine.remote = async path => { assert.equal(path,'/pos/authorize'); return response({}); };
const opened = await engine.shiftCommand(crypto.randomUUID(),'shift.open','50000');
assert.notEqual(opened.shift.id, ghost.id);
assert.equal(engine.shift().id, opened.shift.id);
assert.equal(engine.data.outbox.length, 1);
// Ya confirmada la apertura, el servidor lo informa abierto: el turno nuevo se conserva.
engine.data.outbox = [];
await engine.accept('actor-a','verifier',response({openShift:{id:opened.shift.id,actorId:'actor-a',actorName:'actor-a'}}));
assert.equal(engine.shift().id, opened.shift.id);
assert.equal(engine.data.orphanedShifts.length, 1);

// 2. Con operaciones pendientes no se toca: la apertura podría no haber llegado aún.
engine = make();
engine.data.outbox.push({operation:{operationId:'x'},payload:'{}',signedId:'g',state:'retry',error:null});
await engine.accept('actor-a','verifier',response({}));
assert.equal(engine.shift()?.id, ghost.id);

// 3. El servidor lo tiene abierto: se conserva.
engine = make();
await engine.accept('actor-a','verifier',response({openShift:{id:ghost.id,actorId:'actor-a',actorName:'Leo'}}));
assert.equal(engine.shift()?.id, ghost.id);
assert.equal(engine.data.orphanedShifts, undefined);

// 4. El servidor lo cerró desde otro navegador: sigue el camino de cierre central, no el de retiro.
engine = make();
await engine.accept('actor-a','verifier',response({closedShiftIds:[ghost.id]}));
assert.equal(engine.shift(), null);
assert.equal(engine.data.orphanedShifts, undefined);

// 5. Un servidor anterior que no informa turnos no provoca retiros.
engine = make();
const old = response({}); delete old.openShift; delete old.closedShiftIds;
await engine.accept('actor-a','verifier',old);
assert.equal(engine.shift()?.id, ghost.id);
console.log('verified');
`;
  const result = spawnSync(process.execPath, ['--experimental-transform-types', '--input-type=module'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), input: script, encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'verified');
});
