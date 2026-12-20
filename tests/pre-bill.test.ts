import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { propertyOptions } from './property-options.ts';
import { preBill, SUGGESTED_TIP } from '../src/pre-bill.ts';
import { upgradeOrder, emptyLine, checkout } from '../src/orders-domain.ts';
import type { Snapshot } from '../src/pos-domain.ts';
const snapshot:Snapshot={id:'snapshot',createdAtMs:1,deviceId:'device',branchId:'centro',warehouseId:'warehouse',serverSequence:0,stock:[],recipes:[],products:[{id:'product',name:'Sintético',reference:'TEST',type:'finished',category:'Pruebas',presentation:'Unidad',unit:'unit',price:'10000',tax:null,description:'',version:1,activeRecipeVersion:null,sellable:true}]};
const order=(quantity:string,discount:string,shipping='0')=>({...upgradeOrder({id:'order',revision:1,snapshotId:'snapshot',lines:[]}),mode:shipping==='0'?'table' as const:'delivery' as const,shipping,lines:[{...emptyLine({id:'line',productId:'product',snapshotId:'snapshot',quantity,optionIds:[]}),discount:{kind:'percent' as const,value:discount}}]});

test('Precuenta: sugiere 10 % de propina y separa el total sin y con propina', () => {
  const bill = preBill(order('3','10'), [snapshot], SUGGESTED_TIP);
  assert.equal(bill.products, '27000');
  assert.equal(bill.total, '27000');
  assert.equal(bill.tip, '2700');
  assert.equal(bill.totalWithTip, '29700');
  assert.equal(bill.hasTip, true);
  assert.equal(bill.lines[0]!.discount, '3000');
  const none = preBill(order('3','10'), [snapshot], { kind: 'amount', value: '0' });
  assert.equal(none.hasTip, false);
  assert.equal(none.totalWithTip, none.total);
});

test('Precuenta (propiedad): el total con propina es exactamente lo que cobra el pedido completo', () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 40 }), fc.integer({ min: 0, max: 100 }), fc.integer({ min: 0, max: 30 }), fc.boolean(), fc.integer({ min: 0, max: 20000 }), fc.integer({ min: 0, max: 15000 }),
    (quantity, discount, percent, byAmount, amount, shipping) => {
      const o = order(String(quantity), String(discount), String(shipping));
      const tip = byAmount ? { kind: 'amount' as const, value: String(amount) } : { kind: 'percent' as const, value: String(percent) };
      const before = structuredClone(o);
      const bill = preBill(o, [snapshot], tip);
      const charged = checkout(o, [{ lineId: 'line', quantity: String(quantity) }], [snapshot], tip, o.shipping).sale;
      assert.deepEqual(o, before, 'la precuenta no cambia el pedido');
      assert.equal(bill.totalWithTip, charged.total);
      assert.equal(bill.tip, charged.tip);
      assert.equal(bill.total, checkout(o, [{ lineId: 'line', quantity: String(quantity) }], [snapshot], { kind: 'amount', value: '0' }, o.shipping).sale.total);
      assert.ok(Number(bill.totalWithTip) >= Number(bill.total));
    }), propertyOptions());
});
