import type { Snapshot } from '../../src/pos-domain.ts';

// Cada venta o compra cambia el inventario y el servidor entrega un catálogo nuevo (~400 KB).
// Guardarlos todos hacía crecer el estado cifrado de la Caja hasta trabarla ("Procesando...").
// Solo hacen falta el catálogo vigente y los que todavía referencian pedidos abiertos
// u operaciones pendientes de enviar.
export function retainedSnapshots(data: {
  snapshots: Snapshot[]; snapshotId: string | null;
  orders: Record<string, { order: { closed?: boolean; snapshotId: string; lines: { snapshotId: string }[] } }>;
  outbox: unknown[]; staged: unknown;
}): Snapshot[] {
  const keep = new Set<string>();
  if (data.snapshotId) keep.add(data.snapshotId);
  for (const { order } of Object.values(data.orders)) {
    if (order.closed) continue;
    keep.add(order.snapshotId);
    for (const line of order.lines) keep.add(line.snapshotId);
  }
  // Las operaciones pendientes guardan el pedido serializado: se conserva todo id que aparezca completo en ellas.
  if (data.outbox.length || data.staged)
    for (const token of JSON.stringify([data.outbox, data.staged]).split(/[^A-Za-z0-9_-]+/)) keep.add(token);
  return data.snapshots.filter(s => keep.has(s.id));
}
