import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { propertyOptions } from './property-options.ts';
import { upgradeOrder } from '../src/orders-domain.ts';
import { orderNumbers, orderTabLabel, selectionAfterUpdate } from '../web/order-navigation.ts';
const orders=['first','second','third'].map(id=>upgradeOrder({id,revision:1,snapshotId:'snapshot',lines:[]}));

test('AC-016-08 (propiedad): cerrar pedidos en cualquier orden conserva sus números y deja cero pestañas al final', () => {
  const closeOrder = fc.uniqueArray(fc.integer({ min: 1, max: 24 }), { minLength: 1, maxLength: 24 });
  fc.assert(fc.property(closeOrder, fc.nat(), (closingSequence, active) => {
    const ids = closingSequence.toSorted((a, b) => a - b).map(n => `pedido-${n}`);
    const all = ids.map(id => upgradeOrder({ id, revision: 1, snapshotId: 'snapshot', lines: [] }));
    const numbers = orderNumbers(all);
    const open = [...ids];
    let selected = open[active % open.length];
    for (const number of closingSequence) {
      const id = `pedido-${number}`;
      const index = open.indexOf(id);
      const expected = selected === id ? open[index + 1] ?? open[index - 1] : selected;
      const closed = { ...all.find(order => order.id === id)!, closed: true };
      selected = selectionAfterUpdate(all, selected, closed);
      assert.equal(selected, expected);
      open.splice(index, 1);
      all[ids.indexOf(id)] = closed;
      assert.deepEqual(orderNumbers(all), numbers);
    }
    assert.equal(selected, undefined);
    const newOrder = upgradeOrder({ id: 'pedido-nuevo', revision: 0, snapshotId: 'snapshot', lines: [] });
    assert.equal(orderNumbers(all, newOrder)[newOrder.id], ids.length + 1);
  }), propertyOptions());
});
test('AC-016-08: numeración estable después del cierre y nombres de mesa/domicilio',()=>{
  const closed=orders.map((o,i)=>({...o,closed:i===1}));
  assert.deepEqual(orderNumbers(closed),{first:1,second:2,third:3});
  const fresh={...orders[0]!,id:'fresh'};
  assert.equal(orderNumbers(closed,fresh).fresh,4);
  assert.deepEqual(orderNumbers([...closed,fresh],fresh),orderNumbers(closed,fresh));
  assert.equal(orderTabLabel(orders[0]!,1),'Venta principal');
  assert.equal(orderTabLabel(orders[2]!,3),'Venta 3');
  assert.equal(orderTabLabel({...orders[0]!,mode:'table',label:'7'},1),'Mesa · 7');
  assert.equal(orderTabLabel({...orders[0]!,mode:'delivery',label:'Entrega Ana'},1),'Entrega Ana');
});
test('AC-016-08: cierre inactivo conserva selección; cierre activo elige vecino o venta nueva',()=>{
  assert.equal(selectionAfterUpdate(orders,'first',{...orders[1]!,closed:true}),'first');
  assert.equal(selectionAfterUpdate(orders,'second',{...orders[1]!,closed:true}),'third');
  assert.equal(selectionAfterUpdate(orders,'third',{...orders[2]!,closed:true}),'second');
  assert.equal(selectionAfterUpdate([orders[0]!],'first',{...orders[0]!,closed:true}),undefined);
  assert.equal(selectionAfterUpdate(orders,'first',orders[1]!),'second');
});
