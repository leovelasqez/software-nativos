import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { summarizeSales } from '../src/sales-summary.ts';
import type { SalesSummaryInput } from '../src/sales-summary.ts';

const sale = (id: number, occurredAt: string, total: string, payments: { method: string; applied: string }[], lines: { name: string; quantity: string; paidAmount: string }[], corrected = false): SalesSummaryInput =>
  ({ kind: 'sale', occurredAt, total, payments, lines, ...(corrected ? { paymentCorrections: [{ id: String(id) }] } : {}) });

test('Informes → Ventas: resumen por medio, producto y día (hora de Colombia), neto de devoluciones', () => {
  const items: SalesSummaryInput[] = [
    sale(1, '2026-12-13T23:53:00Z', '9000', [{ method: 'transfer', applied: '9000' }], [{ name: 'Nukak 12 onz', quantity: '1', paidAmount: '9000' }]),
    sale(2, '2026-12-13T22:00:00Z', '27000', [{ method: 'cash', applied: '18000' }, { method: 'nequi', applied: '9000' }], [{ name: 'Nukak 12 onz', quantity: '2', paidAmount: '18000' }, { name: 'Tribu 12 onz', quantity: '1', paidAmount: '9000' }], true),
    // 00:30 del 14 en UTC sigue siendo el 13 en Bogotá.
    sale(3, '2026-12-14T00:30:00Z', '0', [{ method: 'cash', applied: '0' }], []),
    sale(4, '2026-12-12T15:00:00Z', '10000', [{ method: 'card', applied: '10000' }], [{ name: 'Tribu 12 onz', quantity: '1', paidAmount: '10000' }]),
    { kind: 'refund', occurredAt: '2026-12-13T23:59:00Z', total: '9000', payments: [{ method: 'transfer', received: '9000' }], lines: [{ name: 'Nukak 12 onz', quantity: '1', amount: '9000' }] },
  ];
  const result = summarizeSales(items);
  assert.equal(result.sales, 4); assert.equal(result.refunds, 1); assert.equal(result.corrected, 1);
  assert.equal(result.collected, '46000'); assert.equal(result.refunded, '9000'); assert.equal(result.net, '37000');
  assert.equal(result.averageTicket, '11500');
  assert.deepEqual(result.byMethod, [{ method: 'cash', amount: '18000', count: 1 }, { method: 'card', amount: '10000', count: 1 }, { method: 'nequi', amount: '9000', count: 1 }]);
  assert.deepEqual(result.topProducts, [{ name: 'Tribu 12 onz', quantity: '2', amount: '19000' }, { name: 'Nukak 12 onz', quantity: '2', amount: '18000' }]);
  assert.deepEqual(result.byDay, [{ day: '2026-12-13', sales: 3, net: '27000' }, { day: '2026-12-12', sales: 1, net: '10000' }]);
});

test('Informes → Ventas (propiedad): medios y días suman el neto del período', () => {
  const methods = ['cash', 'card', 'transfer', 'nequi'] as const;
  const item = fc.record({ refund: fc.boolean(), day: fc.integer({ min: 0, max: 40 }), parts: fc.array(fc.tuple(fc.constantFrom(...methods), fc.integer({ min: 1, max: 90000 })), { minLength: 1, maxLength: 3 }) });
  fc.assert(fc.property(fc.array(item, { maxLength: 30 }), list => {
    const items: SalesSummaryInput[] = list.map(entry => {
      const total = String(entry.parts.reduce((sum, [, value]) => sum + value, 0));
      const occurredAt = new Date(Date.UTC(2026, 10, 1) + entry.day * 86_400_000 + 3_600_000 * (entry.day % 24)).toISOString();
      return entry.refund
        ? { kind: 'refund', occurredAt, total, payments: entry.parts.map(([method, value]) => ({ method, received: String(value) })) }
        : { kind: 'sale', occurredAt, total, payments: entry.parts.map(([method, value]) => ({ method, applied: String(value) })) };
    });
    const result = summarizeSales(items);
    const sum = (values: string[]) => values.reduce((total, value) => total + Number(value), 0);
    assert.equal(sum(result.byMethod.map(entry => entry.amount)), Number(result.net));
    assert.equal(sum(result.byDay.map(entry => entry.net)), Number(result.net));
    assert.equal(result.byDay.reduce((total, entry) => total + entry.sales, 0), result.sales);
  }));
});

test('Informes → Ventas: el nombre del producto no repite la presentación', async () => {
  const { productLabel } = await import('../src/sales-summary.ts');
  assert.equal(productLabel({ name: 'Nukak 12 onz', presentation: '12 oz' }), 'Nukak 12 onz');
  assert.equal(productLabel({ name: 'Dedito de queso', presentation: '1 unidad' }), 'Dedito de queso');
  assert.equal(productLabel({ name: 'Limonada', presentation: '16 oz' }), 'Limonada · 16 oz');
  assert.equal(productLabel({ name: ' ', presentation: '' }), 'Producto sin nombre registrado');
});
