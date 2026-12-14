// Informes → Ventas: resumen de todo el período filtrado (no solo de la página que se ve).
// Los medios de pago son los finales: las ventas con medio corregido ya llegan con la corrección aplicada.
import { decimal, formatted } from './catalog.ts';

type Payment = { method?: string; applied?: string; received?: string };
type Line = { name?: string; presentation?: string; quantity?: string; amount?: string; paidAmount?: string };
export type SalesSummaryInput = {
  kind: string; occurredAt?: string | null; total?: unknown;
  payments?: Payment[]; lines?: Line[]; paymentCorrections?: unknown[];
};
export type SalesSummary = {
  sales: number; refunds: number; corrected: number;
  collected: string; refunded: string; net: string; averageTicket: string;
  byMethod: { method: string; amount: string; count: number }[];
  topProducts: { name: string; quantity: string; amount: string }[];
  byDay: { day: string; sales: number; net: string }[];
};

const amount = (value: unknown) => typeof value === 'string' && /^(0|[1-9][0-9]{0,23})(\.[0-9]{1,6})?$/.test(value) ? decimal(value) : 0n;
const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' });
// Nombre del producto para leer de un vistazo: la presentación solo se agrega si el nombre no la dice ya
// ("Nukak 12 onz" no repite "12 oz") y si dice algo ("1 unidad" no aporta).
const unitWords = (value: string) => value.toLocaleLowerCase('es').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\b(onzas?|onz)\b/g, 'oz').replace(/\s+/g, ' ').trim();
export function productLabel(line: { name?: string; presentation?: string }) {
  const name = line.name?.trim() || 'Producto sin nombre registrado';
  const presentation = line.presentation?.trim();
  if (!presentation || /^(1\s*)?(unidad|und|unit)$/i.test(unitWords(presentation))) return name;
  return unitWords(name).endsWith(unitWords(presentation)) ? name : `${name} · ${presentation}`;
}
const productName = productLabel;

export function summarizeSales(items: SalesSummaryInput[], topLimit = 8): SalesSummary {
  let sales = 0, refunds = 0, corrected = 0, collected = 0n, refunded = 0n;
  const methods = new Map<string, { amount: bigint; count: number }>();
  const products = new Map<string, { quantity: bigint; amount: bigint }>();
  const days = new Map<string, { sales: number; net: bigint }>();
  for (const item of items) {
    const refund = item.kind === 'refund';
    const total = amount(item.total);
    if (refund) { refunds++; refunded += total; } else { sales++; collected += total; }
    if (!refund && item.paymentCorrections?.length) corrected++;
    const seen = new Set<string>();
    for (const payment of item.payments ?? []) {
      if (!payment.method) continue;
      const value = amount(refund ? payment.received : payment.applied);
      if (value === 0n) continue;
      const entry = methods.get(payment.method) ?? { amount: 0n, count: 0 };
      entry.amount += refund ? -value : value;
      if (!refund && !seen.has(payment.method)) { entry.count++; seen.add(payment.method); }
      methods.set(payment.method, entry);
    }
    for (const line of item.lines ?? []) {
      const key = productName(line);
      const entry = products.get(key) ?? { quantity: 0n, amount: 0n };
      const quantity = amount(line.quantity), value = amount(refund ? line.amount : line.paidAmount ?? line.amount);
      entry.quantity += refund ? -quantity : quantity; entry.amount += refund ? -value : value;
      products.set(key, entry);
    }
    const occurred = item.occurredAt ? Date.parse(item.occurredAt) : NaN;
    if (Number.isFinite(occurred)) {
      const key = dayFormat.format(occurred);
      const entry = days.get(key) ?? { sales: 0, net: 0n };
      if (!refund) entry.sales++;
      entry.net += refund ? -total : total;
      days.set(key, entry);
    }
  }
  return {
    sales, refunds, corrected,
    collected: formatted(collected), refunded: formatted(refunded), net: formatted(collected - refunded),
    averageTicket: sales ? formatted(collected / BigInt(sales) / 1_000_000n * 1_000_000n) : '0',
    byMethod: [...methods].filter(([, v]) => v.amount !== 0n).sort((a, b) => a[1].amount === b[1].amount ? a[0].localeCompare(b[0]) : a[1].amount < b[1].amount ? 1 : -1)
      .map(([method, v]) => ({ method, amount: formatted(v.amount), count: v.count })),
    topProducts: [...products].filter(([, v]) => v.quantity > 0n).sort((a, b) => a[1].amount === b[1].amount ? a[0].localeCompare(b[0], 'es') : a[1].amount < b[1].amount ? 1 : -1)
      .slice(0, topLimit).map(([name, v]) => ({ name, quantity: formatted(v.quantity), amount: formatted(v.amount) })),
    byDay: [...days].sort((a, b) => b[0].localeCompare(a[0])).map(([day, v]) => ({ day, sales: v.sales, net: formatted(v.net) })),
  };
}
