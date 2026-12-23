import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// La Caja cifra y guarda su estado completo en cada operación: si nunca retira historia, cada día cobra más lento.
// Propiedad: retirar la historia sincronizada no cambia nada de lo que la Caja muestra ni permite, y el estado deja de crecer.
test('la Caja retira historia sincronizada sin cambiar lo que muestra (propiedad)', () => {
  const script = String.raw`
import { createRequire } from 'node:module';
import { generateKeyPairSync } from 'node:crypto';
import assert from 'node:assert/strict';
import fc from 'fast-check';
globalThis.require = createRequire(import.meta.url);
const { BrowserEngine, blankData } = await import('./web/offline/engine.ts');
const { pruneHistory, KEPT } = await import('./web/offline/history-retention.ts');
const { signAuthorization } = await import('./src/pos-crypto.ts');
const { emptyLine } = await import('./src/orders-domain.ts');
const pair = generateKeyPairSync('ed25519');
const publicKey = pair.publicKey.export({ type:'spki', format:'pem' }).toString();
const privateKey = pair.privateKey.export({ type:'pkcs8', format:'pem' }).toString();
const actions = ['data.read','order.write','sale.charge','sale.refund','shift.open','shift.close','sale.discount','sale.cancel'];
const clock = Date.now()-60000;
const signed = signAuthorization({actorName:'actor-a',
  principal:{version:1,actorId:'actor-a',kind:'human',role:'cashier',active:true,branchIds:['centro'],actions},
  grant:{version:1,grantId:'grant',actorId:'actor-a',deviceId:'centro-caja',branchId:'centro',validatedAtMs:clock,expiresAtMs:clock+7*86400000,actions}},privateKey);
const product = {name:'Café',reference:'CAFE',category:'Bebidas',unit:'unit',presentation:'Taza',price:'5000',tax:null,description:'',id:'cafe',type:'finished',version:1,activeRecipeVersion:null,sellable:true};
const seller = {id:'vendedor',version:1,name:'Vendedor',active:true,branchIds:['centro']};
const snapshot = {id:'snap-1',createdAtMs:clock,branchId:'centro',deviceId:'centro-caja',warehouseId:'centro-venta',serverSequence:0,serverOperationId:null,products:[product],recipes:[],stock:[{itemId:'cafe',quantity:'100000'}],sellers:[seller],commissions:[]};
const loyalty = {rule:{id:'rule',earnEvery:'1000',pointValue:'10',maxPercent:'20',createdAtMs:1},members:[],asOfMs:clock};
const id = () => crypto.randomUUID();

/** Un mostrador real: turnos completos con ventas, devoluciones y correcciones hechas por el propio motor. */
async function build(shifts, behind = 0) {
  const data = blankData();
  data.terminal = {deviceId:'centro-caja',branchId:'centro',installationId:data.installationId,token:'synthetic',publicKey};
  data.session = {login:'actor-a',expires:Date.now()+3600000};
  const engine = new BrowserEngine({},data); engine.save = async()=>{}; engine.refresh = async()=>{}; engine.sync = async()=>{};
  await engine.adopt('actor-a','verifier',{signed,snapshot,customers:[],loyalty,openShift:null,sharedShifts:[],closedShiftIds:[]});
  for (const [index, shift] of shifts.entries()) {
    await engine.shiftCommand(id(),'shift.open','1000');
    for (const kind of shift.sales) {
      const orderId = id(), line = emptyLine({id:id(),productId:'cafe',snapshotId:'snap-1',quantity:'1',optionIds:[]});
      const order = {id:orderId,revision:0,snapshotId:'snap-1',lines:[line],customerId:null,mode:'counter',label:'',address:'',rider:'',deliveryStatus:'pending',shipping:'0',closed:false};
      await engine.command(id(),{kind:'order.save',order});
      const sale = (await engine.command(id(),{kind:'sale.split',orderId,revision:1,selection:[{lineId:line.id,quantity:'1'}],customerId:null,tip:{kind:'amount',value:'0'},shipping:'0',payments:[{method:'cash',received:'5000'}],sellerId:seller.id,sellerSnapshotId:'snap-1'})).sale;
      if (kind === 'refund') await engine.command(id(),{kind:'sale.refund',saleId:sale.id,lines:[{lineId:line.id,quantity:'1',recoverable:true}],tip:'0',shipping:'0',payments:[{method:'cash',received:'5000'}],reason:'Devolución sintética'}).catch(e => failures.add(e.message));
      if (kind === 'correct') await engine.command(id(),{kind:'sale.payment_correction',saleId:sale.id,payments:[{method:'card',received:'5000'}],reason:'Medio equivocado'}).catch(e => failures.add(e.message));
    }
    if (index < shifts.length-1 || shift.close) await engine.shiftCommand(id(),'shift.close','1000');
  }
  // Lo que el servidor devuelve de cada turno, como lo recibe la Caja al sincronizar.
  for (const [index, shift] of engine.data.shifts.entries()) if (shifts[index].shared) (engine.data.sharedShifts ??= {})[shift.id] = structuredClone({shift,...engine.ledgerFor(shift),tip:'0',shipping:'0'});
  // Cierres hechos por una versión anterior, sin comprobante guardado: se recalcula con sus eventos.
  for (const [index, shift] of engine.data.shifts.entries()) if (shifts[index].receipt === false) delete engine.data.shiftReceipts?.[shift.id];
  // Un pedido abierto: sin él, cada consulta propone uno nuevo con otro id.
  await engine.command(id(),{kind:'order.save',order:{id:id(),revision:0,snapshotId:'snap-1',lines:[emptyLine({id:id(),productId:'cafe',snapshotId:'snap-1',quantity:'2',optionIds:[]})],customerId:null,mode:'table',label:'Mesa 1',address:'',rider:'',deliveryStatus:'pending',shipping:'0',closed:false}});
  // El servidor ya recibió todo.
  engine.data.outbox = [];
  engine.data.snapshots = [{...snapshot,serverSequence:Math.max(0,engine.data.sequence-behind)}];
  return engine;
}
const failures = new Set();
const old = (shared, receipt) => ({sales:['correct','refund',...Array(16).fill('sale')],close:true,shared,receipt});
const size = data => JSON.stringify(data).length;
await fc.assert(fc.asyncProperty(
  fc.array(fc.record({sales:fc.array(fc.constantFrom('sale','sale','refund','correct'),{maxLength:30}),close:fc.boolean(),shared:fc.boolean(),receipt:fc.boolean()}),{minLength:1,maxLength:6}),fc.nat(12),
  async (shifts, behind) => {
    const engine = await build(shifts, behind); engine.now = () => clock+1000;
    const before = JSON.parse(JSON.stringify(await engine.state()));
    const limits = {...KEPT}; Object.assign(KEPT,{sales:50,events:50,commands:5,grants:1,closedShifts:1});
    try { pruneHistory(engine.data); } finally { Object.assign(KEPT,limits); }
    assert.deepEqual(JSON.parse(JSON.stringify(await engine.state())), before);
    const once = structuredClone(engine.data); pruneHistory(engine.data); assert.deepEqual(engine.data, once, 'repetir no cambia nada');
  }), {numRuns:25,examples:[[[old(false,false),old(false,true),old(false,true)],0],[[old(true,false),old(false,true),old(false,true)],3]]});
assert.deepEqual([...failures], [], 'las operaciones sintéticas deben ser válidas');

// Con pendientes no se toca nada: el envío necesita autorizaciones, eventos y respuestas.
const pending = await build([{sales:Array(3).fill('sale'),close:true}]); pending.data.outbox.push({operation:{operationId:'x'}});
const untouched = structuredClone(pending.data); pruneHistory(pending.data); assert.deepEqual(pending.data, untouched);

// El tamaño se estabiliza: el doble de historia no ocupa el doble (los comprobantes de cierre se conservan todos).
const weigh = async count => { const e = await build(Array.from({length:count},()=>({sales:Array(20).fill('sale'),close:true}))); const full = size(e.data); pruneHistory(e.data); const {shiftReceipts,orders,...rest} = e.data; return {full,kept:size(rest),receipts:Object.keys(shiftReceipts).length}; };
const [short, long] = [await weigh(15), await weigh(30)];
assert.equal(long.receipts, 30);
assert.ok(long.full > short.full*1.8, 'sin retirar crece con cada turno');
assert.ok(long.kept < short.kept*1.1, 'retirado se mantiene: '+short.kept+' -> '+long.kept);

// Pasados 90 días, cierres y devoluciones salen de la Caja; quedan el último cierre y las devoluciones de ventas que siguen aquí.
const day = 86400000, aged = await build(Array.from({length:4},()=>({sales:['refund','sale'],close:true})));
assert.equal(aged.data.refunds.length, 4);
const ages = [200,91,89,0];
aged.data.shifts.forEach((s,i)=>{s.closedAtMs = clock-ages[i]*day;}); aged.data.refunds.forEach((r,i)=>{r.occurredAtMs = clock-ages[i]*day;});
const ids = aged.data.shifts.map(s=>s.id), refundIds = aged.data.refunds.map(r=>r.id), refundedSales = aged.data.refunds.map(r=>r.saleId);
delete aged.data.shiftReceipts[ids[0]];
aged.data.high = clock; aged.now = () => clock+1000;
const keepAll = structuredClone(aged.data); pruneHistory(keepAll);
assert.deepEqual(keepAll.shifts.map(s=>s.id), ids.slice(2)); assert.deepEqual(Object.keys(keepAll.shiftReceipts).sort(), ids.slice(2).sort());
assert.deepEqual(keepAll.refunds.map(r=>r.id), refundIds, 'su venta sigue en la Caja');
aged.data.sales = aged.data.sales.filter(s=>s.id!==refundedSales[0]&&s.id!==refundedSales[2]); pruneHistory(aged.data);
assert.deepEqual(aged.data.refunds.map(r=>r.id), refundIds.slice(1));
assert.deepEqual((await aged.state()).shiftReceipts.map(r=>r.shiftId), [ids[3],ids[2]], 'la pantalla no recalcula los retirados');
const idle = await build([{sales:['sale'],close:true}]); idle.data.high = clock+400*day; pruneHistory(idle.data);
assert.equal(idle.data.shifts.length, 1); assert.equal(Object.keys(idle.data.shiftReceipts).length, 1);
const weight = (await build([{sales:Array(20).fill('sale'),close:true}])).data;
console.log(JSON.stringify({short,long,receiptBytes:size(weight.shiftReceipts)}));
`;
  const result = spawnSync(process.execPath, ['--experimental-transform-types', '--input-type=module'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), input: script, encoding: 'utf8', timeout: 60_000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /"receipts":30/);
});
