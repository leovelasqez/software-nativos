import test from 'node:test';
import assert from 'node:assert/strict';
import { inPurchaseRange, previousDay, previousMonth, purchaseRangeBounds } from '../src/purchase-range.ts';

test('Compras: el periodo Hoy / Ayer / Fechas filtra por día de compra (Leo, 17-12-2026)', () => {
  assert.deepEqual(purchaseRangeBounds('today', '2026-12-17'), { from: '2026-12-17', to: '2026-12-17' });
  assert.deepEqual(purchaseRangeBounds('yesterday', '2026-12-17'), { from: '2026-12-16', to: '2026-12-16' });
  assert.deepEqual(purchaseRangeBounds('yesterday', '2027-01-01'), { from: '2026-12-31', to: '2026-12-31' });
  assert.equal(previousDay('2028-03-01'), '2028-02-29');
  assert.equal(previousMonth('2027-01'), '2026-12');
  const month = purchaseRangeBounds('month', '2026-12-17');
  assert.ok(inPurchaseRange('2026-12-01', month) && inPurchaseRange('2026-12-31', month) && !inPurchaseRange('2026-11-30', month));
  const previous = purchaseRangeBounds('previous', '2026-12-17');
  assert.ok(inPurchaseRange('2026-11-30', previous) && !inPurchaseRange('2026-12-01', previous));
  assert.deepEqual(purchaseRangeBounds('all', '2026-12-17'), { from: null, to: null });
  // Fechas al revés se ordenan; un extremo vacío no limita.
  assert.deepEqual(purchaseRangeBounds('custom', '2026-12-17', { from: '2026-12-16', to: '2026-12-10' }), { from: '2026-12-10', to: '2026-12-16' });
  assert.deepEqual(purchaseRangeBounds('custom', '2026-12-17', { from: '', to: '2026-12-16' }), { from: null, to: '2026-12-16' });
  assert.ok(inPurchaseRange('2026-12-16', purchaseRangeBounds('yesterday', '2026-12-17')));
  assert.ok(!inPurchaseRange('2026-12-17', purchaseRangeBounds('yesterday', '2026-12-17')));
});
