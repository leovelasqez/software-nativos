import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { summarizeProductSales } from '../src/product-sales.ts';
import type { CatalogProduct, ProductSale } from '../src/product-sales.ts';
import { propertyOptions } from './property-options.ts';

const product = (id: string, name: string, archived = false): CatalogProduct => ({ id, name, reference: id.toUpperCase(), category: 'Bebidas', archived });
const catalog = [product('nukak', 'Nukak 12 onz'), product('tribu', 'Tribu 12 onz'), product('wrap', 'Wrap de pollo'), product('viejo', 'Producto archivado', true)];

test('Informes → Ventas por producto: unidades netas, productos sin ventas y archivados solo si se movieron', () => {
  const sales: ProductSale[] = [
    { id: 's1', occurredAt: '2026-12-10T15:00:00.000Z', lines: [{ id: 'l1', productId: 'nukak', name: 'Nukak', quantity: '2', paidAmount: '18000' }, { id: 'l2', productId: 'tribu', quantity: '1', paidAmount: '9000' }] },
    { id: 's2', occurredAt: '2026-12-12T15:00:00.000Z', lines: [{ id: 'l3', productId: 'nukak', quantity: '1', paidAmount: '9000' }] },
  ];
  const refunds = [{ lines: [{ lineId: 'l2', quantity: '1', amount: '9000' }], saleLines: sales[0]!.lines }];
  const result = summarizeProductSales(catalog, sales, refunds);
  assert.deepEqual(result.items.map(row => [row.id, row.status, row.units, row.amount, row.saleCount]), [
    ['nukak', 'Con ventas', '3', '27000', 2],
    // Tribu se vendió y se devolvió: no cuenta como vendido.
    ['tribu', 'Sin ventas', '0', '0', 1],
    ['wrap', 'Sin ventas', '0', '0', 0],
  ]);
  assert.equal(result.items[0]!.lastSoldAt, '2026-12-12T15:00:00.000Z');
  assert.equal(result.items[1]!.refundedUnits, '1');
  assert.deepEqual(result.summary, { products: 3, sold: 1, unsold: 2, listed: 3, units: '3', amount: '27000' });
  assert.deepEqual(summarizeProductSales(catalog, sales, refunds, { status: 'unsold' }).items.map(row => row.id), ['tribu', 'wrap']);
  assert.deepEqual(summarizeProductSales(catalog, sales, refunds, { productId: 'wrap' }).items.map(row => [row.id, row.status]), [['wrap', 'Sin ventas']]);
  const archived = summarizeProductSales(catalog, [{ id: 's3', occurredAt: null, lines: [{ id: 'l4', productId: 'viejo', quantity: '1', paidAmount: '5000' }] }], []);
  assert.ok(archived.items.some(row => row.id === 'viejo' && row.status === 'Con ventas'));
});

test('Informes → Ventas por producto (propiedad): con ventas + sin ventas = productos, y las unidades suman lo vendido', () => {
  const ids = ['a', 'b', 'c', 'd'];
  const line = fc.record({ productId: fc.constantFrom(...ids), quantity: fc.integer({ min: 1, max: 9 }), price: fc.integer({ min: 0, max: 50000 }) });
  fc.assert(fc.property(fc.array(fc.array(line, { minLength: 1, maxLength: 4 }), { maxLength: 12 }), fc.constantFrom(null, 'sold', 'unsold'), (tickets, status) => {
    const sales = tickets.map((lines, n) => ({ id: `s${n}`, occurredAt: null, lines: lines.map((l, i) => ({ id: `${n}-${i}`, productId: l.productId, quantity: String(l.quantity), paidAmount: String(l.price) })) }));
    const all = summarizeProductSales(ids.map(id => product(id, id.toUpperCase())), sales, []);
    const filtered = summarizeProductSales(ids.map(id => product(id, id.toUpperCase())), sales, [], { status: status as 'sold' | 'unsold' | null });
    assert.equal(all.summary.sold + all.summary.unsold, ids.length);
    assert.equal(filtered.items.length, status === 'sold' ? all.summary.sold : status === 'unsold' ? all.summary.unsold : ids.length);
    assert.equal(Number(all.summary.units), tickets.flat().reduce((n, l) => n + l.quantity, 0));
    for (let i = 1; i < all.items.length; i++) assert.ok(Number(all.items[i - 1]!.units) >= Number(all.items[i]!.units));
  }), propertyOptions(100));
});
