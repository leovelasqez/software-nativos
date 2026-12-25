import { decimal, formatted } from '../src/catalog.ts';
import { paymentTotals } from '../src/orders-domain.ts';
import type { OrderV2 } from '../src/orders-domain.ts';
import type { Payment, Snapshot } from '../src/pos-domain.ts';

export const methods = { cash: 'Efectivo', card: 'Tarjeta', transfer: 'Transferencia', breb: 'Bre-B', daviplata: 'Daviplata', nequi: 'Nequi' };

export const normalizeSearch = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('es');
export function matchesSearch(value: string, query: string) {
  const normalized = normalizeSearch(value);
  return normalizeSearch(query).split(' ').every(word => normalized.includes(word));
}

// Derived UI state uses the same decimal precision and validation as the sale.
export function paymentPreview(total: string, payments: Payment[]) {
  const due = decimal(total);
  let received: bigint;
  try { received = payments.reduce((sum, payment) => sum + decimal(payment.received), 0n); }
  catch { return { received: null, missing: null, change: null, error: 'Revisa los importes: usa números positivos con punto decimal, sin separadores de miles.' }; }
  let change: string | null = null;
  let error = '';
  try { change = paymentTotals(total, payments).change; }
  catch (e) { error = (e as Error).message; }
  return { received: formatted(received), missing: formatted(due > received ? due - received : 0n), change, error };
}

export function exactPayment(total: string, payments: Payment[], index: number): Payment[] {
  const other = payments.reduce((sum, p, i) => i === index ? sum : sum + decimal(p.received), 0n);
  const remaining = decimal(total) - other;
  if (remaining < 0n) throw new Error('Los otros pagos ya superan el total. Corrígelos antes de completar este medio.');
  return payments.map((p, i) => i === index ? { ...p, received: formatted(remaining) } : p);
}

/** Billetes con que suelen pagar en efectivo: hasta tres valores redondos mayores que el total (COP). */
export function cashSuggestions(total: string, limit = 3): string[] {
  const due = decimal(total);
  if (due <= 0n) return [];
  const out: bigint[] = [];
  for (const bill of [5000n, 10000n, 20000n, 50000n, 100000n].map(b => decimal(String(b)))) {
    const rounded = ((due + bill - 1n) / bill) * bill;
    if (rounded > due && !out.includes(rounded)) out.push(rounded);
  }
  return out.sort((a, b) => (a < b ? -1 : 1)).slice(0, limit).map(formatted);
}

export function checkoutSellers(snapshot: Snapshot | null, lastSellerId: string | null) {
  const sellers = snapshot?.sellers?.filter(seller => seller.active && seller.branchIds.includes(snapshot.branchId)) ?? [];
  const preferred = sellers.find(seller => seller.id === lastSellerId) ?? (sellers.length === 1 ? sellers[0] : undefined);
  return { sellers, preferred };
}

export function fullOrderSelection(order: OrderV2) {
  return order.lines.map(line => ({ lineId: line.id, quantity: line.quantity }));
}

// En Colombia el punto separa miles: "50.000" son cincuenta mil pesos, no cincuenta.
// Convierte miles con punto (o coma) y decimales con coma al formato que valida el servidor.
// Lo que no encaja con un formato de pesos se deja igual para que la validación lo rechace.
export function normalizeCop(value: string) {
  const text = value.trim().replace(/\s/g, '');
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(text)) return text.replace(/\./g, '').replace(',', '.');
  if (/^\d{1,3}(,\d{3})+$/.test(text)) return text.replace(/,/g, '');
  if (/^\d+,\d{1,2}$/.test(text)) return text.replace(',', '.');
  return value;
}

// Campos de dinero: muestra separadores de miles mientras se escribe (1.000.000)
// para que un cero de más se note antes de guardar. El punto siempre es separador
// de miles y la coma separa hasta dos decimales; normalizeCop lo vuelve número.
export function formatCopInput(value: string) {
  const text = value.replace(/[^\d,]/g, '');
  const comma = text.indexOf(',');
  const integer = (comma < 0 ? text : text.slice(0, comma)).replace(/^0+(?=\d)/, '');
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return comma < 0 ? grouped : `${grouped || '0'},${text.slice(comma + 1).replace(/,/g, '').slice(0, 2)}`;
}
// Valor inicial que llega del servidor ("14000.000000") en el mismo formato del campo.
export function copFieldValue(value: string | undefined) {
  if (!value || !/^\d+(\.\d+)?$/.test(value)) return value ?? '';
  const [integer, fraction = ''] = value.split('.');
  const decimals = fraction.replace(/0+$/, '');
  return formatCopInput(decimals ? `${integer},${decimals}` : integer!);
}

const names = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });
/** Orden del catálogo de Caja: por categoría y nombre, con 12 onzas antes de 16. */
export function sortProducts<P extends { category: string; name: string; presentation: string }>(products: P[]): P[] {
  return [...products].sort((a, b) => names.compare(a.category || 'Sin categoría', b.category || 'Sin categoría') || names.compare(a.name, b.name) || names.compare(a.presentation, b.presentation));
}

// Tocar otra vez un producto sin opciones suma una unidad a su línea en lugar de abrir otra,
// siempre que la línea siga intacta: sin enviar a preparación, sin notas, sin descuento.
export function addProductLine<L extends { productId: string; snapshotId: string; quantity: string; optionIds: string[]; notes: string; discount: { value: string }; sentQuantity: string }>(lines: L[], next: L): L[] {
  const index = lines.findIndex(line => line.productId === next.productId && line.snapshotId === next.snapshotId && !line.optionIds.length && !next.optionIds.length
    && !line.notes && decimal(line.discount.value || '0') === 0n && decimal(line.sentQuantity || '0') === 0n);
  if (index < 0) return [...lines, next];
  return lines.map((line, i) => i === index ? { ...line, quantity: formatted(decimal(line.quantity) + decimal(next.quantity)) } : line);
}

/** Aviso de puntos pendientes: solo nombra las cantidades distintas de cero. */
export function pendingPointsText(earned: number, reversed: number, restored = 0): string {
  const count = (n: number, one: string, many: string) => n ? `${n} ${n === 1 ? one : many}` : '';
  const parts = [count(earned, 'punto ganado', 'puntos ganados'), count(restored, 'punto a restituir', 'puntos a restituir'), count(reversed, 'punto a revertir', 'puntos a revertir')].filter(Boolean);
  return parts.length ? `Pendiente de sincronizar: ${parts.join(' y ')}.` : 'Hay puntos pendientes de sincronizar.';
}

/** Si el cajero no ha tocado el pago (un solo medio con el total anterior o 0), sigue al total nuevo, p. ej. tras un canje. */
export function followTotal<P extends { method: string; received: string }>(payments: P[], before: string | undefined, next: string): P[] {
  if (payments.length !== 1) return payments;
  const current = normalizeCop(payments[0]!.received);
  if (current === next || (current !== '0' && current !== '' && (before === undefined || Number(current) !== Number(before)))) return payments;
  return [{ ...payments[0]!, received: next }];
}
