import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// UAT-2212-01 (Milán, 22-12-2026): "Falta la bodega del pedido." al cobrar. La venta se creó con "+" mientras
// la Caja sincronizaba: quedó con un catálogo que ese mismo sync acababa de retirar del navegador.
test('UAT-2212-01 — una venta creada durante la sincronización se puede cobrar, y las ya dañadas se destraban', () => {
  const script = String.raw`
import { createRequire } from 'node:module';
import { generateKeyPairSync } from 'node:crypto';
import assert from 'node:assert/strict';
globalThis.require = createRequire(import.meta.url);
const { BrowserEngine, blankData } = await import('./web/offline/engine.ts');
const { upgradeOrder, emptyLine, checkout } = await import('./src/orders-domain.ts');
const { signAuthorization } = await import('./src/pos-crypto.ts');
const pair = generateKeyPairSync('ed25519');
const publicKey = pair.publicKey.export({ type:'spki', format:'pem' }).toString();
const privateKey = pair.privateKey.export({ type:'pkcs8', format:'pem' }).toString();
const actions = ['data.read','order.write','sale.cancel','sale.charge','shift.open','shift.close'];
const S1 = 'a'.repeat(64), S2 = 'b'.repeat(64), NEW = crypto.randomUUID(), OLD = crypto.randomUUID();
const clock = Date.now()-60000;
const signed = () => signAuthorization({actorName:'actor-a',
  principal:{version:1,actorId:'actor-a',kind:'human',role:'cashier',active:true,branchIds:['milan'],actions},
  grant:{version:1,grantId:crypto.randomUUID(),actorId:'actor-a',deviceId:'milan-caja',branchId:'milan',validatedAtMs:clock,expiresAtMs:clock+7*86400000,actions}},privateKey);
const product = {name:'Café',reference:'CAFE',category:'Bebidas',unit:'unit',presentation:'Taza',price:'5000',tax:null,description:'',id:'cafe',type:'finished',version:1,activeRecipeVersion:null,sellable:true};
const snapshot = id => ({id,createdAtMs:clock,branchId:'milan',deviceId:'milan-caja',warehouseId:'milan-venta',serverSequence:0,serverOperationId:null,products:[product],recipes:[],stock:[],commissions:[],
  sellers:[{id:'erika',name:'Erika',active:true,branchIds:['milan'],version:1}]});
const loyalty = {rule:{id:'rule',earnEvery:'1000',pointValue:'10',maxPercent:'20',createdAtMs:1},members:[],asOfMs:clock};
const accept = (engine,id) => engine.accept('actor-a','verifier',{signed:signed(),snapshot:snapshot(id),customers:[],loyalty,sharedShifts:[]});
const make = async () => {
  const data = blankData();
  data.terminal = {deviceId:'milan-caja',branchId:'milan',installationId:data.installationId,token:'synthetic',publicKey};
  data.session = {login:'actor-a',expires:Date.now()+3600000};
  data.shifts = [{id:crypto.randomUUID(),actorId:'actor-a',actorName:'actor-a',openingCash:'0',expected:'0',openedAtMs:clock,closedAtMs:null,counted:null,difference:null}];
  const engine = new BrowserEngine({},data); engine.save = async()=>{};
  await accept(engine,S1);
  return engine;
};
const save = (engine,order) => engine.command(crypto.randomUUID(),{kind:'order.save',order});
const line = () => emptyLine({id:crypto.randomUUID(),productId:'cafe',snapshotId:S2,quantity:'1',optionIds:[]});
const preview = (state) => checkout(state.order,state.order.lines.map(l=>({lineId:l.id,quantity:l.quantity})),state.orderSnapshots,{kind:'amount',value:'0'},'0').sale;

// 1. La pantalla todavía muestra snap-1, pero el sync ya dejó solo snap-2.
let engine = await make();
await accept(engine,S2);
await save(engine,upgradeOrder({id:NEW,revision:0,snapshotId:S1,lines:[]}));
assert.equal(engine.data.orders[NEW].order.snapshotId,S2);
assert.equal(JSON.parse(engine.data.outbox[0].payload).order.snapshotId,S2,'el servidor recibe el mismo catálogo');
await save(engine,{...engine.data.orders[NEW].order,lines:[line()]});
assert.equal(preview(await engine.state()).warehouseId,'milan-venta');

// 2. Una venta guardada antes del arreglo: conserva su id original y se puede cobrar o cancelar.
for (const action of ['cobrar','cancelar']) {
  engine = await make();
  await accept(engine,S2);
  const l = line();
  engine.data.orders[OLD] = {actorId:'actor-a',order:{...upgradeOrder({id:OLD,revision:1,snapshotId:S1,lines:[]}),lines:[l]}};
  const state = await engine.state();
  assert.equal(preview(state).total,'5000');
  if (action==='cancelar') {
    await engine.command(crypto.randomUUID(),{kind:'order.cancel',orderId:OLD,revision:1,lines:[{lineId:l.id,quantity:'1',preparedQuantity:'0'}],reason:'Prueba'});
    assert.equal(engine.data.orders[OLD].order.closed,true);
  } else {
    const {sale} = await engine.command(crypto.randomUUID(),{kind:'sale.split',orderId:OLD,revision:1,selection:[{lineId:l.id,quantity:'1'}],customerId:null,
      tip:{kind:'amount',value:'0'},shipping:'0',payments:[{method:'cash',received:'10000'}],sellerId:'erika',sellerSnapshotId:S2});
    assert.deepEqual([sale.total,sale.change,sale.warehouseId],['5000','5000','milan-venta']);
    assert.equal(engine.data.orders[OLD].order.snapshotId,S1,'conserva el id que conoce el servidor');
  }
  assert.deepEqual(engine.data.snapshots.map(s=>s.id),[S2],'no guarda catálogos inventados');
}

// 3. Una línea cuyo catálogo se perdió no toma en silencio otro precio.
engine = await make();
await accept(engine,S2);
engine.data.orders[NEW] = {actorId:'actor-a',order:{...upgradeOrder({id:NEW,revision:1,snapshotId:S1,lines:[]}),lines:[{...line(),snapshotId:S1}]}};
assert.equal((await engine.state()).preview.total,null);

// 4. UAT-2312-02 (Milán, 23-12): "Falta la versión de catálogo." al agregar un producto justo después de sincronizar.
// Lo que se agrega toma el catálogo vigente, con su precio; lo que ya estaba en el pedido conserva el suyo.
engine = await make();
await save(engine,upgradeOrder({id:NEW,revision:0,snapshotId:S1,lines:[{...line(),snapshotId:S1}]}));
engine.data.outbox = [];
const kept = engine.data.orders[NEW].order.lines[0];
const raised = {...snapshot(S2),products:[{...product,price:'6000'}]}, S3 = 'c'.repeat(64);
await engine.accept('actor-a','verifier',{signed:signed(),snapshot:raised,customers:[],loyalty,sharedShifts:[]});
await engine.accept('actor-a','verifier',{signed:signed(),snapshot:{...raised,id:S3},customers:[],loyalty,sharedShifts:[]});
assert.deepEqual(engine.data.snapshots.map(s=>s.id),[S1,S3]);
await save(engine,{...engine.data.orders[NEW].order,lines:[kept,line()]});
assert.deepEqual(engine.data.orders[NEW].order.lines.map(l=>l.snapshotId),[S1,S3]);
assert.deepEqual(JSON.parse(engine.data.outbox[0].payload).order.lines.map(l=>l.snapshotId),[S1,S3],'el servidor recibe los mismos catálogos');
assert.equal((await engine.state()).preview.total,'11000');
// El cobro abierto antes de sincronizar tampoco falla por la versión de vendedores.
const {sale:charged} = await engine.command(crypto.randomUUID(),{kind:'sale.split',orderId:NEW,revision:2,selection:engine.data.orders[NEW].order.lines.map(l=>({lineId:l.id,quantity:'1'})),customerId:null,
  tip:{kind:'amount',value:'0'},shipping:'0',payments:[{method:'cash',received:'11000'}],sellerId:'erika',sellerSnapshotId:S2});
assert.deepEqual([charged.total,charged.sellerSnapshotId],['11000',S3]);
// Un producto retirado del catálogo vigente no entra al pedido.
await engine.accept('actor-a','verifier',{signed:signed(),snapshot:{...raised,id:'d'.repeat(64),products:[]},customers:[],loyalty,sharedShifts:[]}).catch(()=>{});
engine.data.outbox = []; await engine.accept('actor-a','verifier',{signed:signed(),snapshot:{...raised,id:'d'.repeat(64),products:[]},customers:[],loyalty,sharedShifts:[]});
await assert.rejects(save(engine,upgradeOrder({id:crypto.randomUUID(),revision:0,snapshotId:S2,lines:[line()]})));
console.log('verified');
`;
  const result = spawnSync(process.execPath, ['--experimental-transform-types', '--input-type=module'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), input: script, encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'verified');
});
