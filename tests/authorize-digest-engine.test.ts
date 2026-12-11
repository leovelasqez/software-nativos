import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// UAT-1112-01: la Caja solo vuelve a descargar catálogo, clientes y puntos cuando cambiaron en el servidor.
test('UAT-1112-01 — la Caja reutiliza su catálogo cuando authorize responde unchanged', () => {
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
const snapshot = id => ({id,createdAtMs:clock,branchId:'centro',deviceId:'centro-caja',warehouseId:'centro-venta',serverSequence:0,serverOperationId:null,products:[product],recipes:[],stock:[]});
const server = {digest:'a'.repeat(64),snapshot:snapshot('snap-1'),customers:[{id:'c1',name:'Cliente sintético'}],members:[{customerId:'c1',enrolledAtMs:1,balance:'7'}]};
const requests = [];
const full = () => ({signed:signed(),digest:server.digest,snapshot:server.snapshot,customers:server.customers,loyalty:{rule:{id:'rule',earnEvery:'1000',pointValue:'10',maxPercent:'20',createdAtMs:1},members:server.members,asOfMs:clock},openShift:null,sharedShifts:[],closedShiftIds:[]});
const data = blankData();
data.terminal = {deviceId:'centro-caja',branchId:'centro',installationId:data.installationId,token:'synthetic',publicKey};
data.session = {login:'actor-a',expires:Date.now()+3600000};
const engine = new BrowserEngine({},data); engine.save = async()=>{};
engine.loginName = () => 'actor-a';
engine.remote = async (path, body) => {
  assert.equal(path,'/pos/authorize'); requests.push(body);
  return body.knownDigest===server.digest ? {signed:signed(),digest:server.digest,unchanged:true,openShift:null,sharedShifts:[],closedShiftIds:[]} : full();
};
await engine.accept('actor-a','synthetic-verifier',full());
// The first refresh has no stored digest: it downloads everything and remembers the digest.
await engine.refresh();
assert.equal(requests[0].knownDigest, undefined);
assert.deepEqual(engine.data.authDigest, {digest:server.digest,snapshotId:'snap-1'});
// While nothing changes on the server, the Caja sends its digest and keeps its own copies.
clock += 15000; await engine.refresh();
assert.equal(requests[1].knownDigest, server.digest);
assert.equal(engine.data.snapshotId, 'snap-1');
assert.equal(engine.data.customers[0].id, 'c1');
assert.equal(engine.data.loyalty.members[0].balance, '7');
assert.equal(engine.data.loyalty.asOfMs, clock, 'la hora de consulta de puntos se actualiza');
assert.equal(engine.data.high, clock, 'la concesión se renueva');
// When the server changes, the next refresh downloads the new catalog.
server.digest = 'b'.repeat(64); server.snapshot = snapshot('snap-2'); server.members = [{customerId:'c1',enrolledAtMs:1,balance:'9'}];
clock += 15000; await engine.refresh();
assert.equal(requests[2].knownDigest, 'a'.repeat(64));
assert.equal(engine.data.snapshotId, 'snap-2');
assert.equal(engine.data.loyalty.members[0].balance, '9');
assert.deepEqual(engine.data.authDigest, {digest:'b'.repeat(64),snapshotId:'snap-2'});
// A server that says unchanged without the Caja having asked is not trusted: the catalog is kept, nothing is lost.
engine.remote = async () => ({signed:signed(),digest:'c'.repeat(64),unchanged:true,openShift:null,sharedShifts:[],closedShiftIds:[]});
delete engine.data.authDigest;
await assert.rejects(engine.refresh(), /Catálogo incompleto/);
assert.equal(engine.data.snapshotId, 'snap-2');
console.log('verified');
`;
  const result = spawnSync(process.execPath, ['--experimental-transform-types', '--input-type=module'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), input: script, encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'verified');
});
