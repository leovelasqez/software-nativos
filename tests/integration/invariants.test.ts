import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import fc from 'fast-check';
import { propertyOptions } from '../property-options.ts';
import { startLocalPostgres } from '../../scripts/local-postgres.ts';
import { migrate } from '../../src/server/db.ts';
import { createApp } from '../../src/server/app.ts';
import { findViolations, invariantChecks, invariantReport } from '../../src/server/invariants.ts';
import { payloadHash } from '../../src/pos-crypto.ts';
import { checkout, emptyLine, refund, upgradeOrder } from '../../src/orders-domain.ts';
import type { OrderV2, RefundV2, SaleV2 } from '../../src/orders-domain.ts';
import type { Authorization, Payment, Signed, Snapshot } from '../../src/pos-domain.ts';
import { decimal, formatted } from '../../src/catalog.ts';

// Modelo de estados: secuencias aleatorias de operaciones válidas e inválidas de
// Administración y Caja contra la API real. Después de cada secuencia, ninguna
// consulta del catálogo de invariantes (docs/invariants.md) puede devolver filas,
// ninguna respuesta puede ser un 500 y reenviar una operación aceptada no cambia nada.
const ops = ['initial', 'reverse', 'purchase', 'void', 'transfer', 'receive', 'count', 'consume', 'open', 'close', 'cash', 'correct',
  'order', 'prepare', 'cancel', 'split', 'split', 'refund', 'replay', 'conflict', 'adjust'] as const;
const action = fc.record({ op: fc.constantFrom(...ops), a: fc.nat(1_000_000), b: fc.nat(1_000_000), c: fc.nat(1_000_000), flag: fc.boolean() });
// Primera secuencia, siempre igual: usa todas las tablas que se comprueban al final. Con solo secuencias al azar, alguna
// tabla quedaba a veces sin filas (CI 15 y 16-12-2026: "sin cobertura de corrections") y la prueba fallaba sin haber un error.
const fullCoverage = (['initial', 'reverse', 'purchase', 'void', 'purchase', 'transfer', 'receive', 'count', 'consume', 'adjust', 'cash', 'correct',
  'order', 'prepare', 'split', 'refund', 'order', 'cancel', 'replay', 'conflict', 'close'] as const).map(op => ({ op, a: 0, b: 0, c: 1, flag: op !== 'adjust' }));

test('Invariantes (modelo de estados): ninguna secuencia de operaciones viola el catálogo de invariantes', { timeout: 600_000 }, async () => {
  const db = await startLocalPostgres(resolve('.local/test-' + randomUUID()), { password: randomBytes(32).toString('hex') });
  const host = '127.0.0.1:4371'; const app = await createApp({ pool: db.pool, origin: 'http://' + host, notificationScheduler: false });
  let cookie = '';
  const post = (url: string, payload: object, token?: string) => app.inject({ method: 'POST', url, payload,
    headers: { host, cookie, 'x-nativos-request': '1', ...(token ? { 'x-pos-token': token } : {}) } });
  const q = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []) => (await db.pool.query(sql, args)).rows as T[];
  const pick = <T>(list: T[], seed: number) => list.length ? list[seed % list.length] : undefined;
  const statuses = new Map<string, number>();
  const expectHandled = (label: string, r: { statusCode: number; body: string }) => {
    assert.ok(r.statusCode < 500, `${label}: ${r.statusCode} ${r.body}`);
    const key = `${label} ${r.statusCode}`; statuses.set(key, (statuses.get(key) ?? 0) + 1); return r.statusCode === 200 || r.statusCode === 201;
  };
  try {
    await migrate(db.pool);
    const setup = await post('/api/setup', { name: 'Dueña invariantes', login: 'inv-owner', password: randomBytes(24).toString('base64url') });
    assert.equal(setup.statusCode, 201, setup.body); cookie = `nativos_session=${setup.cookies[0]!.value}`;
    const common = () => ({ operationId: randomUUID(), branchId: 'centro', reason: 'Prueba sintética de invariantes' });
    const products: string[] = [];
    for (const [i, [price, tax]] of ([['3500', { label: 'IVA 19%', rate: '19', exempt: false }], ['12000', null], ['850', { label: 'Exento', rate: '0', exempt: true }]] as const).entries()) {
      const r = await post('/api/products', { ...common(), type: 'finished', name: `Producto sintético ${i}`, reference: `INV-${i}`, category: 'Pruebas',
        presentation: 'Unidad', unit: 'unit', price, tax, description: '' });
      assert.equal(r.statusCode, 200, r.body); products.push(r.json().id);
    }
    const supplier = await post('/api/suppliers', { ...common(), name: 'Proveedor sintético' }); assert.equal(supplier.statusCode, 200, supplier.body);
    const customers: string[] = [];
    for (const n of [1, 2]) {
      const c = await post('/api/customers', { operationId: randomUUID(), branchId: 'centro', name: `Cliente sintético ${n}`, document: `INV-${n}`, phone: '3000000000', email: '', address: 'Dirección sintética' });
      assert.equal(c.statusCode, 200, c.body); customers.push(c.json().id);
    }
    assert.equal((await post('/api/loyalty/enroll', { operationId: randomUUID(), branchId: 'centro', customerId: customers[0] })).statusCode, 200);

    const enrolled = await post('/api/pos/enroll', { deviceId: 'centro-caja', installationId: randomUUID() }); assert.equal(enrolled.statusCode, 200, enrolled.body);
    const token = enrolled.json().token as string;
    const authorized = await post('/api/pos/authorize', { deviceId: 'centro-caja', previous: null }, token); assert.equal(authorized.statusCode, 200, authorized.body);
    let signed = authorized.json().signed as Signed;
    const client = { sequence: 0, previous: null as string | null };
    const accepted: { body: object; response: string }[] = [];
    const envelope = (event: object, version: number) => {
      const payload = JSON.stringify({ ...event, occurredAtMs: Date.now() }); const a = JSON.parse(signed.document) as Authorization;
      return { operation: { version: 1, operationId: randomUUID(), deviceId: 'centro-caja', branchId: 'centro', actorId: a.grant.actorId,
        sequence: client.sequence + 1, previousOperationId: client.previous, payloadHash: payloadHash(payload), payloadVersion: version }, payload, signed };
    };
    const sync = async (label: string, event: object, version = 1) => {
      const body = envelope(event, version); const r = await post('/api/pos/sync', body, token);
      const ok = expectHandled(label, r);
      if (ok) { client.sequence++; client.previous = body.operation.operationId; accepted.push({ body, response: r.body }); }
      return ok;
    };
    const refreshSnapshot = async () => {
      const r = await post('/api/pos/authorize', { deviceId: 'centro-caja', previous: null }, token); assert.equal(r.statusCode, 200, r.body);
      signed = r.json().signed; return r.json().snapshot as Snapshot;
    };
    let snapshot = await refreshSnapshot();
    const openShift = async () => (await q<{ id: string }>('SELECT id FROM pos_shifts WHERE device_id=$1 AND closed_at IS NULL', ['centro-caja']))[0]?.id ?? null;
    const snapshots = async () => (await q<{ data: Snapshot }>('SELECT data FROM pos_full_snapshots WHERE device_id=$1', ['centro-caja'])).map(r => r.data);
    const openOrders = async () => (await q<{ data: OrderV2 }>('SELECT data FROM pos_orders_v2 ORDER BY id')).map(r => r.data).filter(o => !o.closed);
    const digest = async () => JSON.stringify(await q(`SELECT (SELECT count(*) FROM inventory_movements) m, (SELECT count(*) FROM pos_receipts) r,
      (SELECT count(*) FROM pos_sales) s, (SELECT count(*) FROM pos_refunds) f, (SELECT count(*) FROM pos_cash_movements) c, (SELECT count(*) FROM loyalty_ledger) l`));
    const quantity = (n: number, max = 40) => formatted(BigInt(n % (max * 1000) + 1) * 1000n);
    const whole = (n: number, max: number) => String(n % max + 1);

    await fc.assert(fc.asyncProperty(fc.array(action, { minLength: 5, maxLength: 35 }), async actions => {
      for (const { op, a, b, c, flag } of actions) {
        const item = pick(products, a)!;
        // Las operaciones de cobro y caja abren turno cuando no hay uno, para que la carga los ejercite.
        if (['cash', 'correct', 'split', 'refund'].includes(op) && !(await openShift()))
          await sync('open', { kind: 'shift.open', shiftId: randomUUID(), openingCash: whole(c, 200_000) });
        const shift = await openShift();
        if (op === 'initial') {
          expectHandled(op, await post('/api/warehouses/centro-venta/initial', { ...common(), itemId: item, quantity: quantity(b), unit: 'unit', conversion: null, unitCost: flag ? whole(c, 5000) : null }));
        } else if (op === 'reverse') {
          const initial = pick(await q<{ id: string }>(`SELECT id FROM inventory_movements m WHERE warehouse_id='centro-venta' AND kind='initial' ORDER BY id`), a);
          if (initial) expectHandled(op, await post('/api/warehouses/centro-venta/reversals', { ...common(), movementId: initial.id }));
        } else if (op === 'purchase') {
          const lines = products.filter((_, i) => (a >> i) & 1 || i === a % products.length).map((itemId, i) => ({ itemId, quantity: quantity(b + i, 10), unit: 'unit', conversion: null, unitPrice: whole(c + i, 9000) }));
          const paid = lines.reduce((sum, l) => sum + decimal(l.quantity) * decimal(l.unitPrice) / 1_000_000n, 0n);
          expectHandled(op, await post('/api/purchases', { ...common(), supplierId: supplier.json().id, warehouseId: 'centro-venta', purchasedOn: '2026-12-01',
            paymentMethod: 'Efectivo', paidAmount: formatted(paid + (flag && c % 7 === 0 ? 1n : 0n)), lines }));
        } else if (op === 'void') {
          // Anular una compra (vigente o ya anulada): la segunda vez es 409 y nunca descuadra existencias.
          const purchase = pick(await q<{ id: string }>('SELECT id FROM purchases ORDER BY id'), a);
          if (purchase) expectHandled(op, await post(`/api/purchases/${purchase.id}/void`, { ...common(), reason: 'Compra mal registrada (sintético)' }));
        } else if (op === 'transfer') {
          const created = await post('/api/transfers', { ...common(), sourceWarehouseId: 'centro-venta', targetWarehouseId: 'milan-venta', lines: [{ itemId: item, quantity: quantity(b, 8), unit: 'unit', conversion: null }] });
          if (expectHandled(op, created)) {
            expectHandled('dispatch', await post(`/api/transfers/${created.json().id}/dispatch`, { ...common() }));
            if (flag) assert.equal((await post(`/api/transfers/${created.json().id}/dispatch`, { ...common() })).statusCode, 409);
          }
        } else if (op === 'receive') {
          const line = pick(await q<{ transfer_id: string; id: string; base_quantity: string }>(`SELECT l.transfer_id,l.id,l.base_quantity::text FROM inventory_transfer_lines l ORDER BY l.id`), a);
          if (line) expectHandled(op, await post(`/api/transfers/${line.transfer_id}/receive`, { ...common(), branchId: 'milan',
            lines: [{ lineId: line.id, quantity: flag ? line.base_quantity.replace(/\.?0+$/, '') : quantity(b, 3) }] }));
        } else if (op === 'count') {
          expectHandled(op, await post('/api/warehouses/centro-venta/counts', { ...common(), lines: [{ itemId: item, quantity: flag ? '0' : quantity(b), unit: 'unit', conversion: null }] }));
        } else if (op === 'consume') {
          expectHandled(op, await post('/api/warehouses/centro-venta/internal-consumptions', { ...common(), lines: [{ itemId: item, quantity: quantity(b, 5), unit: 'unit', conversion: null }] }));
        } else if (op === 'open') {
          await sync(op, { kind: 'shift.open', shiftId: randomUUID(), openingCash: whole(a, 200_000) });
        } else if (op === 'close') {
          if (shift) await sync(op, { kind: 'shift.close', shiftId: shift, counted: whole(a, 900_000) });
        } else if (op === 'cash') {
          if (shift) await sync(op, { kind: 'cash.movement', shiftId: shift, movementId: randomUUID(), class: pick(['income', 'expense', 'withdrawal'], a),
            method: pick(['cash', 'cash', 'card', 'nequi'], b), amount: whole(c, 80_000), reason: 'Movimiento sintético', reversesMovementId: null });
        } else if (op === 'correct') {
          const original = pick(await q<{ id: string; payment_method: string; amount: string; class: string }>('SELECT id,payment_method,amount::text,class FROM pos_cash_movements WHERE shift_id=$1 ORDER BY id', [shift]), a);
          if (shift && original) await sync(op, { kind: 'cash.movement', shiftId: shift, movementId: randomUUID(), class: 'correction', method: original.payment_method,
            amount: original.amount.replace(/\.?0+$/, ''), reason: 'Corrección sintética', reversesMovementId: original.id });
        } else if (op === 'order') {
          if (flag) snapshot = await refreshSnapshot();
          const lines = products.filter((_, i) => (a >> i) & 1 || i === a % products.length).map((productId, i) => ({
            ...emptyLine({ id: randomUUID(), productId, snapshotId: snapshot.id, quantity: quantity(b + i, 6), optionIds: [] }),
            discount: (c + i) % 3 === 0 ? { kind: 'percent' as const, value: String((c + i) % 101) } : { kind: 'amount' as const, value: String((c + i) % 700) } }));
          const delivery = b % 3 === 0;
          const order: OrderV2 = { ...upgradeOrder({ id: randomUUID(), revision: 0, snapshotId: snapshot.id, lines: [] }), lines,
            mode: delivery ? 'delivery' : 'counter', address: delivery ? 'Dirección sintética' : '', shipping: delivery ? whole(c, 9000) : '0' };
          await sync(op, { kind: 'order.save', order, shiftId: shift }, 2);
        } else if (op === 'prepare') {
          const order = pick(await openOrders(), a); if (order) await sync(op, { kind: 'order.prepare', orderId: order.id, revision: order.revision, shiftId: shift }, 2);
        } else if (op === 'cancel') {
          const order = pick(await openOrders(), a); const line = order && pick(order.lines, b);
          if (order && line) {
            const qty = decimal(line.quantity); const take = flag ? qty : (BigInt(c) % (qty / 1000n) + 1n) * 1000n;
            const prepared = decimal(line.sentQuantity) < take ? decimal(line.sentQuantity) : take;
            await sync(op, { kind: 'order.cancel', orderId: order.id, revision: order.revision, lines: [{ lineId: line.id, quantity: formatted(take), preparedQuantity: formatted(prepared / 2n / 1000n * 1000n) }],
              reason: 'Cancelación sintética', shiftId: shift }, 2);
          }
        } else if (op === 'split') {
          const order = pick(await openOrders(), a);
          if (order && order.lines.length) {
            const all = await snapshots();
            const selection = order.lines.flatMap((l, i) => { const qty = decimal(l.quantity) / 1000n; const take = flag ? qty : (BigInt(b + i) % qty) + 1n; return take > 0n ? [{ lineId: l.id, quantity: formatted(take * 1000n) }] : []; });
            const remains = selection.some(s => decimal(s.quantity) < decimal(order.lines.find(l => l.id === s.lineId)!.quantity)) || selection.length < order.lines.length;
            const shipping = remains ? '0' : order.shipping; const tip = c % 2 ? { kind: 'percent' as const, value: String(c % 15) } : { kind: 'amount' as const, value: String(c % 3000) };
            const customer = c % 3 === 0 ? customers[0]! : c % 3 === 1 ? customers[1]! : null;
            let loyalty: object | undefined;
            if (customer === customers[0]) {
              const member = (await q<{ balance: string; enrolled_at_ms: string }>('SELECT balance::text,enrolled_at_ms::text FROM loyalty_members WHERE customer_id=$1', [customer]))[0]!;
              const rule = (await q<{ data: { id: string; earnEvery: string; pointValue: string; maxPercent: string; createdAtMs: number } }>("SELECT data FROM loyalty_rules ORDER BY (data->>'createdAtMs')::bigint DESC LIMIT 1"))[0]!.data;
              const base = checkout(order, selection, all, tip, shipping);
              const max = decimal(base.sale.products) * BigInt(rule.maxPercent) / 100n / decimal(rule.pointValue);
              const balance = BigInt(member.balance); const room = balance < max ? balance : max;
              loyalty = { rule, redeemedPoints: String(room > 0n && flag ? BigInt(b) % (room + 1n) : 0n), knownBalance: member.balance, memberSince: Number(member.enrolled_at_ms) };
            }
            let total: bigint;
            try { total = decimal(checkout(order, selection, all, tip, shipping, undefined, loyalty as never).sale.total); } catch { total = 0n; }
            const digital = BigInt(c) % (total / 1_000_000n + 1n) * 1_000_000n;
            const payments: Payment[] = b % 2 ? [{ method: 'cash', received: formatted(total + BigInt(a % 5) * 1000_000_000n) }]
              : digital === total ? [{ method: 'nequi', received: formatted(total) }] : [{ method: 'card', received: formatted(digital) }, { method: 'cash', received: formatted(total - digital) }];
            await sync(op, { kind: 'sale.split', orderId: order.id, revision: order.revision, selection, customerId: customer, tip, shipping, payments, shiftId: shift, ...(loyalty ? { loyalty } : {}) }, loyalty ? 3 : 2);
          }
        } else if (op === 'refund') {
          const row = pick(await q<{ data: SaleV2 }>("SELECT data FROM pos_sales WHERE data ? 'products' ORDER BY id"), a);
          if (row) {
            const sale = row.data; const previous = (await q<{ data: RefundV2 }>('SELECT data FROM pos_refunds WHERE sale_id=$1', [sale.id])).map(r => r.data);
            const lines = sale.lines.flatMap((l, i) => { const done = previous.flatMap(r => r.lines).filter(x => x.lineId === l.id).reduce((s, x) => s + decimal(x.quantity), 0n);
              const left = (decimal(l.quantity) - done) / 1000n; if (left <= 0n || (i + b) % 2) return []; const take = flag ? left : BigInt(c) % left + 1n;
              return [{ lineId: l.id, quantity: formatted(take * 1000n), recoverable: (c + i) % 2 === 0 }]; });
            const tipLeft = decimal(sale.tipPaid) - previous.reduce((s, r) => s + decimal(r.tip), 0n);
            const tip = flag ? tipLeft : 0n;
            const event = { kind: 'sale.refund' as const, saleId: sale.id, lines, tip: formatted(tip), shipping: '0', payments: [] as Payment[], reason: 'Devolución sintética' };
            let total = 0n; try { total = decimal(refund(sale, previous, event, false).total); } catch { /* el servidor decide */ }
            const payments: Payment[] = b % 3 === 0 && total > 1_000_000n ? [{ method: 'cash', received: formatted(total - 1_000_000n) }, { method: 'nequi', received: '1' }] : [{ method: b % 3 === 1 ? 'card' : 'cash', received: formatted(total) }];
            await sync(op, { ...event, payments, shiftId: shift }, 2);
          }
        } else if (op === 'replay') {
          const old = pick(accepted, a);
          if (old) { const before = await digest(); const r = await post('/api/pos/sync', old.body, token);
            assert.equal(r.statusCode, 200, r.body); assert.deepEqual(r.json(), JSON.parse(old.response)); assert.equal(await digest(), before); }
        } else if (op === 'conflict') {
          const old = pick(accepted, a) as { body: { operation: { payloadHash: string }; payload: string } } | undefined;
          if (old) { const before = await digest(); const payload = old.body.payload.replace(/"occurredAtMs":\d+/, '"occurredAtMs":' + Date.now() + 1);
            const r = await post('/api/pos/sync', { ...old.body, payload, operation: { ...old.body.operation, payloadHash: payloadHash(payload) } }, token);
            assert.equal(r.statusCode, 409, r.body); assert.equal(await digest(), before); }
        } else if (op === 'adjust') {
          expectHandled(op, await post('/api/loyalty/adjust', { operationId: randomUUID(), branchId: 'centro', customerId: customers[0], delta: (flag ? '-' : '') + whole(a, 300), reason: 'Ajuste sintético' }));
        }
      }
      assert.deepEqual(await findViolations(db.pool), []);
    }), { ...propertyOptions(Number(process.env.NATIVOS_INVARIANT_RUNS ?? 20)), examples: [[fullCoverage]] });
    // La carga debe haber ejercitado cada tabla que cubre el catálogo.
    const coverage = (await q<Record<string, string>>(`SELECT (SELECT count(*) FROM pos_sales) sales, (SELECT count(*) FROM pos_refunds) refunds,
      (SELECT count(*) FROM pos_shifts WHERE closed_at IS NOT NULL) closed, (SELECT count(*) FROM pos_cash_movements WHERE class='correction') corrections,
      (SELECT count(*) FROM inventory_transfer_events WHERE kind='receipt') receipts, (SELECT count(*) FROM inventory_counts) counts,
      (SELECT count(*) FROM purchases) purchases, (SELECT count(*) FROM purchase_voids) voids, (SELECT count(*) FROM loyalty_ledger) ledger, (SELECT count(*) FROM inventory_movements WHERE kind='reversal') reversals`))[0]!;
    for (const [key, value] of Object.entries(coverage)) assert.ok(Number(value) > 0, `sin cobertura de ${key}: ${JSON.stringify(coverage)} ${JSON.stringify([...statuses])}`);
    if (process.env.NATIVOS_INVARIANT_DEBUG) console.log(JSON.stringify([...statuses].sort()), JSON.stringify(coverage));
    assert.equal(invariantChecks.length, new Set(invariantChecks.map(c => c.id)).size);
    assert.deepEqual(await invariantReport(db.pool), { checked: invariantChecks.length, violations: [] });
  } finally { await app.close(); await db.stop(); }
});
