// Informes → Ventas por producto (Leo, 19-12-2026): cada producto del catálogo con las unidades
// vendidas en el período, para ver de un vistazo qué se vende y qué no. Las devoluciones del período
// restan unidades e importe al producto de la línea devuelta.
import { decimal, formatted } from './catalog.ts';

export type CatalogProduct = { id: string; name: string; reference: string; category: string; archived: boolean };
type Line = { id?: string; productId?: string; name?: string; quantity?: string; amount?: string; paidAmount?: string };
export type ProductSale = { id: string; occurredAt: string | null; lines?: Line[] };
export type ProductRefund = { lines?: { lineId?: string; quantity?: string; amount?: string }[] | undefined; saleLines?: Line[] | undefined };
export type ProductStatus = 'sold' | 'unsold';
export type ProductSalesRow = {
  id: string; name: string; reference: string; category: string; status: 'Con ventas' | 'Sin ventas';
  units: string; soldUnits: string; refundedUnits: string; amount: string; saleCount: number; lastSoldAt: string | null;
};
export type ProductSalesSummary = { products: number; sold: number; unsold: number; listed: number; units: string; amount: string };

const signed = (text: string) => text.startsWith('-') ? -value(text.slice(1)) : value(text);
const value = (text: unknown) => typeof text === 'string' && /^(0|[1-9][0-9]{0,23})(\.[0-9]{1,6})?$/.test(text) ? decimal(text) : 0n;
const collator = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });

export function summarizeProductSales(catalog: CatalogProduct[], sales: ProductSale[], refunds: ProductRefund[],
  filters: { productId?: string | null; status?: ProductStatus | null } = {}) {
  type Entry = { sold: bigint; refunded: bigint; amount: bigint; sales: Set<string>; last: string | null; name: string };
  const entries = new Map<string, Entry>();
  const entry = (productId: string, name: string) => {
    let found = entries.get(productId);
    if (!found) { found = { sold: 0n, refunded: 0n, amount: 0n, sales: new Set(), last: null, name }; entries.set(productId, found); }
    return found;
  };
  for (const sale of sales) for (const line of sale.lines ?? []) {
    if (!line.productId) continue;
    const target = entry(line.productId, line.name ?? '');
    target.sold += value(line.quantity); target.amount += value(line.paidAmount ?? line.amount); target.sales.add(sale.id);
    if (sale.occurredAt && (!target.last || sale.occurredAt > target.last)) target.last = sale.occurredAt;
  }
  for (const refund of refunds) {
    const originals = new Map((refund.saleLines ?? []).map(line => [line.id, line]));
    for (const line of refund.lines ?? []) {
      const original = originals.get(line.lineId);
      if (!original?.productId) continue;
      const target = entry(original.productId, original.name ?? '');
      target.refunded += value(line.quantity); target.amount -= value(line.amount);
    }
  }
  const known = new Map(catalog.map(product => [product.id, product]));
  // Productos archivados o que ya no están en el catálogo solo aparecen si se movieron en el período.
  const products: CatalogProduct[] = [...catalog.filter(product => !product.archived || entries.has(product.id)),
    ...[...entries].filter(([id]) => !known.has(id)).map(([id, data]) => ({ id, name: data.name || 'Producto sin nombre registrado', reference: '', category: '', archived: true }))];
  const rows: ProductSalesRow[] = products.filter(product => !filters.productId || product.id === filters.productId).map(product => {
    const data = entries.get(product.id);
    const units = data ? data.sold - data.refunded : 0n;
    return { id: product.id, name: product.name, reference: product.reference, category: product.category,
      status: units > 0n ? 'Con ventas' : 'Sin ventas', units: formatted(units), soldUnits: formatted(data?.sold ?? 0n),
      refundedUnits: formatted(data?.refunded ?? 0n), amount: formatted(data?.amount ?? 0n), saleCount: data?.sales.size ?? 0, lastSoldAt: data?.last ?? null };
  });
  // Lo más vendido primero (unidades, luego importe); lo que no se vendió al final, por nombre.
  rows.sort((a, b) => {
    const ua = signed(a.units), ub = signed(b.units), aa = signed(a.amount), ab = signed(b.amount);
    if (ua !== ub) return ua < ub ? 1 : -1;
    if (aa !== ab) return aa < ab ? 1 : -1;
    return collator.compare(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
  const sold = rows.filter(row => row.status === 'Con ventas');
  const listed = filters.status === 'sold' ? sold : filters.status === 'unsold' ? rows.filter(row => row.status === 'Sin ventas') : rows;
  const sum = (key: 'units' | 'amount') => formatted(rows.reduce((total, row) => total + signed(row[key]), 0n));
  const summary: ProductSalesSummary = { products: rows.length, sold: sold.length, unsold: rows.length - sold.length, listed: listed.length, units: sum('units'), amount: sum('amount') };
  return { items: listed, summary, totals: { units: summary.units, amount: summary.amount } };
}
