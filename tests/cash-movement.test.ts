import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { propertyOptions } from './property-options.ts';
import { formatted } from '../src/catalog.ts';
import { cashMovementDelta, canCorrectCashMovement, canRegisterManualCashMovement } from '../src/pos-domain.ts';
import type { CashMovement } from '../src/pos-domain.ts';

const withdrawal: CashMovement = { id: 'withdrawal', shiftId: 'shift', class: 'withdrawal', method: 'cash', amount: '5000', cashDelta: '-5000', reason: 'Retiro autorizado', reversesMovementId: null, occurredAtMs: 1, actorName: 'Responsable' };
const correction: CashMovement = { ...withdrawal, id: 'correction', class: 'correction', cashDelta: '5000', reversesMovementId: withdrawal.id };

test('AC-006-06 y AC-019-03 (propiedad): corregir una vez neutraliza el efectivo de cualquier movimiento', () => {
  fc.assert(fc.property(
    fc.bigInt({ min: 1n, max: 10_000_000_000n }),
    fc.constantFrom('cash', 'card', 'transfer', 'breb', 'daviplata', 'nequi'),
    fc.constantFrom('income', 'expense', 'withdrawal'), (micros, method, kind) => {
      const entry = { ...withdrawal, class: kind, method, amount: formatted(micros) };
      const delta = cashMovementDelta('shift', [], entry);
      assert.equal(delta, method !== 'cash' ? 0n : kind === 'income' ? micros : -micros);
      const saved = { ...entry, cashDelta: formatted(delta) };
      const reversal = { ...correction, method, amount: entry.amount, cashDelta: formatted(-delta) };
      assert.equal(canCorrectCashMovement(saved, [saved]), true);
      assert.equal(cashMovementDelta('shift', [saved], reversal) + delta, 0n);
      const ledger = [saved, reversal];
      assert.equal(canCorrectCashMovement(saved, ledger), false);
      assert.throws(() => cashMovementDelta('shift', ledger, reversal), /ya tiene una corrección/);
    }), propertyOptions());
});

test('AC-019-03: contrapartida exacta, una sola vez, tanto local como descargada', () => {
  assert.equal(cashMovementDelta('shift', [withdrawal], correction), 5_000_000_000n);
  assert.equal(canCorrectCashMovement(withdrawal, [withdrawal]), true);
  const history = structuredClone([withdrawal, correction]);
  const before = structuredClone(history);
  assert.throws(() => cashMovementDelta('shift', history, { ...correction, reason: 'Otra corrección' }), /ya tiene una corrección/);
  assert.equal(canCorrectCashMovement(withdrawal, history), false);
  assert.equal(canCorrectCashMovement(correction, history), false);
  assert.deepEqual(history, before);
  for (const invalid of [{ ...correction, method: 'nequi' as const }, { ...correction, amount: '5001' }, { ...correction, reversesMovementId: correction.id }])
    assert.throws(() => cashMovementDelta('shift', history, invalid), /movimiento vigente/);
  assert.throws(() => cashMovementDelta('other-shift', [withdrawal], correction), /movimiento vigente/);
});

test('AC-019-03: digital no altera efectivo; entradas y salidas conservan signo y precisión', () => {
  assert.equal(cashMovementDelta('shift', [], { ...withdrawal, class: 'income', amount: '0.123456' }), 123456n);
  assert.equal(cashMovementDelta('shift', [], withdrawal), -5_000_000_000n);
  const digital: CashMovement = { ...withdrawal, method: 'card', cashDelta: '0' };
  assert.equal(cashMovementDelta('shift', [], digital), 0n);
  assert.equal(cashMovementDelta('shift', [digital], { ...correction, method: 'card' }), 0n);
});

test('UAT-2112-01 (propiedad): el cajero registra ingresos y retiros solo en efectivo, nunca gastos; todos pueden corregir', () => {
  fc.assert(fc.property(fc.constantFrom('owner', 'manager', 'cashier'), fc.constantFrom('income' as const, 'expense' as const, 'withdrawal' as const, 'correction' as const), fc.constantFrom('cash' as const, 'card' as const, 'nequi' as const), (role, movementClass, method) => {
    assert.equal(canRegisterManualCashMovement(role, movementClass, method),
      movementClass === 'correction' || role !== 'cashier' || (method === 'cash' && movementClass !== 'expense'));
  }), propertyOptions(100));
});
