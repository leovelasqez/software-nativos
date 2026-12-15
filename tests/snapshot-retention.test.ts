import test from 'node:test';
import assert from 'node:assert/strict';
import { retainedSnapshots } from '../web/offline/snapshot-retention.ts';
import type { Snapshot } from '../src/pos-domain.ts';

const snap = (id: string) => ({ id, createdAtMs: 1, branchId: 'centro', deviceId: 'centro-caja', warehouseId: 'centro-venta', serverSequence: 0, products: [], recipes: [], stock: [] }) as Snapshot;
const order = (snapshotId: string, lines: string[], closed = false) => ({ order: { closed, snapshotId, lines: lines.map(snapshotId => ({ snapshotId })) } });

// UAT-1512-01: la Caja de Centro se trababa en "Procesando..." porque guardaba una copia del catálogo
// por cada cambio de inventario y nunca las borraba.
test('UAT-1512-01 — la Caja conserva solo el catálogo vigente y los que usan pedidos abiertos o pendientes', () => {
  const snapshots = Array.from({ length: 200 }, (_, i) => snap(`s${i}`));
  const kept = retainedSnapshots({
    snapshots, snapshotId: 's199',
    orders: { a: order('s10', ['s10', 's150']), b: order('s20', ['s20'], true) },
    outbox: [{ payload: JSON.stringify({ kind: 'order.save', order: { snapshotId: 's30', lines: [{ snapshotId: 's31' }] } }) }],
    staged: null,
  }).map(s => s.id).sort();
  assert.deepEqual(kept, ['s10', 's150', 's199', 's30', 's31']);
});

test('UAT-1512-01 — sin pedidos ni pendientes queda un solo catálogo', () => {
  const kept = retainedSnapshots({ snapshots: [snap('old'), snap('new')], snapshotId: 'new', orders: {}, outbox: [], staged: null });
  assert.deepEqual(kept.map(s => s.id), ['new']);
});
