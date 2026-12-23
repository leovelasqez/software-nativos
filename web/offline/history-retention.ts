import type { BrowserData } from './engine.ts';

// La Caja cifra y guarda su estado completo en cada operación y en cada consulta (15 s). Cada venta quedaba hasta en
// cuatro copias (venta, evento, respuesta y turno compartido) y ninguna se retiraba: guardar costaba más cada día.
// El servidor conserva todo; aquí queda lo que la Caja muestra (50 ventas y 50 eventos), lo que necesita el turno
// abierto o el último cierre, y un margen amplio.
export const KEPT = { sales: 200, events: 50, commands: 200, grants: 20, closedShifts: 5 };
/** Días que cada Caja muestra sus cierres y devoluciones (decisión del dueño, 23-12-2026). El servidor los conserva todos. */
export const VISIBLE_HISTORY_DAYS = 90;
const last = <T>(rows: Record<string, T>, count: number): Record<string, T> => Object.fromEntries(Object.entries(rows).slice(-count));

/** Retira historia ya sincronizada que nada consulta. Con operaciones pendientes no toca nada. */
export function pruneHistory(data: BrowserData) {
  if (data.outbox.length || data.staged) return;
  const snapshot = data.snapshots.find(s => s.id === data.snapshotId);
  // Las existencias descargadas ya incluyen estos movimientos.
  if (snapshot) data.stock = data.stock.filter(m => m.sequence > snapshot.serverSequence);
  // Una autorización guardada solo sirve para enviar la operación que la cita: sin pendientes sobran, salvo el margen.
  data.grants = last(data.grants, KEPT.grants);
  data.commands = last(data.commands, KEPT.commands);

  // La antigüedad se mide con la última hora confirmada por el servidor: un reloj local adelantado no retira nada.
  const oldest = data.high - VISIBLE_HISTORY_DAYS * 86_400_000, lastClosed = data.shifts.filter(s => s.closedAtMs !== null).at(-1);
  const expired = new Set(data.shifts.filter(s => s.closedAtMs !== null && s.closedAtMs < oldest && s !== lastClosed).map(s => s.id));
  if (expired.size) {
    data.shifts = data.shifts.filter(s => !expired.has(s.id));
    if (data.shiftReceipts) data.shiftReceipts = Object.fromEntries(Object.entries(data.shiftReceipts).filter(([id]) => !expired.has(id)));
  }

  const closed = data.shifts.filter(s => s.closedAtMs !== null);
  // Turnos cuyo detalle todavía se consulta: abiertos, último cierre y cierres sin comprobante guardado.
  const active = new Set(data.shifts.filter(s => s.closedAtMs === null || s === closed.at(-1) || !data.shiftReceipts?.[s.id]).map(s => s.id));
  const shared = Object.values(data.sharedShifts ?? {});
  const needed = new Set([
    ...data.events.filter(e => active.has(e.event.shiftId ?? '')).flatMap(e => e.result.sale?.id ?? []),
    ...shared.filter(s => active.has(s.shift.id)).flatMap(s => s.sales.map(sale => sale.id)),
  ]);
  const recentSales = data.sales.length - KEPT.sales;
  data.sales = data.sales.filter((sale, index) => index >= recentSales || needed.has(sale.id));

  const kept = new Set(data.sales.map(s => s.id));
  // Una devolución limita lo que aún se puede devolver de su venta: se queda mientras la venta siga aquí.
  data.refunds = data.refunds.filter(r => r.occurredAtMs >= oldest || kept.has(r.saleId));
  const perActor = new Map<string, number>(), events: BrowserData['events'] = [];
  for (const entry of [...data.events].reverse()) {
    const position = (perActor.get(entry.actorId) ?? 0) + 1; perActor.set(entry.actorId, position);
    // Las correcciones de medio de pago cambian cómo se muestra su venta.
    const correction = 'correction' in entry.result ? entry.result.correction : null;
    if (position <= KEPT.events || active.has(entry.event.shiftId ?? '') || correction && kept.has(correction.saleId)) events.push(entry);
  }
  data.events = events.reverse();

  if (data.sharedShifts) {
    const recentShifts = new Set(shared.filter(s => s.shift.closedAtMs !== null).sort((a, b) => b.shift.closedAtMs! - a.shift.closedAtMs!).slice(0, KEPT.closedShifts).map(s => s.shift.id));
    data.sharedShifts = Object.fromEntries(shared.filter(s => active.has(s.shift.id) || recentShifts.has(s.shift.id) || s.sales.some(sale => kept.has(sale.id))).map(s => [s.shift.id, s]));
  }
}
