import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Leo 13-12-2026: una compra pagada con el efectivo de la caja se registra solo en Compras. La Caja
// incorpora esa salida (y su devolución si se anula) a su efectivo esperado al sincronizar, una sola vez.
test('Compra pagada con la caja — la Caja descuenta la salida del efectivo esperado una sola vez', () => {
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

const open = {...structuredClone(ghost),id:'turno-hoy',openingCash:'100000',expected:'100000',openedAtMs:clock};
const out = {id:'mov-compra',shiftId:'turno-hoy',class:'expense',method:'cash',amount:'24000',cashDelta:'-24000',reason:'Compra a Proveedor',reversesMovementId:null,occurredAtMs:clock+1,actorName:'Gerente',purchaseId:'compra-1'};
const back = {...out,id:'mov-anulada',class:'correction',cashDelta:'24000',reversesMovementId:'mov-compra',occurredAtMs:clock+2,reason:'Compra anulada: error'};
let engine = make(); engine.data.shifts = [structuredClone(open)];
const current = {openShift:{id:'turno-hoy',actorId:'actor-a',actorName:'Leo'}};
await engine.accept('actor-a','verifier',response({...current,purchaseCashMovements:[out]}));
assert.equal(engine.shift().expected, '76000');
// Repetir la sincronización no la descuenta otra vez.
await engine.accept('actor-a','verifier',response({...current,purchaseCashMovements:[out]}));
assert.equal(engine.shift().expected, '76000');
let state = await engine.state();
assert.deepEqual(state.cashMovements.map(m=>m.id), ['mov-compra']);
assert.equal(engine.ledgerFor(engine.shift()).cashMovements.length, 1);
const { canCorrectCashMovement } = await import('./src/pos-domain.ts');
assert.equal(canCorrectCashMovement(state.cashMovements[0], state.cashMovements), false, 'se corrige anulando la compra');
// Anular la compra devuelve el dinero al turno.
await engine.accept('actor-a','verifier',response({...current,purchaseCashMovements:[out,back]}));
assert.equal(engine.shift().expected, '100000');
// También con operaciones pendientes en la fila: la salida no depende de la secuencia de la Caja.
engine = make(); engine.data.shifts = [structuredClone(open)];
engine.data.outbox.push({operation:{operationId:'x'},payload:'{}',signedId:'g',state:'retry',error:null});
await engine.accept('actor-a','verifier',response({...current,purchaseCashMovements:[out]}));
assert.equal(engine.shift().expected, '76000');
// Un turno ya cerrado en este equipo no cambia.
engine = make(); engine.data.shifts = [{...structuredClone(open),closedAtMs:clock+5,counted:'100000',difference:'0'}];
await engine.accept('actor-a','verifier',response({purchaseCashMovements:[out]}));
assert.equal(engine.data.shifts[0].expected, '100000');
console.log('verified');
`;
  const result = spawnSync(process.execPath, ['--experimental-transform-types', '--input-type=module'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), input: script, encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'verified');
});
