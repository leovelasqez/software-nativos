import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { propertyOptions } from './property-options.ts';
import { buildShiftReceipt, buildShiftPreview } from '../src/shift-receipt.ts';
import type { ReceiptSale, ReceiptRefund } from '../src/shift-receipt.ts';
import type { CashMovement, PaymentMethod } from '../src/pos-domain.ts';
import type { Shift } from '../src/pos/store.ts';

const shift: Shift = { id: 'turno-1', actorId: 'cajero', actorName: 'Cajero', openingCash: '150000', expected: '157000', openedAtMs: 1, closedAtMs: 1000, counted: '156000', difference: '-1000' };
const sale: ReceiptSale = { id: 'venta-1', receiptNumber: 'centro-caja-1', occurredAtMs: 10, actorName: 'Cajero', total: '20000', tipPaid: '1000', shippingPaid: '2000', change: '3000', cashApplied: '7000', payments: [{ method: 'cash', received: '10000', applied: '7000' }, { method: 'nequi', received: '13000', applied: '13000' }] };
const refund: ReceiptRefund = { id: 'devolucion-1', saleId: sale.id, occurredAtMs: 30, actorName: 'Encargado', reason: 'Devolución parcial', total: '5000', tip: '500', shipping: '1000', cashApplied: '-2000', payments: [{ method: 'cash', received: '2000' }, { method: 'nequi', received: '3000' }] };
function manual(id: string, kind: CashMovement['class'], method: PaymentMethod, amount: string, cashDelta: string, reversesMovementId: string | null = null): CashMovement {
  return { id, shiftId: shift.id, class: kind, method, amount, cashDelta, reversesMovementId, actorName: 'Cajero', occurredAtMs: 20, reason: 'Movimiento ' + id };
}

test('AC-006-07/09/11 (propiedad): cierre y revisión concilian libros largos con reenvíos y cambio', () => {
  const rows = fc.array(fc.record({
    method: fc.constantFrom<PaymentMethod>('cash', 'card', 'transfer', 'breb', 'daviplata', 'nequi'),
    products: fc.integer({ min: 1, max: 50_000 }), tip: fc.nat(2_000), change: fc.nat(5_000), duplicate: fc.boolean(),
  }), { maxLength: 84 });
  fc.assert(fc.property(rows, rows => {
    const sales: ReceiptSale[] = rows.map(({ method, products, tip, change }, index) => {
      const applied = products + tip;
      const returnedChange = method === 'cash' ? change : 0;
      return { ...sale, id: `sale-${index}`, occurredAtMs: 10 + index, total: String(applied), tipPaid: String(tip),
        shippingPaid: '0', change: String(returnedChange), cashApplied: method === 'cash' ? String(applied) : '0',
        payments: [{ method, applied: String(applied), received: String(applied + returnedChange) }] };
    });
    const ledger = { sales, refunds: [], cashMovements: [] };
    const replayed = { ...ledger, sales: [...sales.filter((_, index) => rows[index]!.duplicate), ...sales].reverse() };
    const receipt = buildShiftReceipt(shift, 'centro', 'centro-caja', ledger);
    assert.deepEqual(buildShiftReceipt(shift, 'centro', 'centro-caja', replayed), receipt);
    assert.equal(receipt.totals.saleCount, rows.length);
    assert.equal(receipt.movements.length, rows.length);
    assert.equal(receipt.totals.products, String(rows.reduce((sum, row) => sum + row.products, 0)));
    const cash = rows.filter(row => row.method === 'cash');
    assert.equal(receipt.payments.find(payment => payment.method === 'cash')!.net,
      String(cash.reduce((sum, row) => sum + row.products + row.tip, 0)));
    assert.equal(receipt.totals.change, String(cash.reduce((sum, row) => sum + row.change, 0)));
    const open = { ...shift, closedAtMs: null, counted: null, difference: null };
    const { shift: reviewed, viewedAtMs, ...report } = buildShiftPreview(open, 'centro', 'centro-caja', replayed, 500);
    assert.deepEqual(reviewed, open);
    assert.deepEqual({ ...report, shift: receipt.shift }, receipt);
    assert.equal(viewedAtMs, 500);
  }), propertyOptions());
});

test('AC-006-07/09 — medios combinados, cambio, devoluciones y contrapartida digital sin duplicados', () => {
  const movements = [manual('ingreso', 'income', 'cash', '5000', '5000'), manual('gasto', 'expense', 'cash', '2000', '-2000'), manual('retiro', 'withdrawal', 'cash', '1000', '-1000'), manual('digital', 'expense', 'card', '0.123456', '0'), manual('correccion', 'correction', 'card', '0.123456', '0', 'digital')];
  const r = buildShiftReceipt(shift, 'centro', 'centro-caja', { sales: [sale, sale], refunds: [refund, refund], cashMovements: [...movements, movements[0]!] });
  assert.deepEqual(r.payments.find(p => p.method === 'cash'), { method: 'cash', sales: '7000', refunds: '2000', income: '5000', expense: '2000', withdrawal: '1000', correction: '0', net: '7000' });
  assert.equal(r.payments.find(p => p.method === 'nequi')!.net, '10000');
  assert.equal(r.payments.find(p => p.method === 'card')!.correction, '0.123456');
  assert.equal(r.payments.find(p => p.method === 'card')!.net, '0');
  assert.equal(r.payments.length, 6);
  assert.deepEqual({ products: r.totals.products, tip: r.totals.tip, shipping: r.totals.shipping, change: r.totals.change, net: r.totals.net }, { products: '13500', tip: '500', shipping: '1000', change: '3000', net: '17000' });
  assert.equal(r.totals.saleCount, 1); assert.equal(r.totals.refundCount, 1); assert.equal(r.movements.length, 7);
  assert.equal(r.movements.find(m => m.kind === 'refund')!.reference, sale.receiptNumber);
  assert.equal(r.movements.find(m => m.kind === 'refund')!.cashDelta, '-2000');
  assert.equal(r.movements.find(m => m.kind === 'correction')!.payments[0]!.amount, '0.123456');
  assert.deepEqual(r.shift, shift); assert.notEqual(r.shift, shift);
});

test('AC-006-07 — los seis medios y más de 50 cobros integran el comprobante completo', () => {
  const methods: PaymentMethod[] = ['cash', 'card', 'transfer', 'breb', 'daviplata', 'nequi'];
  const sales = Array.from({ length: 60 }, (_, i) => { const method = methods[i % 6]!; return { ...sale, id: 'sale-' + i, total: '100', tipPaid: '0', shippingPaid: '0', change: '0', cashApplied: method === 'cash' ? '100' : '0', payments: [{ method, received: '100', applied: '100' }] }; });
  const r = buildShiftReceipt(shift, 'centro', 'centro-caja', { sales, refunds: [], cashMovements: [] });
  assert.equal(r.totals.sales, '6000'); assert.equal(r.totals.saleCount, 60); assert.equal(r.movements.length, 60);
  assert.deepEqual(r.payments.map(p => p.sales), Array(6).fill('1000'));
});

test('AC-006-08 — cierre vacío, saldo negativo y copia estable sin modificar las fuentes', () => {
  const closed = { ...shift, expected: '-1000', counted: '0', difference: '1000' };
  const input = { sales: [], refunds: [], cashMovements: [manual('retiro', 'withdrawal', 'cash', '151000', '-151000')] };
  const first = buildShiftReceipt(closed, 'centro', 'centro-caja', input);
  assert.deepEqual(first, buildShiftReceipt(closed, 'centro', 'centro-caja', input));
  assert.equal(first.shift.expected, '-1000'); assert.equal(first.totals.net, '-151000');
  assert.equal(buildShiftReceipt(shift, 'centro', 'centro-caja', { sales: [], refunds: [], cashMovements: [] }).movements.length, 0);
  assert.throws(() => buildShiftReceipt({ ...shift, closedAtMs: null }, 'centro', 'centro-caja', input), /cerrado/);
  assert.throws(() => buildShiftReceipt(shift, 'centro', 'centro-caja', { ...input, cashMovements: [manual('correccion', 'correction', 'nequi', '10', '0', 'ausente')] }), /original/);
});

test('AC-006-10/11 — revisar el turno abierto conserva el libro y coincide con el cierre posterior', () => {
  const open: Shift = { ...shift, closedAtMs: null, counted: null, difference: null };
  const input = { sales: [sale, sale], refunds: [refund], cashMovements: [manual('ingreso', 'income', 'cash', '5000', '5000'), manual('gasto', 'expense', 'cash', '3000', '-3000')] };
  const before = structuredClone({ open, input });
  const preview = buildShiftPreview(open, 'centro', 'centro-caja', input, 500);
  const receipt = buildShiftReceipt(shift, 'centro', 'centro-caja', input);
  assert.deepEqual(preview.totals, receipt.totals); assert.deepEqual(preview.payments, receipt.payments); assert.deepEqual(preview.movements, receipt.movements);
  assert.deepEqual(preview.shift, open); assert.notEqual(preview.shift, open); assert.equal(preview.viewedAtMs, 500);
  assert.equal(preview.shift.closedAtMs, null); assert.equal(preview.shift.counted, null); assert.equal(preview.shift.difference, null);
  assert.deepEqual({ open, input }, before); assert.equal(preview.totals.saleCount, 1);
  const later = buildShiftPreview(open, 'centro', 'centro-caja', { ...input, sales: [...input.sales, { ...sale, id: 'venta-2' }] }, 600);
  assert.equal(later.totals.saleCount, 2); assert.equal(later.totals.sales, '40000'); assert.equal(preview.totals.sales, '20000');
  assert.throws(() => buildShiftPreview(shift, 'centro', 'centro-caja', input, 500), /abierto/);
  assert.throws(() => buildShiftPreview({ ...open, counted: '0' }, 'centro', 'centro-caja', input, 500), /sin conteo/);
});

test('AC-006-10 — turno abierto vacío se revisa sin inventar conteo o fecha de cierre', () => {
  const open: Shift = { ...shift, openingCash: '0', expected: '0', closedAtMs: null, counted: null, difference: null };
  const preview = buildShiftPreview(open, 'centro', 'centro-caja', { sales: [], refunds: [], cashMovements: [] }, 50);
  assert.equal(preview.totals.net, '0'); assert.equal(preview.movements.length, 0); assert.equal(preview.payments.length, 6);
  assert.equal(preview.shift.expected, '0'); assert.equal(preview.shift.counted, null);
});
