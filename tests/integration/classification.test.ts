import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { propertyOptions } from '../property-options.ts';
import { startLocalPostgres } from '../../scripts/local-postgres.ts';
import { migrate } from '../../src/server/db.ts';
import { createApp } from '../../src/server/app.ts';
import { findViolations } from '../../src/server/invariants.ts';
import { payloadHash } from '../../src/pos-crypto.ts';
import { EXPENSE_CATEGORIES, COST_CATEGORIES, categoryText, expenseCategoryFor } from '../../src/classification.ts';
import type { PosEvent, Signed } from '../../src/pos-domain.ts';

// Leo 14-12-2026, fase 1 de la calculadora de proyecciones: cada gasto y cada compra cae en una fila fija.
test('Clasificación de gastos y costos para las proyecciones', { timeout: 180_000 }, async t => {
  const directory = resolve('.local/classification-' + randomUUID()); const password = randomBytes(24).toString('base64url');
  const db = await startLocalPostgres(directory, { password: randomBytes(32).toString('hex') });
  const app = await createApp({ pool: db.pool, origin: 'http://127.0.0.1:4342', notificationScheduler: false });
  try {
    await migrate(db.pool);
    const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: object, headers: Record<string, string> = {}) =>
      app.inject({ method, url, ...(payload === undefined ? {} : { payload }), headers: { host: '127.0.0.1:4342', 'x-nativos-request': '1', ...headers } });
    const setup = await call('POST', '/api/setup', { name: 'Dueño Clasificación', login: 'owner-classify', password }); assert.equal(setup.statusCode, 201, setup.body);
    const cookie = `nativos_session=${setup.cookies[0]!.value}`;
    const deviceId = (await call('GET', '/api/branches/centro', undefined, { cookie })).json().devices[0].id as string;
    const enrolled = await call('POST', '/api/pos/enroll', { deviceId, installationId: randomUUID() }, { cookie }); assert.equal(enrolled.statusCode, 200, enrolled.body);
    const token = enrolled.json().token as string;
    const signed = (await call('POST', '/api/pos/authorize', { deviceId, previous: null }, { cookie, 'x-pos-token': token })).json().signed as Signed;
    const actorId = JSON.parse(signed.document).grant.actorId as string;
    let sequence = 0; let previous: string | null = null;
    const sync = async (event: PosEvent) => {
      const operationId = randomUUID(); const payload = JSON.stringify(event);
      const operation = { version: 1 as const, operationId, deviceId, branchId: 'centro', actorId, sequence: sequence + 1, previousOperationId: previous, payloadHash: payloadHash(payload), payloadVersion: 1 as const };
      const r = await call('POST', '/api/pos/sync', { operation, payload, signed }, { 'x-pos-token': token }); if (r.statusCode === 200) { previous = operationId; sequence++; } return r;
    };
    const common = () => ({ branchId: 'centro', operationId: randomUUID(), reason: 'Compra sintética' });
    await db.pool.query("INSERT INTO inventory_items(id,name,reference,kind,base_unit) VALUES('leche-sint','Leche sintética','LECHE-S','raw','ml'),('vaso-sint','Vaso sintético','VASO-S','consumable','unit')");
    const supplier = (await call('POST', '/api/suppliers', { ...common(), name: 'Proveedor sintético' }, { cookie })).json().id as string;
    const expense = (category: string, lineTotal = '1000') => ({ ...common(), supplierId: supplier, purchasedOn: '2026-12-13', paymentMethod: 'transferencia', paidAmount: lineTotal,
      expenseLines: [{ concept: 'Gasto sintético', category, lineTotal }] });

    await t.test('Registrar compra guarda la categoría fija con su nombre exacto; el texto libre se conserva', async () => {
      const fixed = await call('POST', '/api/purchases', expense('  servicios PÚBLICOS '), { cookie }); assert.equal(fixed.statusCode, 200, fixed.body);
      assert.equal(fixed.json().expenseLines[0].category, 'Servicios públicos');
      const free = await call('POST', '/api/purchases', expense('Gas', '2500'), { cookie }); assert.equal(free.statusCode, 200, free.body);
      assert.equal(free.json().expenseLines[0].category, 'Gas');
      await call('POST', '/api/purchases', expense('gas ', '500'), { cookie });
    });

    await t.test('La Caja manda la categoría del gasto; solo los gastos la llevan', async () => {
      const shiftId = randomUUID();
      assert.equal((await sync({ kind: 'shift.open', shiftId, openingCash: '100000', occurredAtMs: Date.now() })).statusCode, 200);
      const base = { kind: 'cash.movement' as const, shiftId, method: 'cash' as const, amount: '8000', reversesMovementId: null, occurredAtMs: Date.now() };
      const withCategory = await sync({ ...base, movementId: randomUUID(), class: 'expense', reason: 'Bolsas de basura', category: 'aseo' });
      assert.equal(withCategory.statusCode, 200, withCategory.body);
      const wrongClass = await sync({ ...base, movementId: randomUUID(), class: 'income', reason: 'Ingreso con categoría', category: 'aseo' });
      assert.equal(wrongClass.statusCode, 422, wrongClass.body);
      const unknown = await sync({ ...base, movementId: randomUUID(), class: 'expense', reason: 'Categoría inventada', category: 'inventada' });
      assert.notEqual(unknown.statusCode, 200);
      // Una Caja sin recargar todavía manda gastos sin categoría: se aceptan y quedan para clasificar.
      const legacy = await sync({ ...base, movementId: randomUUID(), class: 'expense', reason: 'Gasto de Caja vieja' });
      assert.equal(legacy.statusCode, 200, legacy.body);
    });

    await t.test('El dueño ve lo pendiente y lo clasifica; otros roles no', async () => {
      const summary = (await call('GET', '/api/classification?branchId=centro', undefined, { cookie })).json();
      assert.equal(summary.expenseCategories.length, 16); assert.equal(summary.costCategories.length, 9);
      assert.deepEqual(summary.freeTextCategories.map((c: { text: string; lines: number; total: string }) => [c.text, c.lines, c.total]), [['Gas', 2, '3000']]);
      assert.deepEqual(summary.cashExpenses.map((m: { reason: string }) => m.reason), ['Gasto de Caja vieja']);
      assert.deepEqual(summary.pending, { freeTextCategories: 1, cashExpenses: 1, items: 2 });

      assert.equal((await call('PUT', '/api/classification/expense-aliases', { text: 'GAS', category: 'servicios' }, { cookie })).statusCode, 200);
      assert.equal((await call('PUT', '/api/classification/expense-aliases', { text: 'Servicios públicos', category: 'aseo' }, { cookie })).statusCode, 422);
      assert.equal((await call('PUT', '/api/classification/expense-aliases', { text: 'Gas', category: 'inventada' }, { cookie })).statusCode, 400);
      const cashId = summary.cashExpenses[0].id as string;
      assert.equal((await call('PUT', `/api/classification/cash-movements/${cashId}`, { category: 'aseo' }, { cookie })).statusCode, 200);
      const tagged = (await db.pool.query("SELECT id FROM pos_cash_movements WHERE data->>'category'='aseo'")).rows[0].id as string;
      assert.equal((await call('PUT', `/api/classification/cash-movements/${tagged}`, { category: 'calidad' }, { cookie })).statusCode, 422);
      assert.equal((await call('PUT', '/api/classification/items/leche-sint', { category: 'leche' }, { cookie })).statusCode, 200);
      assert.equal((await call('PUT', '/api/classification/items/vaso-sint', { category: 'materialEmpaque' }, { cookie })).statusCode, 200);
      assert.equal((await call('PUT', '/api/classification/items/no-existe', { category: 'leche' }, { cookie })).statusCode, 404);
      const after = (await call('GET', '/api/classification?branchId=all', undefined, { cookie })).json();
      assert.deepEqual(after.pending, { freeTextCategories: 0, cashExpenses: 0, items: 0 });
      assert.equal(after.freeTextCategories[0].category, 'servicios');
      // Quitar una clasificación la devuelve a pendientes.
      assert.equal((await call('PUT', '/api/classification/items/vaso-sint', { category: null }, { cookie })).statusCode, 200);
      assert.equal((await call('GET', '/api/classification?branchId=all', undefined, { cookie })).json().pending.items, 1);
      assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM audit_events WHERE action LIKE 'classification.%'")).rows[0].n, 5);

      const manager = await call('POST', '/api/users', { name: 'Encargado Centro', login: 'manager-classify', password, role: 'manager', branchIds: ['centro'], reason: 'Usuario sintético' }, { cookie });
      assert.equal(manager.statusCode, 201, manager.body);
      const login = await call('POST', '/api/login', { login: 'manager-classify', password }); assert.equal(login.statusCode, 200, login.body);
      const managerCookie = `nativos_session=${login.cookies[0]!.value}`;
      assert.equal((await call('GET', '/api/classification?branchId=centro', undefined, { cookie: managerCookie })).statusCode, 403);
      assert.equal((await call('PUT', '/api/classification/items/leche-sint', { category: 'naranja' }, { cookie: managerCookie })).statusCode, 403);
      assert.equal((await call('PUT', '/api/classification/items/leche-sint', { category: 'leche' }, { cookie, 'x-nativos-request': '' })).statusCode, 403);
    });

    // Leo 19-12-2026: un gasto de la Caja que en realidad fue compra se pasa a compra sin sacar el efectivo otra vez.
    await t.test('Pasar a compra un gasto de la Caja: entra al inventario, deja de ser gasto y la salida no se usa dos veces', async () => {
      const shiftId = (await db.pool.query('SELECT id FROM pos_shifts WHERE closed_at IS NULL')).rows[0].id as string;
      const movementId = randomUUID();
      const manual = await sync({ kind: 'cash.movement', shiftId, method: 'cash', amount: '19200', reversesMovementId: null, occurredAtMs: Date.now(), movementId, class: 'expense', reason: 'leche' });
      assert.equal(manual.statusCode, 200, manual.body);
      const warehouseId = (await call('GET', '/api/branches/centro', undefined, { cookie })).json().warehouses[0].id as string;
      const convert = (lineTotal: string, id = movementId) => call('POST', '/api/purchases', { ...common(), supplierId: supplier, warehouseId, purchasedOn: '2026-12-13', paymentMethod: 'caja-registrada',
        cashMovementId: id, paidAmount: lineTotal, lines: [{ itemId: 'leche-sint', quantity: '4000', unit: 'ml', conversion: null, lineTotal }] }, { cookie });
      const cashBefore = (await db.pool.query('SELECT coalesce(sum(cash_delta),0)::text AS d FROM pos_cash_movements WHERE shift_id=$1', [shiftId])).rows[0].d;
      const wrong = await convert('19000'); assert.notEqual(wrong.statusCode, 200); assert.match(wrong.body, /salida de caja/);
      assert.equal((await convert('19200', randomUUID())).statusCode, 409);
      const done = await convert('19200'); assert.equal(done.statusCode, 200, done.body);
      const purchaseId = done.json().id as string;
      // El efectivo del turno no cambia y la salida ya no aparece como gasto por clasificar.
      assert.equal((await db.pool.query('SELECT coalesce(sum(cash_delta),0)::text AS d FROM pos_cash_movements WHERE shift_id=$1', [shiftId])).rows[0].d, cashBefore);
      const listed = () => call('GET', '/api/classification?branchId=all', undefined, { cookie }).then(r => r.json().cashExpenses.map((m: { id: string }) => m.id) as string[]);
      assert.ok(!(await listed()).includes(movementId));
      assert.equal(Number((await db.pool.query("SELECT quantity FROM inventory_balances WHERE item_id='leche-sint' AND warehouse_id=$1", [warehouseId])).rows[0].quantity), 4000);
      assert.equal((await convert('19200')).statusCode, 409);
      const correction = await sync({ kind: 'cash.movement', shiftId, method: 'cash', amount: '19200', reversesMovementId: movementId, occurredAtMs: Date.now(), movementId: randomUUID(), class: 'correction', reason: 'Corregir leche' });
      assert.equal(correction.statusCode, 422, correction.body); assert.match(correction.body, /purchase_cash_movement/);
      const purchases = () => call('GET', '/api/purchases?branchId=centro&limit=100', undefined, { cookie }).then(r => r.json().items as { id: string; paymentMethod: string; recordedCashMovementId?: string; reusableCashMovementId: string | null }[]);
      const saved = (await purchases()).find(p => p.id === purchaseId)!;
      assert.equal(saved.paymentMethod, 'caja-registrada'); assert.equal(saved.recordedCashMovementId, movementId); assert.equal(saved.reusableCashMovementId, null);
      assert.deepEqual(await findViolations(db.pool), []);
      // Anular la compra libera la salida: vuelve a gastos y la corregida puede tomarla.
      const voided = await call('POST', `/api/purchases/${purchaseId}/void`, { ...common(), reason: 'Cantidad errada' }, { cookie }); assert.equal(voided.statusCode, 200, voided.body);
      assert.equal((await purchases()).find(p => p.id === purchaseId)!.reusableCashMovementId, movementId);
      assert.ok((await listed()).includes(movementId));
      assert.equal((await convert('19200')).statusCode, 200);
      assert.ok(!(await listed()).includes(movementId));
    });

    assert.deepEqual(await findViolations(db.pool), []);
  } finally { await app.close(); await db.stop(); }
});

// Propiedad: toda escritura de una categoría fija, con cualquier mayúscula, tilde o espacio, vuelve a la misma fila,
// y ningún texto que no sea un nombre fijo se confunde con una.
test('Propiedad: los nombres de categoría se reconocen sin importar mayúsculas, tildes ni espacios', () => {
  const keys = new Set(EXPENSE_CATEGORIES.map(c => c.key)); assert.equal(keys.size, 16);
  assert.equal(new Set(COST_CATEGORIES.map(c => c.key)).size, 9);
  assert.equal(EXPENSE_CATEGORIES.filter(c => !c.operational).length, 3);
  const strip = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '');
  fc.assert(fc.property(fc.constantFrom(...EXPENSE_CATEGORIES), fc.boolean(), fc.boolean(), fc.nat(3), (category, upper, accents, pad) => {
    let text = upper ? category.label.toUpperCase() : category.label.toLowerCase();
    if (!accents) text = strip(text);
    text = ' '.repeat(pad) + text.replace(/ /g, ' '.repeat(pad + 1)) + ' '.repeat(pad);
    assert.equal(expenseCategoryFor(text)?.key, category.key);
  }), propertyOptions());
  // Leo 15-12-2026: "Nómina (con seguridad social)" pasó a llamarse "Nómina"; lo ya guardado con el nombre viejo sigue en su fila.
  assert.equal(expenseCategoryFor('Nómina (con seguridad social)')?.key, 'nomina');
  const labels = new Set([...EXPENSE_CATEGORIES.map(c => categoryText(c.label)), categoryText('Nómina (con seguridad social)')]);
  fc.assert(fc.property(fc.string({ maxLength: 40 }), text => {
    assert.equal(expenseCategoryFor(text) !== null, labels.has(categoryText(text)));
  }), propertyOptions());
});
