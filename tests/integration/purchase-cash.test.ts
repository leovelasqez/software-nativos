import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { startLocalPostgres } from '../../scripts/local-postgres.ts';
import { migrate } from '../../src/server/db.ts';
import { createApp } from '../../src/server/app.ts';
import { findViolations } from '../../src/server/invariants.ts';
import { payloadHash } from '../../src/pos-crypto.ts';
import type { PosEvent, Signed } from '../../src/pos-domain.ts';

// Leo 13-12-2026: una compra pagada con el efectivo de la caja se registra una sola vez, en Compras.
// La compra crea la salida del turno abierto y, al anularla con el turno abierto, el dinero vuelve.
test('Compra pagada con efectivo de la caja: un solo registro que mueve inventario y turno', { timeout: 120_000 }, async () => {
  const directory = resolve('.local/purchase-cash-' + randomUUID()); const password = randomBytes(24).toString('base64url');
  const db = await startLocalPostgres(directory, { password: randomBytes(32).toString('hex') });
  const app = await createApp({ pool: db.pool, origin: 'http://127.0.0.1:4341', notificationScheduler: false });
  try {
    await migrate(db.pool);
    const call = (method: 'GET' | 'POST', url: string, payload?: object, headers: Record<string, string> = {}) =>
      app.inject({ method, url, ...(payload === undefined ? {} : { payload }), headers: { host: '127.0.0.1:4341', 'x-nativos-request': '1', ...headers } });
    const setup = await call('POST', '/api/setup', { name: 'Dueño Compras', login: 'owner-purchase-cash', password }); assert.equal(setup.statusCode, 201, setup.body);
    const cookie = `nativos_session=${setup.cookies[0]!.value}`;
    const deviceId = (await call('GET', '/api/branches/centro', undefined, { cookie })).json().devices[0].id as string;
    const enrolled = await call('POST', '/api/pos/enroll', { deviceId, installationId: randomUUID() }, { cookie }); assert.equal(enrolled.statusCode, 200, enrolled.body);
    const token = enrolled.json().token as string;
    const authorize = () => call('POST', '/api/pos/authorize', { deviceId, previous: null }, { cookie, 'x-pos-token': token });
    const signed = (await authorize()).json().signed as Signed; const actorId = JSON.parse(signed.document).grant.actorId as string;
    let sequence = 0; let previous: string | null = null;
    const sync = async (event: PosEvent) => {
      const operationId = randomUUID(); const payload = JSON.stringify(event);
      const operation = { version: 1 as const, operationId, deviceId, branchId: 'centro', actorId, sequence: sequence + 1, previousOperationId: previous, payloadHash: payloadHash(payload), payloadVersion: 1 as const };
      const r = await call('POST', '/api/pos/sync', { operation, payload, signed }, { 'x-pos-token': token }); if (r.statusCode === 200) { previous = operationId; sequence++; } return r;
    };
    const common = () => ({ branchId: 'centro', operationId: randomUUID(), reason: 'Compra sintética' });
    await db.pool.query("INSERT INTO inventory_items(id,name,reference,kind,base_unit) VALUES('cash-item','Leche sintética','cash-item','raw','ml')");
    const supplier = await call('POST', '/api/suppliers', { ...common(), name: 'Proveedor de barrio' }, { cookie }); assert.equal(supplier.statusCode, 200, supplier.body);
    const purchase = (paidAmount = '24000', cashShiftId?: string) => ({ ...common(), supplierId: supplier.json().id, warehouseId: 'centro-venta', purchasedOn: '2026-12-13', paymentMethod: 'caja',
      paidAmount, ...(cashShiftId ? { cashShiftId } : {}), lines: [{ itemId: 'cash-item', quantity: '2', unit: 'l', conversion: null, unitPrice: String(Number(paidAmount) / 2) }] });

    // Sin turno abierto no hay de dónde sacar el efectivo.
    assert.deepEqual((await call('GET', '/api/purchases/cash-shifts?branchId=centro', undefined, { cookie })).json().items, []);
    const noShift = await call('POST', '/api/purchases', purchase('24000', randomUUID()), { cookie });
    assert.equal(noShift.statusCode, 409, noShift.body); assert.equal(noShift.json().code, 'cash_shift_closed');
    assert.equal((await call('POST', '/api/purchases', purchase('24000'), { cookie })).statusCode, 400);

    const shiftId = randomUUID(); const openedAtMs = Date.now();
    assert.equal((await sync({ kind: 'shift.open', shiftId, openingCash: '100000', occurredAtMs: openedAtMs })).statusCode, 200);
    const shifts = (await call('GET', '/api/purchases/cash-shifts?branchId=centro', undefined, { cookie })).json().items;
    assert.equal(shifts.length, 1); assert.equal(shifts[0].id, shiftId); assert.equal(shifts[0].expectedCash, '100000.000000');

    // Un solo registro: compra + entrada de inventario + salida del turno, vinculadas.
    const bought = await call('POST', '/api/purchases', purchase('24000', shiftId), { cookie }); assert.equal(bought.statusCode, 200, bought.body);
    assert.equal(bought.json().cashShiftId, shiftId);
    const movement = (await db.pool.query('SELECT class,payment_method,amount::text,cash_delta::text,device_id,data FROM pos_cash_movements WHERE id=$1', [bought.json().cashMovementId])).rows[0];
    assert.deepEqual(movement, { class: 'expense', payment_method: 'cash', amount: '24000.000000', cash_delta: '-24000.000000', device_id: deviceId, data: { source: 'purchase', purchaseId: bought.json().id } });
    assert.equal((await db.pool.query("SELECT sum(quantity)::text AS q FROM inventory_movements WHERE purchase_id=$1", [bought.json().id])).rows[0].q, '2000.000000');
    assert.equal((await call('GET', '/api/purchases/cash-shifts?branchId=centro', undefined, { cookie })).json().items[0].expectedCash, '76000.000000');

    // Queja de cajera (15-12-2026): la pantalla envía el valor total pagado por línea, como en la factura.
    // 7 libras por $14.000 entran 3500 g y el costo queda en $4/g; 900 ml por $19.200 no da un precio exacto y se guarda el total exacto.
    await db.pool.query("INSERT INTO inventory_items(id,name,reference,kind,base_unit) VALUES('video-item','Banano sintético','video-item','raw','g')");
    const byTotal = await call('POST', '/api/purchases', { ...common(), supplierId: supplier.json().id, warehouseId: 'centro-venta', purchasedOn: '2026-12-13', paymentMethod: 'efectivo', paidAmount: '33200',
      lines: [{ itemId: 'video-item', quantity: '7', unit: 'lb', conversion: null, lineTotal: '14000' }, { itemId: 'cash-item', quantity: '900', unit: 'ml', conversion: null, lineTotal: '19200' }] }, { cookie });
    assert.equal(byTotal.statusCode, 200, byTotal.body);
    const totalLines = (await db.pool.query('SELECT item_id,base_quantity::text,unit_price::text,line_total::text FROM purchase_lines WHERE purchase_id=$1 ORDER BY item_id', [byTotal.json().id])).rows;
    assert.deepEqual(totalLines, [
      { item_id: 'cash-item', base_quantity: '900.000000', unit_price: '21.333333', line_total: '19200.000000' },
      { item_id: 'video-item', base_quantity: '3500.000000', unit_price: '2000.000000', line_total: '14000.000000' }]);
    const wrongTotal = await call('POST', '/api/purchases', { ...common(), supplierId: supplier.json().id, warehouseId: 'centro-venta', purchasedOn: '2026-12-13', paymentMethod: 'efectivo', paidAmount: '1',
      lines: [{ itemId: 'video-item', quantity: '7', unit: 'lb', conversion: null, lineTotal: '14000' }] }, { cookie });
    assert.equal(wrongTotal.statusCode, 400, wrongTotal.body);

    // La Caja recibe la salida al sincronizar para descontarla de su efectivo esperado.
    const fromCaja = (await authorize()).json().purchaseCashMovements;
    assert.equal(fromCaja.length, 1); assert.equal(fromCaja[0].purchaseId, bought.json().id); assert.equal(fromCaja[0].cashDelta, '-24000');

    // Desde la Caja no se corrige: se anula la compra.
    const cajaCorrection = await sync({ kind: 'cash.movement', shiftId, movementId: randomUUID(), class: 'correction', method: 'cash', amount: '24000', reason: 'Intento desde caja', reversesMovementId: bought.json().cashMovementId, occurredAtMs: Date.now() });
    assert.equal(cajaCorrection.statusCode, 422, cajaCorrection.body); assert.equal(cajaCorrection.json().code, 'purchase_cash_movement');

    // Anular con el turno abierto devuelve el dinero al turno, una sola vez.
    const voided = await call('POST', `/api/purchases/${bought.json().id}/void`, { ...common(), reason: 'Precio mal digitado' }, { cookie });
    assert.equal(voided.statusCode, 200, voided.body); assert.equal(voided.json().cashReturned.shiftId, shiftId);
    assert.equal((await authorize()).json().purchaseCashMovements.length, 2);

    // Gastos que no son inventario, en el mismo formulario: solo gasto pagado con la caja, y mixto por transferencia.
    const expense = { ...common(), supplierId: supplier.json().id, purchasedOn: '2026-12-13', paymentMethod: 'caja', cashShiftId: shiftId, paidAmount: '15000',
      expenseLines: [{ concept: 'Pipeta de gas', category: 'Servicios', lineTotal: '15000' }] };
    assert.equal((await call('POST', '/api/purchases', { ...expense, paidAmount: '14000' }, { cookie })).statusCode, 400);
    assert.equal((await call('POST', '/api/purchases', { ...expense, operationId: randomUUID(), expenseLines: [{ concept: 'x', category: 'Servicios', lineTotal: '15000' }] }, { cookie })).statusCode, 400);
    const gas = await call('POST', '/api/purchases', { ...expense, operationId: randomUUID() }, { cookie }); assert.equal(gas.statusCode, 200, gas.body);
    assert.equal(gas.json().warehouseId, null); assert.equal(gas.json().expenseLines[0].lineTotal, '15000');
    assert.match((await db.pool.query('SELECT reason FROM pos_cash_movements WHERE id=$1', [gas.json().cashMovementId])).rows[0].reason, /^Gasto a Proveedor de barrio: Pipeta de gas/);
    const mixed = await call('POST', '/api/purchases', { ...purchase('10000'), paymentMethod: 'transferencia', paidAmount: '13000',
      expenseLines: [{ concept: 'Domicilio del proveedor', category: 'Transporte', lineTotal: '3000' }] }, { cookie });
    assert.equal(mixed.statusCode, 200, mixed.body); assert.equal(mixed.json().cashMovementId, undefined);
    const listed = (await call('GET', '/api/purchases?branchId=centro', undefined, { cookie })).json().items;
    assert.ok(listed.some((p: { id: string }) => p.id === gas.json().id), 'la lista de Compras muestra los gastos sin inventario');
    const report = await call('GET', '/api/reports/expenses?branchId=centro', undefined, { cookie });
    assert.equal(report.statusCode, 200, report.body); assert.ok(JSON.stringify(report.json()).includes('Servicios'));

    // Compra corregida pagada de la caja y anulada después del cierre: el cierre no se toca.
    const second = await call('POST', '/api/purchases', purchase('30000', shiftId), { cookie }); assert.equal(second.statusCode, 200, second.body);
    const closed = await sync({ kind: 'shift.close', shiftId, counted: '55000', occurredAtMs: Date.now() }); assert.equal(closed.statusCode, 200, closed.body);
    assert.deepEqual((await db.pool.query('SELECT expected::text,difference::text FROM pos_shifts WHERE id=$1', [shiftId])).rows[0], { expected: '55000.000000', difference: '0.000000' });
    const late = await call('POST', `/api/purchases/${second.json().id}/void`, { ...common(), reason: 'Anulada tras el cierre' }, { cookie });
    assert.equal(late.statusCode, 200, late.body); assert.equal(late.json().cashReturned, null);
    assert.equal((await db.pool.query('SELECT expected::text FROM pos_shifts WHERE id=$1', [shiftId])).rows[0].expected, '55000.000000');

    // Sin permiso de movimientos de caja no se paga con la caja.
    await db.pool.query("UPDATE app_users SET actions=array_remove(actions,'cash.movement') WHERE login='owner-purchase-cash'");
    assert.equal((await call('POST', '/api/purchases', purchase('24000', shiftId), { cookie })).statusCode, 403);
    assert.deepEqual(await findViolations(db.pool), []);
  } finally { await app.close(); await db.stop(); }
});
