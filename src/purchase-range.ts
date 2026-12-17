// Periodo de "Compras registradas" (Compras y proveedores). Fechas en hora de Colombia, YYYY-MM-DD.
// Leo (17-12-2026): ver las compras y los gastos de un día (hoy, ayer o fechas elegidas) con su detalle.
export type PurchaseRange = 'today' | 'yesterday' | 'month' | 'previous' | 'all' | 'custom';

export const PURCHASE_RANGES: { id: PurchaseRange; label: string }[] = [
  { id: 'today', label: 'Hoy' }, { id: 'yesterday', label: 'Ayer' }, { id: 'month', label: 'Este mes' },
  { id: 'previous', label: 'Mes anterior' }, { id: 'all', label: 'Todo' }, { id: 'custom', label: 'Fechas' },
];

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Día anterior a `day` ("2026-12-01" → "2026-11-30"), sin depender de la zona del equipo. */
export function previousDay(day: string) {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

/** Mes anterior a `month` ("2026-01" → "2025-12"). */
export function previousMonth(month: string) {
  const [year, m] = month.split('-').map(Number) as [number, number];
  return m === 1 ? `${year - 1}-12` : `${year}-${String(m - 1).padStart(2, '0')}`;
}

/** Fechas inclusivas del periodo; null = sin límite. En "Fechas" un extremo vacío no limita. */
export function purchaseRangeBounds(range: PurchaseRange, today: string, custom: { from: string; to: string } = { from: '', to: '' }) {
  const month = today.slice(0, 7);
  switch (range) {
    case 'today': return { from: today, to: today };
    case 'yesterday': { const day = previousDay(today); return { from: day, to: day }; }
    case 'month': return { from: `${month}-01`, to: `${month}-31` };
    case 'previous': { const prev = previousMonth(month); return { from: `${prev}-01`, to: `${prev}-31` }; }
    case 'all': return { from: null, to: null };
    case 'custom': {
      let from = DAY.test(custom.from) ? custom.from : null; let to = DAY.test(custom.to) ? custom.to : null;
      if (from && to && from > to) [from, to] = [to, from];
      return { from, to };
    }
  }
}

export function inPurchaseRange(day: string, bounds: { from: string | null; to: string | null }) {
  return (!bounds.from || day >= bounds.from) && (!bounds.to || day <= bounds.to);
}

/** Texto corto para el total y el aviso de "sin resultados". */
export function purchaseRangeText(range: PurchaseRange) {
  return { today: 'hoy', yesterday: 'ayer', month: 'este mes', previous: 'el mes anterior', all: '', custom: 'en esas fechas' }[range];
}
