import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { inventoryStatus, normalPurchaseMethod, sortInventory, summarizeInventory, summarizeLoyalty, summarizePurchases, summarizeWaste } from '../src/report-summaries.ts';

test('Informes → Compras: medios viejos en español cuentan con su código; proveedores por importe', () => {
  assert.equal(normalPurchaseMethod('efectivo'), 'cash'); assert.equal(normalPurchaseMethod('caja'), 'caja');
  const result = summarizePurchases([
    { supplier: 'Frutas del Valle', paymentMethod: 'efectivo', paidAmount: '120000' },
    { supplier: 'Frutas del Valle', paymentMethod: 'cash', paidAmount: '30000.5' },
    { supplier: 'Lácteos', paymentMethod: 'transferencia', paidAmount: '200000', paymentStatus: 'pending' },
  ]);
  assert.equal(result.purchases, 3); assert.equal(result.paid, '350000.5'); assert.equal(result.pending, 1); assert.equal(result.suppliers, 2);
  assert.deepEqual(result.byMethod, [{ method: 'transfer', amount: '200000', count: 1 }, { method: 'cash', amount: '150000.5', count: 2 }]);
  assert.deepEqual(result.bySupplier.map(s => s.supplier), ['Lácteos', 'Frutas del Valle']);
});

test('Informes → Inventario (propiedad): lo que necesita atención va primero y el resumen cuenta todo', () => {
  const row = fc.record({ name: fc.string({ maxLength: 6 }), quantity: fc.integer({ min: -50, max: 50 }), minimum: fc.option(fc.integer({ min: 0, max: 40 })) });
  fc.assert(fc.property(fc.array(row, { maxLength: 25 }), list => {
    const items = list.map((r, i) => ({ id: `w:${i}`, warehouse: 'Bodega', name: r.name, quantity: String(r.quantity < 0 ? `-${-r.quantity}` : r.quantity), minimum: r.minimum === null ? null : String(r.minimum) }));
    const sorted = sortInventory(items); const rank = { negative: 0, low: 1, ok: 2, 'no-minimum': 3 };
    for (let i = 1; i < sorted.length; i++) assert.ok(rank[inventoryStatus(sorted[i - 1]!)] <= rank[inventoryStatus(sorted[i]!)]);
    const summary = summarizeInventory(items);
    assert.equal(summary.negative + summary.low + summary.ok + summary.noMinimum, items.length);
  }));
});

test('Informes → Desperdicio y Fidelización: cantidades salen en positivo y los puntos son netos de devoluciones', () => {
  const waste = summarizeWaste([
    { itemId: 'a', item: 'Leche', unit: 'ml', kind: 'waste', quantity: '-500' },
    { itemId: 'a', item: 'Leche', unit: 'ml', kind: 'internal_consumption', quantity: '-250' },
    { itemId: 'b', item: 'Fresa', unit: 'g', kind: 'waste', quantity: '-100' },
  ]);
  assert.deepEqual(waste, { records: 3, waste: 2, consumption: 1, byItem: [{ item: 'Leche', unit: 'ml', quantity: '750', count: 2 }, { item: 'Fresa', unit: 'g', quantity: '100', count: 1 }] });
  const loyalty = summarizeLoyalty([
    { customerId: 'c1', kind: 'sale', earned: '20', redeemed: '0', delta: '20' },
    { customerId: 'c1', kind: 'refund', earnedReversed: '5', redeemedRestored: '0', delta: '-5' },
    { customerId: 'c2', kind: 'sale', earned: '10', redeemed: '30', delta: '-20' },
  ]);
  assert.deepEqual(loyalty, { movements: 3, customers: 2, earned: '25', redeemed: '30', net: '-5' });
});
