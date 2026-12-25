// Resúmenes de los informes de Administración (todo el período filtrado, no solo la página que se ve).
import { decimal, formatted } from './catalog.ts';

const amount = (value: unknown) => {
  if (typeof value !== 'string') return 0n;
  const negative = value.startsWith('-'); const digits = negative ? value.slice(1) : value;
  if (!/^(0|[1-9][0-9]{0,23})(\.[0-9]{1,6})?$/.test(digits)) return 0n;
  return negative ? -decimal(digits) : decimal(digits);
};
const byAmount = <T extends { amount: bigint }>(a: [string, T], b: [string, T]) => a[1].amount === b[1].amount ? a[0].localeCompare(b[0], 'es') : a[1].amount < b[1].amount ? 1 : -1;

// Compras guardadas con el nombre en español (antes de los códigos) cuentan como el mismo medio.
const purchaseMethod: Record<string, string> = { efectivo: 'cash', tarjeta: 'card', transferencia: 'transfer', otro: 'other' };
export const normalPurchaseMethod = (value: string) => purchaseMethod[value.toLocaleLowerCase('es')] ?? value;

export function summarizePurchases(items: { supplier?: string; paymentMethod?: string; paidAmount?: string; paymentStatus?: string }[], topLimit = 8) {
  let paid = 0n, pending = 0;
  const methods = new Map<string, { amount: bigint; count: number }>();
  const suppliers = new Map<string, { amount: bigint; count: number }>();
  for (const item of items) {
    const value = amount(item.paidAmount); paid += value;
    if (item.paymentStatus === 'pending') pending++;
    const method = normalPurchaseMethod(item.paymentMethod ?? 'other');
    const m = methods.get(method) ?? { amount: 0n, count: 0 }; m.amount += value; m.count++; methods.set(method, m);
    const name = item.supplier?.trim() || 'Proveedor sin nombre';
    const s = suppliers.get(name) ?? { amount: 0n, count: 0 }; s.amount += value; s.count++; suppliers.set(name, s);
  }
  return {
    purchases: items.length, paid: formatted(paid), pending,
    byMethod: [...methods].sort(byAmount).map(([method, v]) => ({ method, amount: formatted(v.amount), count: v.count })),
    bySupplier: [...suppliers].sort(byAmount).slice(0, topLimit).map(([supplier, v]) => ({ supplier, amount: formatted(v.amount), count: v.count })),
    suppliers: suppliers.size,
  };
}

export function inventoryStatus(item: { quantity?: string; minimum?: string | null }) {
  const quantity = amount(item.quantity);
  if (quantity < 0n) return 'negative';
  if (item.minimum === null || item.minimum === undefined) return 'no-minimum';
  // Igual que Resumen, Inventario y el aviso de WhatsApp: llegar al mínimo ya es una alerta.
  return quantity <= amount(item.minimum) ? 'low' : 'ok';
}
const statusRank: Record<string, number> = { negative: 0, low: 1, ok: 2, 'no-minimum': 3 };
export function sortInventory<T extends { warehouse?: string; name?: string; id: string; quantity?: string; minimum?: string | null }>(items: T[]) {
  const collator = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });
  return [...items].sort((a, b) => statusRank[inventoryStatus(a)]! - statusRank[inventoryStatus(b)]!
    || collator.compare(a.warehouse ?? '', b.warehouse ?? '') || collator.compare(a.name ?? '', b.name ?? '') || a.id.localeCompare(b.id));
}
export function summarizeInventory(items: { quantity?: string; minimum?: string | null }[]) {
  const counts = { items: items.length, negative: 0, low: 0, ok: 0, noMinimum: 0 };
  for (const item of items) {
    const status = inventoryStatus(item);
    if (status === 'negative') counts.negative++; else if (status === 'low') counts.low++; else if (status === 'ok') counts.ok++; else counts.noMinimum++;
  }
  return counts;
}

export function summarizeWaste(items: { itemId?: string; item?: string; unit?: string; kind?: string; quantity?: string }[], topLimit = 8) {
  let waste = 0, consumption = 0;
  const byItem = new Map<string, { item: string; unit: string; amount: bigint; count: number }>();
  for (const entry of items) {
    if (entry.kind === 'waste') waste++; else consumption++;
    const key = entry.itemId ?? entry.item ?? '';
    const found = byItem.get(key) ?? { item: entry.item ?? 'Artículo', unit: entry.unit ?? '', amount: 0n, count: 0 };
    // Las salidas se guardan negativas: se muestran como cantidad que salió.
    const value = amount(entry.quantity); found.amount += value < 0n ? -value : value; found.count++;
    byItem.set(key, found);
  }
  return {
    records: items.length, waste, consumption,
    byItem: [...byItem.values()].sort((a, b) => b.count - a.count || a.item.localeCompare(b.item, 'es')).slice(0, topLimit)
      .map(v => ({ item: v.item, unit: v.unit, quantity: formatted(v.amount), count: v.count })),
  };
}

export function summarizeLoyalty(items: { customerId?: string; kind?: string; earned?: string; redeemed?: string; earnedReversed?: string; redeemedRestored?: string; delta?: string }[]) {
  let earned = 0n, redeemed = 0n, net = 0n;
  const customers = new Set<string>();
  for (const item of items) {
    if (item.customerId) customers.add(item.customerId);
    earned += amount(item.earned) - amount(item.earnedReversed);
    redeemed += amount(item.redeemed) - amount(item.redeemedRestored);
    net += amount(item.delta);
  }
  return { movements: items.length, customers: customers.size, earned: formatted(earned), redeemed: formatted(redeemed), net: formatted(net) };
}
