import { decimal, formatted } from './catalog.ts';
import { checkout } from './orders-domain.ts';
import type { Adjustment, OrderV2 } from './orders-domain.ts';
import type { Snapshot } from './pos-domain.ts';

/** Propina que la precuenta sugiere al abrirse (Leo, 20-12-2026). El cajero la puede cambiar o quitar. */
export const SUGGESTED_TIP: Adjustment = { kind: 'percent', value: '10' };

/**
 * Precuenta: lo que se cobraría hoy por todo el pedido, sin registrar nada.
 * Usa el mismo cálculo del cobro (checkout), así que el total con propina coincide
 * con el cobro completo del pedido con esa misma propina.
 */
export function preBill(order: OrderV2, snapshots: Snapshot[], tip: Adjustment) {
  const selection = order.lines.map(line => ({ lineId: line.id, quantity: line.quantity }));
  const base = checkout(order, selection, snapshots, { kind: 'amount', value: '0' }, order.shipping).sale;
  const withTip = checkout(order, selection, snapshots, tip, order.shipping).sale;
  return {
    lines: base.lines.map(line => ({ name: line.name, quantity: line.quantity, options: line.options, notes: line.notes, discount: line.discount, amount: line.amount })),
    products: base.products,
    discount: base.discount,
    shipping: base.shipping,
    /** Total a pagar sin propina, redondeado al peso igual que el cobro. */
    total: base.total,
    tip: withTip.tip,
    totalWithTip: withTip.total,
    hasTip: decimal(withTip.tip) > 0n,
    rounding: formatted(decimal(withTip.total) - decimal(withTip.subtotal))
  };
}
