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

// Una venta abierta puede apuntar a un catálogo que este equipo ya no conserva. Su id solo sirve aquí para
// conocer la bodega (precios y recetas salen del catálogo de cada línea) y el servidor guarda el original:
// se responde con la bodega vigente de la misma caja para que se pueda cobrar o cancelar.
export function withOrderWarehouses(data: {
  snapshots: Snapshot[]; snapshotId: string | null;
  orders: Record<string, { order: { closed?: boolean; snapshotId: string } }>;
}): Snapshot[] {
  const current = data.snapshots.find(s => s.id === data.snapshotId);
  if (!current) return data.snapshots;
  const known = new Set(data.snapshots.map(s => s.id));
  const missing = new Set(Object.values(data.orders)
    .filter(({ order }) => !order.closed && !known.has(order.snapshotId)).map(({ order }) => order.snapshotId));
  // Sin productos ni recetas: una línea de un catálogo perdido debe seguir fallando, no tomar otro precio.
  return missing.size ? [...data.snapshots, ...[...missing].map(id => ({ ...current, id, products: [], recipes: [] }))] : data.snapshots;
}
