import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { propertyOptions } from './property-options.ts';
import { isRetryableClockAuthorizationRejection, isRetryableInventoryRejection, rebaseOperations, transition } from '../src/sync.ts';
import { isOperation } from '../src/contracts.ts';
import type { Operation } from '../src/contracts.ts';

const operation: Operation = { version: 1, operationId: '00000000-0000-4000-8000-000000000001',
  deviceId: 'test-device', branchId: 'test-centro', actorId: 'test-user', sequence: 1,
  previousOperationId: null, payloadHash: 'a'.repeat(64), payloadVersion: 1 };

test('AC-007-02/08 y AC-012-06 (propiedad): una cola reencadenada conserva orden e identidad ante acuses perdidos', () => {
  const queued = fc.uniqueArray(fc.record({
    operationId: fc.uuid(), lostResponses: fc.nat(6), payloadVersion: fc.constantFrom(1, 2),
  }), { selector: entry => entry.operationId, minLength: 1, maxLength: 24 });
  fc.assert(fc.property(queued, fc.nat(500), (entries, sequence) => {
    const operations: Operation[] = entries.map((entry, index) => ({
      ...operation, operationId: entry.operationId, payloadVersion: entry.payloadVersion,
      sequence: index + 1, previousOperationId: entries[index - 1]?.operationId ?? null,
    }));
    const original = structuredClone(operations);
    const cursor = { sequence, operationId: sequence === 0 ? null : operation.operationId };
    const result = rebaseOperations(operations, cursor);
    assert.deepEqual(operations, original);
    for (const [index, next] of result.entries()) {
      const previous = result[index - 1];
      assert.deepEqual(next, {
        ...original[index], sequence: (previous?.sequence ?? cursor.sequence) + 1,
        previousOperationId: previous?.operationId ?? cursor.operationId,
      });
      let state: 'pending' | 'retry' | 'acknowledged' | 'reconciliation_required' = 'pending';
      for (let attempt = 0; attempt < entries[index]!.lostResponses; attempt++) {
        state = transition(state, next, { kind: 'transport_failure' });
        assert.equal(state, 'retry');
      }
      if (previous) assert.equal(transition(state, next, { kind: 'accepted', receipt: previous }), state);
      state = transition(state, next, { kind: 'accepted', receipt: next });
      assert.equal(state, 'acknowledged');
      assert.equal(transition(state, next, { kind: 'transport_failure' }), 'acknowledged');
    }
  }), propertyOptions());
});

test('AC-012-07 y REQ-007-04 (propiedad): los rechazos históricos recuperables se distinguen de otros conflictos', () => {
  fc.assert(fc.property(
    fc.constantFrom('sale.charge', 'sale.split', 'order.save', 'shift.open'),
    fc.constantFrom('reconciliation_required', 'pending', 'retry', 'acknowledged'),
    fc.constantFrom('insufficient_stock', 'stock_insufficient', 'grant_denied', 'order_conflict', null),
    fc.option(fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER }), { nil: undefined }),
    fc.option(fc.integer({ min: 1, max: 100 }), { nil: undefined }),
    (kind, state, errorCode, occurredAtMs, affected) => {
      const payload = JSON.stringify({ kind, occurredAtMs });
      const error = affected === undefined ? null : `Existencias insuficientes para ${affected} artículos. Registra una compra, traslado o inventario inicial antes de cobrar.`;
      const issue = { state, errorCode, payload, error };
      const rejected = state === 'reconciliation_required';
      const sale = kind === 'sale.charge' || kind === 'sale.split';
      assert.equal(isRetryableInventoryRejection(issue), rejected && sale && (affected !== undefined || errorCode?.includes('stock') === true));
      assert.equal(isRetryableClockAuthorizationRejection(issue), rejected && errorCode === 'grant_denied' && occurredAtMs !== undefined);
    }), propertyOptions());
});
test('AC-007-02 parcial: respuesta perdida conserva pendiente; acuse repetido es terminal', () => {
  let state = transition('pending', operation, { kind: 'transport_failure' });
  assert.equal(state, 'retry');
  state = transition(state, operation, { kind: 'accepted', receipt: { ...operation } });
  assert.equal(state, 'acknowledged');
  assert.equal(transition(state, operation, { kind: 'accepted', receipt: operation }), state);
  assert.equal(transition(state, operation, { kind: 'transport_failure' }), state);
  assert.equal(transition(state, operation, { kind: 'rejected', reason: 'conflict' }), state);
});
test('REQ-007-02: cada campo del acuse debe corresponder, sin limpiar pendientes ajenos', () => {
  const mutations = { operationId: '00000000-0000-4000-8000-000000000002', deviceId: 'other-device',
    branchId: 'other-branch', actorId: 'other-user', sequence: 2, payloadHash: 'b'.repeat(64),
    payloadVersion: 2, version: 2, previousOperationId: '00000000-0000-4000-8000-000000000003' };
  for (const [key, value] of Object.entries(mutations)) {
    assert.equal(transition('pending', operation, { kind: 'accepted', receipt: { ...operation, [key]: value } }), 'pending', key);
  }
  for (const receipt of [null, {}, { ...operation, extra: true }]) {
    assert.equal(transition('retry', operation, { kind: 'accepted', receipt }), 'retry');
  }
});
test('REQ-007-02/04: conflicto y versión incompatible requieren conciliación sin pérdida', () => {
  for (const reason of ['conflict', 'invalid_payload', 'forbidden', 'unsupported_version'] as const) {
    const before = structuredClone(operation);
    assert.equal(transition('pending', operation, { kind: 'rejected', reason }), 'reconciliation_required');
    assert.equal(transition('reconciliation_required', operation, { kind: 'transport_failure' }), 'reconciliation_required');
    assert.deepEqual(operation, before);
  }
});
test('REQ-007-02/04: envoltura versionada y orden causal mínimo, sin aceptar payload opaco', () => {
  assert.equal(isOperation(operation), true);
  for (const invalid of [{ ...operation, payload: {} }, { ...operation, sequence: 0 },
    { ...operation, sequence: 2 }, { ...operation, payloadHash: 'bad' },
    { ...operation, version: 2 }, { ...operation, operationId: 'bad' }]) {
    assert.equal(isOperation(invalid), false);
    assert.throws(() => transition('pending', invalid as Operation, { kind: 'transport_failure' }), /invalid_operation/);
  }
  assert.equal(isOperation({ ...operation, sequence: 2, previousOperationId: operation.operationId }), false);
  assert.equal(isOperation({ ...operation, sequence: 2, previousOperationId: '00000000-0000-4000-8000-000000000002' }), true);
});
test('AC-012-06: conciliación reencadena sin cambiar identidad ni contenido', () => {
  const second: Operation = { ...operation, operationId: '00000000-0000-4000-8000-000000000002',
    sequence: 2, previousOperationId: operation.operationId, payloadHash: 'b'.repeat(64), payloadVersion: 2 };
  const before = structuredClone([operation, second]);
  const rebased = rebaseOperations([operation, second], {
    sequence: 7, operationId: '00000000-0000-4000-8000-000000000099',
  });
  assert.deepEqual(rebased.map(({ sequence, previousOperationId }) => ({ sequence, previousOperationId })), [
    { sequence: 8, previousOperationId: '00000000-0000-4000-8000-000000000099' },
    { sequence: 9, previousOperationId: operation.operationId },
  ]);
  for (const [index, value] of rebased.entries()) {
    assert.equal(value.operationId, before[index]!.operationId);
    assert.equal(value.payloadHash, before[index]!.payloadHash);
    assert.equal(value.payloadVersion, before[index]!.payloadVersion);
    assert.equal(isOperation(value), true);
  }
  assert.deepEqual([operation, second], before);
  assert.throws(() => rebaseOperations([operation], { sequence: 1, operationId: null }), /invalid_sync_cursor/);
});
test('AC-012-07: solo el rechazo histórico de inventario de una venta puede reintentarse', () => {
  const issue = { state: 'reconciliation_required' as const, errorCode: null,
    error: 'Existencias insuficientes para 5 artículos. Registra una compra, traslado o inventario inicial antes de cobrar.',
    payload: JSON.stringify({ kind: 'sale.split', orderId: 'order-test' }) };
  assert.equal(isRetryableInventoryRejection(issue), true);
  assert.equal(isRetryableInventoryRejection({ ...issue, error: null, errorCode: 'insufficient_stock' }), true);
  assert.equal(isRetryableInventoryRejection({ ...issue, error: null, errorCode: 'stock_insufficient', payload: JSON.stringify({ kind: 'sale.charge' }) }), true);
  assert.equal(isRetryableInventoryRejection({ ...issue, payload: JSON.stringify({ kind: 'order.save' }) }), false);
  assert.equal(isRetryableInventoryRejection({ ...issue, error: 'El pedido cambió.', errorCode: 'order_conflict' }), false);
  assert.equal(isRetryableInventoryRejection({ ...issue, state: 'retry' }), false);
  assert.equal(isRetryableInventoryRejection({ ...issue, payload: '{' }), false);
});
test('rechazo de autorización por deriva conserva la operación para reintento central', () => {
  const issue = { state: 'reconciliation_required' as const, errorCode: 'grant_denied',
    error: 'Operación fuera de la autorización.', payload: JSON.stringify({ kind: 'order.save', occurredAtMs: 1_800_000_000_000 }) };
  assert.equal(isRetryableClockAuthorizationRejection(issue), true);
  assert.equal(isRetryableClockAuthorizationRejection({ ...issue, errorCode: 'scope_denied' }), false);
  assert.equal(isRetryableClockAuthorizationRejection({ ...issue, payload: JSON.stringify({ kind: 'order.save' }) }), false);
  assert.equal(isRetryableClockAuthorizationRejection({ ...issue, state: 'retry' }), false);
});
