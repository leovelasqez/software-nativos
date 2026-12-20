import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { propertyOptions } from './property-options.ts';
import { comandaTicket, unsentUnits } from '../src/comanda.ts';
import { applyOrderEvent, emptyLine, upgradeOrder, type OrderV2 } from '../src/orders-domain.ts';
import type { Snapshot } from '../src/pos-domain.ts';

const snapshot: Snapshot = { id: 'snapshot', createdAtMs: 1, deviceId: 'device', branchId: 'centro', warehouseId: 'warehouse', serverSequence: 0, stock: [], recipes: [], products: [
  { id: 'a', name: 'Bowl', reference: 'A', type: 'finished', category: 'Pruebas', presentation: 'Unidad', unit: 'unit', price: '10000', tax: null, description: '', version: 1, activeRecipeVersion: null, sellable: true },
  { id: 'b', name: 'Jugo', reference: 'B', type: 'finished', category: 'Pruebas', presentation: 'Unidad', unit: 'unit', price: '5000', tax: null, description: '', version: 1, activeRecipeVersion: null, sellable: true },
] };
const base = (lines: { product: string; quantity: string; sent: string; notes?: string }[]): OrderV2 => ({
  ...upgradeOrder({ id: 'order', revision: 1, snapshotId: 'snapshot', lines: [] }), mode: 'table', label: '4',
  lines: lines.map((l, i) => ({ ...emptyLine({ id: 'l' + i, productId: l.product, snapshotId: 'snapshot', quantity: l.quantity, optionIds: [] }), sentQuantity: l.sent, notes: l.notes ?? '' })),
});
const prepare = (order: OrderV2) => applyOrderEvent({ kind: 'order.prepare', orderId: order.id, revision: order.revision, occurredAtMs: 5, shiftId: null } as never,
  { id: 'cmd', receiptNumber: '', actorName: 'Ana', actorId: 'u', branchId: 'centro', deviceId: 'device', order, snapshots: [snapshot], customer: null, originalSale: null, refunds: [] });

test('Comanda impresa: solo lleva lo nuevo de este envío, con notas', () => {
  const result = prepare(base([{ product: 'a', quantity: '3', sent: '1', notes: 'sin cebolla' }, { product: 'b', quantity: '2', sent: '2' }]));
  const ticket = comandaTicket(result.comanda as never);
  assert.equal(ticket.title, 'Mesa 4');
  assert.equal(ticket.actorName, 'Ana');
  assert.deepEqual(ticket.lines, [{ quantity: '2', name: 'Bowl', options: [], notes: 'sin cebolla' }]);
  assert.equal(unsentUnits(result.order!.lines), 0);
});

test('Comanda impresa (propiedad): las unidades impresas son exactamente las que faltaban por enviar', () => {
  fc.assert(fc.property(fc.array(fc.tuple(fc.integer({ min: 1, max: 9 }), fc.integer({ min: 0, max: 9 }), fc.boolean()), { minLength: 1, maxLength: 6 }), rows => {
    const order = base(rows.map(([q, s, p]) => ({ product: p ? 'a' : 'b', quantity: String(q), sent: String(Math.min(q, s)) })));
    const pending = unsentUnits(order.lines);
    const ticket = comandaTicket(prepare(order).comanda as never);
    assert.equal(ticket.lines.reduce((n, l) => n + Number(l.quantity), 0), pending);
    assert.ok(ticket.lines.every(l => Number(l.quantity) > 0));
  }), propertyOptions());
});
