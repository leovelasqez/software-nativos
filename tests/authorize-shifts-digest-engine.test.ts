import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// UAT-1612-01: con datos móviles, la Caja descargaba cada 15 s todos sus turnos cerrados (cientos de KB).
// Ahora manda el digest de los turnos que ya aplicó y el servidor solo los reenvía cuando cambian.
test('UAT-1612-01 — la Caja reutiliza sus turnos cuando authorize responde shiftsUnchanged', () => {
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
let clock = Date.now()-60000;
const signed = () => signAuthorization({actorName:'actor-a',
  principal:{version:1,actorId:'actor-a',kind:'human',role:'cashier',active:true,branchIds:['centro'],actions},
  grant:{version:1,grantId:'grant-'+clock,actorId:'actor-a',deviceId:'centro-caja',branchId:'centro',validatedAtMs:clock,expiresAtMs:clock+7*86400000,actions}},privateKey);
const product = {name:'Café',reference:'CAFE',category:'Bebidas',unit:'unit',presentation:'Taza',price:'5000',tax:null,description:'',id:'cafe',type:'finished',version:1,activeRecipeVersion:null,sellable:true};
const snapshot = {id:'snap-1',createdAtMs:clock,branchId:'centro',deviceId:'centro-caja',warehouseId:'centro-venta',serverSequence:0,serverOperationId:null,products:[product],recipes:[],stock:[]};
const loyalty = {rule:{id:'rule',earnEvery:'1000',pointValue:'10',maxPercent:'20',createdAtMs:1},members:[],asOfMs:clock};
const closed = id => ({shift:{id,actorId:'actor-a',actorName:'actor-a',openingCash:'100',expected:'100',openedAtMs:1,closedAtMs:2,counted:'100',difference:'0'},sales:[],refunds:[],cashMovements:[],paymentCorrections:[],tip:'0',shipping:'0'});
const server = {digest:'a'.repeat(64),shiftsDigest:'d'.repeat(64),shifts:{sharedShifts:[closed('turno-1')],closedShiftIds:['turno-1'],purchaseCashMovements:[]}};
const requests = [];
const full = body => ({signed:signed(),digest:server.digest,openShift:null,shiftsDigest:server.shiftsDigest,
  ...(body.knownDigest===server.digest?{unchanged:true}:{snapshot,customers:[],loyalty}),
  ...(body.knownShiftsDigest===server.shiftsDigest?{shiftsUnchanged:true}:server.shifts)});
const data = blankData();
data.terminal = {deviceId:'centro-caja',branchId:'centro',installationId:data.installationId,token:'synthetic',publicKey};
data.session = {login:'actor-a',expires:Date.now()+3600000};
const engine = new BrowserEngine({},data); engine.save = async()=>{};
engine.loginName = () => 'actor-a';
engine.remote = async (path, body) => { assert.equal(path,'/pos/authorize'); requests.push(body); return full(body); };
await engine.accept('actor-a','synthetic-verifier',{signed:signed(),snapshot,customers:[],loyalty,openShift:null});
// Primera consulta: no conoce los turnos, los descarga y recuerda su digest.
await engine.refresh();
assert.equal(requests[0].knownShiftsDigest, undefined);
assert.equal(engine.data.shiftsDigest.digest, server.shiftsDigest);
assert.deepEqual(engine.data.shiftsDigest.sharedShiftIds, ['turno-1']);
assert.ok(engine.data.sharedShifts['turno-1']);
// Sin cambios en el servidor: manda el digest, el servidor no reenvía nada y la Caja conserva lo suyo.
clock += 15000; await engine.refresh();
assert.equal(requests[1].knownShiftsDigest, server.shiftsDigest);
assert.ok(engine.data.sharedShifts['turno-1']);
assert.equal(engine.data.shifts.find(s=>s.id==='turno-1').closedAtMs, 2);
assert.equal(engine.data.orphanedShifts, undefined, 'no confunde turnos conocidos con turnos fantasma');
assert.equal(engine.data.high, clock, 'la concesión se renueva');
// Cuando cambian (otro cierre), los descarga de nuevo.
server.shiftsDigest = 'e'.repeat(64); server.shifts = {sharedShifts:[closed('turno-1'),closed('turno-2')],closedShiftIds:['turno-1','turno-2'],purchaseCashMovements:[]};
clock += 15000; await engine.refresh();
assert.equal(requests[2].knownShiftsDigest, 'd'.repeat(64));
assert.ok(engine.data.sharedShifts['turno-2']);
assert.deepEqual(engine.data.shiftsDigest.sharedShiftIds, ['turno-1','turno-2']);
// Si la Caja perdió un turno que el digest describe, no manda el digest y vuelve a descargar todo.
delete engine.data.sharedShifts['turno-2'];
clock += 15000; await engine.refresh();
assert.equal(requests[3].knownShiftsDigest, undefined);
assert.ok(engine.data.sharedShifts['turno-2']);
// Con operaciones pendientes accept() no aplica los turnos: no recuerda el digest.
engine.data.outbox.push({operation:{operationId:'pendiente'}});
clock += 15000; await engine.refresh();
assert.equal(engine.data.shiftsDigest, undefined);
engine.data.outbox = [];
// Un servidor que dice shiftsUnchanged sin que la Caja lo pidiera no se cree: no se pierde nada.
engine.remote = async () => ({signed:signed(),digest:server.digest,unchanged:true,openShift:null,shiftsDigest:'f'.repeat(64),shiftsUnchanged:true});
await assert.rejects(engine.refresh(), /Turnos incompletos/);
assert.ok(engine.data.sharedShifts['turno-1'] && engine.data.sharedShifts['turno-2']);
console.log('verified');
`;
  const result = spawnSync(process.execPath, ['--experimental-transform-types', '--input-type=module'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), input: script, encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'verified');
});
