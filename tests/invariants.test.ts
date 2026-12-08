import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { propertyOptions } from './property-options.ts';
import { checkout, describeLine, emptyLine, refund, splitLine, upgradeOrder } from '../src/orders-domain.ts';
import type { OrderV2, RefundV2, SaleV2 } from '../src/orders-domain.ts';
import { decimal, formatted } from '../src/catalog.ts';
import { buildShiftPreview } from '../src/shift-receipt.ts';
import { defaultActions } from '../src/permissions.ts';
import { authorize } from '../src/authorization.ts';
import { signedDecimal } from '../src/pos-domain.ts';
import type { Payment, Snapshot } from '../src/pos-domain.ts';
import type { Action, Role } from '../src/contracts.ts';

// Invariantes de dominio (docs/invariants.md). Los importes son enteros de micro-pesos;
// los precios de catálogo son pesos enteros y las cantidades admiten milésimas.
const U = 1_000_000n;
const sum = (values: bigint[]) => values.reduce((a, b) => a + b, 0n);
const snapshotWith = (prices: number[], taxes: (string | null)[]): Snapshot => ({ id: 's', createdAtMs: 1, deviceId: 'd', branchId: 'b', warehouseId: 'w', serverSequence: 0, stock: [], recipes: [],
  products: prices.map((price, i) => ({ id: 'p' + i, name: 'P' + i, reference: 'R' + i, type: 'finished' as const, category: 'c', presentation: 'u', unit: 'unit' as const,
    price: String(price), tax: taxes[i] ? { label: 'IVA', rate: taxes[i]!, exempt: false } : null, description: '', version: 1, activeRecipeVersion: null, sellable: true })) });

test('INV-D1 (propiedad): dividir una línea conserva cantidad, descuento, neto e IVA calculable en ambas partes', () => {
  fc.assert(fc.property(fc.integer({ min: 0, max: 500_000 }), fc.constantFrom(null, '19', '5'), fc.integer({ min: 1_000, max: 50_000 }), fc.boolean(), fc.nat(), fc.nat(),
    (price, tax, thousandths, percent, discountSeed, splitSeed) => {
      const snapshot = snapshotWith([price], [tax]); const quantity = BigInt(thousandths) * 1000n;
      const base = emptyLine({ id: 'l', productId: 'p0', snapshotId: 's', quantity: formatted(quantity), optionIds: [] });
      const gross = decimal(describeLine(base, [snapshot]).gross);
      const line = { ...base, discount: percent ? { kind: 'percent' as const, value: String(discountSeed % 101) } : { kind: 'amount' as const, value: formatted(BigInt(discountSeed) % (gross + 1n)) } };
      const whole = describeLine(line, [snapshot]);
      const q = (BigInt(splitSeed) % (quantity / 1000n - 1n || 1n) + 1n) * 1000n; if (q >= quantity) return;
      const { chosen, remaining } = splitLine(line, formatted(q), [snapshot]);
      const a = describeLine(chosen, [snapshot]); const b = describeLine(remaining!, [snapshot]);
      assert.equal(decimal(chosen.quantity) + decimal(remaining!.quantity), quantity);
      assert.equal(decimal(a.discount) + decimal(b.discount), decimal(whole.discount));
      assert.equal(decimal(a.amount) + decimal(b.amount), decimal(whole.amount));
      for (const part of [a, b]) if (part.taxAmount !== null) assert.ok(decimal(part.taxAmount) >= 0n && decimal(part.taxAmount) <= decimal(part.amount));
    }), propertyOptions(2000));
});

const scenario = fc.record({
  prices: fc.array(fc.integer({ min: 1, max: 300_000 }), { minLength: 3, maxLength: 3 }),
  taxes: fc.array(fc.constantFrom(null, '19', '8'), { minLength: 3, maxLength: 3 }),
  lines: fc.array(fc.record({ p: fc.integer({ min: 0, max: 2 }), q: fc.integer({ min: 1, max: 20_000 }), percent: fc.boolean(), d: fc.nat() }), { minLength: 1, maxLength: 4 }),
  shipping: fc.integer({ min: 0, max: 20_000 }),
  splits: fc.array(fc.array(fc.nat(), { minLength: 4, maxLength: 4 }), { minLength: 1, maxLength: 4 }),
  tips: fc.array(fc.tuple(fc.boolean(), fc.integer({ min: 0, max: 30 })), { minLength: 5, maxLength: 5 }),
  pay: fc.array(fc.tuple(fc.nat(), fc.integer({ min: 0, max: 3 })), { minLength: 5, maxLength: 5 }),
  loyalty: fc.option(fc.record({ earnEvery: fc.integer({ min: 1, max: 5000 }), pointValue: fc.integer({ min: 1, max: 50 }), maxPercent: fc.integer({ min: 1, max: 100 }), redeem: fc.nat() })),
  refunds: fc.array(fc.tuple(fc.array(fc.nat(), { minLength: 4, maxLength: 4 }), fc.nat(), fc.boolean()), { maxLength: 4 }),
});

test('INV-D2..D7 (propiedad): cobros divididos y devoluciones conservan cantidades, descuentos, envío, pagos, efectivo y puntos', () => {
  fc.assert(fc.property(scenario, s => {
    const snapshot = snapshotWith(s.prices, s.taxes);
    let order: OrderV2 = { ...upgradeOrder({ id: 'o', revision: 0, snapshotId: 's', lines: [] }), mode: s.shipping ? 'delivery' : 'counter', address: 'Dirección', shipping: String(s.shipping) };
    order.lines = s.lines.map((l, i) => {
      const base = emptyLine({ id: 'l' + i, productId: 'p' + l.p, snapshotId: 's', quantity: formatted(BigInt(l.q) * 1000n), optionIds: [] });
      const gross = decimal(describeLine(base, [snapshot]).gross);
      return { ...base, discount: l.percent ? { kind: 'percent' as const, value: String(l.d % 101) } : { kind: 'amount' as const, value: formatted(BigInt(l.d) % (gross / U + 1n) * U) } };
    });
    const original = order.lines.map(l => describeLine(l, [snapshot]));
    const rule = s.loyalty && { id: 'r', earnEvery: String(s.loyalty.earnEvery), pointValue: String(s.loyalty.pointValue), maxPercent: String(s.loyalty.maxPercent), createdAtMs: 1 };
    const sales: SaleV2[] = [];
    for (let k = 0; !order.closed; k++) {
      const last = k >= s.splits.length - 1;
      const selection = order.lines.map((l, i) => { const left = decimal(l.quantity) / 1000n; return { lineId: l.id, quantity: formatted((last ? left : BigInt(s.splits[k]![i % 4]!) % left + 1n) * 1000n) }; });
      const finishes = order.lines.every((l, i) => decimal(selection[i]!.quantity) === decimal(l.quantity));
      const shipping = finishes ? order.shipping : '0';
      const [percentTip, tipValue] = s.tips[k % 5]!; const tip = percentTip ? { kind: 'percent' as const, value: String(tipValue) } : { kind: 'amount' as const, value: String(tipValue * 100) };
      const products = decimal(checkout(order, selection, [snapshot], tip, shipping).sale.products);
      const loyalty = rule ? { rule, knownBalance: '0', memberSince: 1,
        redeemedPoints: String(BigInt(s.loyalty!.redeem) % (products * BigInt(rule.maxPercent) / 100n / decimal(rule.pointValue) + 1n)) } : undefined;
      const total = decimal(checkout(order, selection, [snapshot], tip, shipping, undefined, loyalty).sale.total);
      const [seed, method] = s.pay[k % 5]!; const digital = BigInt(seed) % (total / U + 1n) * U;
      const payments: Payment[] = method === 0 ? [{ method: 'cash', received: formatted(total + BigInt(seed % 50_000) * U) }]
        : digital === total ? [{ method: 'nequi', received: formatted(total) }] : [{ method: 'card', received: formatted(digital) }, { method: 'cash', received: formatted(total - digital + BigInt(seed % 3) * 1000n * U) }];
      const result = checkout(order, selection, [snapshot], tip, shipping, payments, loyalty); const sale = result.sale;
      // INV-D2: reparto exacto del total en pesos enteros, sin partes negativas.
      assert.equal(decimal(sale.total) % U, 0n);
      assert.equal(sum(sale.lines.map(l => decimal(l.paidAmount))) + decimal(sale.tipPaid) + decimal(sale.shippingPaid), decimal(sale.total));
      assert.ok(sale.lines.every(l => decimal(l.paidAmount) >= 0n));
      // INV-D3: medios aplicados = total; el cambio sale solo del efectivo; efectivo neto = recibido − cambio.
      const cash = sum(payments.filter(p => p.method === 'cash').map(p => decimal(p.received)));
      assert.equal(sum((sale.payments as (Payment & { applied: string })[]).map(p => decimal(p.applied))), decimal(sale.total));
      assert.ok(decimal(sale.change) >= 0n && decimal(sale.change) <= cash);
      assert.equal(decimal(sale.cashApplied), cash - decimal(sale.change));
      if (sale.loyalty) assert.ok(BigInt(sale.loyalty.earnedPoints) >= 0n && decimal(sale.loyalty.redeemedAmount) <= decimal(sale.products));
      sales.push({ ...sale, id: 'sale' + k, orderId: 'o', receiptNumber: 'r' + k, occurredAtMs: k, actorName: 'Prueba', branchId: 'b', deviceId: 'd', customer: rule ? { id: 'c', name: 'C', document: '1', phone: '', email: '', address: '' } : null });
      order = result.order;
    }
    // INV-D4: dividir el cobro conserva cantidades, descuentos, neto de productos y envío del pedido.
    for (const [i, line] of s.lines.entries()) assert.equal(sum(sales.flatMap(x => x.lines).filter(l => l.id === 'l' + i).map(l => decimal(l.quantity))), BigInt(line.q) * 1000n);
    assert.equal(sum(sales.map(x => decimal(x.discount))), sum(original.map(l => decimal(l.discount))));
    assert.equal(sum(sales.map(x => decimal(x.products))), sum(original.map(l => decimal(l.amount))));
    assert.equal(sum(sales.map(x => decimal(x.shipping))), BigInt(s.shipping) * U);
    // INV-D5..D7: devoluciones acumuladas sobre la primera venta.
    const sale = sales[0]!; const previous: RefundV2[] = [];
    for (const [seeds, seed, all] of s.refunds) {
      const returned = (id: string) => sum(previous.flatMap(r => r.lines).filter(l => l.lineId === id).map(l => decimal(l.quantity)));
      const lines = sale.lines.flatMap((l, i) => { const left = (decimal(l.quantity) - returned(l.id)) / 1000n; return left > 0n ? [{ lineId: l.id, quantity: formatted((all ? left : BigInt(seeds[i % 4]!) % left + 1n) * 1000n), recoverable: true }] : []; });
      const tipLeft = decimal(sale.tipPaid) - sum(previous.map(r => decimal(r.tip))); const shipLeft = decimal(sale.shippingPaid) - sum(previous.map(r => decimal(r.shipping)));
      const tip = all ? tipLeft : BigInt(seed) % (tipLeft / U + 1n) * U; const shipping = all ? shipLeft : 0n;
      const event = { kind: 'sale.refund' as const, saleId: sale.id, lines, tip: formatted(tip), shipping: formatted(shipping), payments: [] as Payment[], reason: 'Devolución sintética' };
      let probe: ReturnType<typeof refund>;
      try { probe = refund(sale, previous, event, false); } catch (error) { if (/importe o producto con valor/.test((error as Error).message)) continue; throw error; }
      const r = refund(sale, previous, { ...event, payments: [{ method: 'cash', received: probe.total }] });
      assert.ok(r.lines.every(l => decimal(l.amount) >= 0n));
      assert.equal(signedDecimal(r.cashApplied), -decimal(r.total));
      previous.push({ ...r, id: 'refund' + previous.length, saleId: sale.id, occurredAtMs: 100, actorName: 'Prueba' });
    }
    const refunded = sum(previous.map(r => decimal(r.total)));
    assert.ok(refunded <= decimal(sale.total));
    const complete = sale.lines.every(l => sum(previous.flatMap(r => r.lines).filter(x => x.lineId === l.id).map(x => decimal(x.quantity))) === decimal(l.quantity));
    if (complete && sum(previous.map(r => decimal(r.tip))) === decimal(sale.tipPaid) && sum(previous.map(r => decimal(r.shipping))) === decimal(sale.shippingPaid))
      assert.equal(refunded, decimal(sale.total));
    if (sale.loyalty) {
      const reversed = sum(previous.map(r => BigInt(r.loyalty!.earnedReversed))); const restored = sum(previous.map(r => BigInt(r.loyalty!.redeemedRestored)));
      assert.ok(previous.every(r => BigInt(r.loyalty!.earnedReversed) >= 0n && BigInt(r.loyalty!.redeemedRestored) >= 0n));
      assert.ok(reversed <= BigInt(sale.loyalty.earnedPoints) && restored <= BigInt(sale.loyalty.redeemedPoints));
      if (complete) { assert.equal(reversed, BigInt(sale.loyalty.earnedPoints)); assert.equal(restored, BigInt(sale.loyalty.redeemedPoints)); }
    }
    // INV-10 en Caja: el comprobante del turno muestra como efectivo neto lo mismo que suma el cierre central.
    const preview = buildShiftPreview({ id: 'shift', actorId: 'a', actorName: 'Prueba', openingCash: '0', expected: '0', openedAtMs: 0, closedAtMs: null, counted: null, difference: null },
      'b', 'd', { sales, refunds: previous, cashMovements: [] }, 1);
    assert.equal(signedDecimal(preview.payments.find(p => p.method === 'cash')!.net), sum(sales.map(x => decimal(x.cashApplied))) + sum(previous.map(r => signedDecimal(r.cashApplied))));
  }), propertyOptions(1500));
});

test('INV-D8 (propiedad): solo un dueño puede ejercer costos y ajustes de puntos, cualquiera sea su lista de permisos', () => {
  const all = [...new Set((['owner', 'manager', 'cashier'] as Role[]).flatMap(defaultActions))] as Action[];
  fc.assert(fc.property(fc.constantFrom<Role>('owner', 'manager', 'cashier'), fc.subarray(all), fc.constantFrom(...all), (role, actions, action) => {
    const decision = authorize({ principal: { version: 1, actorId: 'u', kind: 'human', role, active: true, branchIds: ['centro'], actions }, action, branchId: 'centro', deviceId: 'device', mode: 'online' });
    assert.equal(decision.allowed, actions.includes(action) && (role === 'owner' || !(action.startsWith('cost.') || action === 'loyalty.adjust')));
    if (role !== 'owner') assert.ok(!defaultActions(role).some(a => a.startsWith('cost.') || a === 'loyalty.adjust' || a === 'settings.manage'));
  }), propertyOptions(500));
});
