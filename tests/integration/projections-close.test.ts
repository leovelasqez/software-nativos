import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { startLocalPostgres } from '../../scripts/local-postgres.ts';
import { migrate } from '../../src/server/db.ts';
import { createApp } from '../../src/server/app.ts';
import { findViolations } from '../../src/server/invariants.ts';
import { bogotaMonth, nextMonth } from '../../src/server/projections-api.ts';

// Leo 16-12-2026, fase 3 de la calculadora de proyecciones: cerrar el mes, reabrirlo, comparar sucursales,
// mes a mes, exportar a Excel y margen por producto.
test('Proyecciones: cerrar mes, comparar, exportar y margen por producto', { timeout: 240_000 }, async t => {
  const db = await startLocalPostgres(resolve('.local/projections-close-' + randomUUID()), { password: randomBytes(32).toString('hex') });
  await migrate(db.pool);
  let clock = new Date();
  const app = await createApp({ pool: db.pool, origin: 'http://127.0.0.1:4362', notificationScheduler: false, projectionClock: () => clock });
  const password = randomBytes(24).toString('base64url'); let cookie = '';
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object, headers: Record<string, string> = {}) => app.inject({ method, url,
    headers: { host: '127.0.0.1:4362', cookie, 'x-nativos-request': '1', ...headers }, ...(payload ? { payload } : {}) });
  const common = (branchId = 'centro') => ({ branchId, operationId: randomUUID(), reason: 'Dato sintético de proyecciones' });
  const month = bogotaMonth(); const next = nextMonth(month);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date());
  const get = async (url: string) => { const r = await call('GET', url); assert.equal(r.statusCode, 200, r.body); return r.json(); };
  try {
    const setup = await call('POST', '/api/setup', { name: 'Dueño Cierre', login: 'owner-close', password });
    assert.equal(setup.statusCode, 201, setup.body); cookie = `nativos_session=${setup.cookies[0]!.value}`;
    await db.pool.query("INSERT INTO inventory_items(id,name,reference,kind,base_unit) VALUES('leche-close','Leche sintética','LECHE-C','raw','unit'),('fresa-close','Fresa sintética','FRESA-C','raw','unit')");
    assert.equal((await call('PUT', '/api/classification/items/leche-close', { category: 'leche' })).statusCode, 200);
    const supplier = (await call('POST', '/api/suppliers', { ...common(), name: 'Proveedor cierre' })).json().id as string;
    const suppliers: Record<string, string> = { centro: supplier, milan: (await call('POST', '/api/suppliers', { ...common('milan'), name: 'Proveedor cierre Milán' })).json().id };
    const buy = (branchId: string, quantity: string, unitPrice: string) => call('POST', '/api/purchases', { ...common(branchId), supplierId: suppliers[branchId], warehouseId: `${branchId}-venta`, purchasedOn: today,
      paymentMethod: 'transferencia', paidAmount: String(Number(quantity) * Number(unitPrice)), lines: [{ itemId: 'leche-close', quantity, unit: 'unit', conversion: null, unitPrice }] });
    assert.equal((await buy('centro', '10', '3000')).statusCode, 200);
    assert.equal((await buy('milan', '4', '3000')).statusCode, 200);
    const rent = await call('POST', '/api/purchases', { ...common(), supplierId: supplier, purchasedOn: today, paymentMethod: 'transferencia', paidAmount: '500000',
      expenseLines: [{ concept: 'Arriendo', category: 'Arriendo más administración', lineTotal: '500000' }] });
    assert.equal(rent.statusCode, 200, rent.body);

    await t.test('El mes en curso no se cierra', async () => {
      const r = await call('POST', '/api/projections/close', { branchId: 'centro', month });
      assert.equal(r.statusCode, 409, r.body); assert.equal(r.json().code, 'month_open');
      assert.equal((await get(`/api/projections?branchId=centro&month=${month}`)).canClose, false);
    });

    await t.test('Cerrar congela el mes; lo que se registre después no lo cambia hasta reabrir', async () => {
      clock = new Date(`${next}-05T17:00:00Z`);
      assert.equal((await call('PUT', '/api/projections/inputs', { branchId: 'centro', month, employees: 5 })).statusCode, 200);
      const before = await get(`/api/projections?branchId=centro&month=${month}`);
      assert.equal(before.canClose, true); assert.equal(before.closed, false); assert.equal(before.partial, false);
      const closed = await call('POST', '/api/projections/close', { branchId: 'centro', month });
      assert.equal(closed.statusCode, 200, closed.body);
      assert.equal(closed.json().closed, true); assert.equal(closed.json().closes.centro.closedBy, 'Dueño Cierre');
      assert.equal(closed.json().profitAndLoss.compras, 30000); assert.equal(closed.json().calculator.fields.inventario, 30000);
      assert.equal((await call('POST', '/api/projections/close', { branchId: 'centro', month })).json().code, 'month_closed');
      assert.equal((await call('PUT', '/api/projections/inputs', { branchId: 'centro', month, employees: 6 })).json().code, 'month_closed');

      // Una compra registrada después con fecha de ese mes no toca el mes cerrado.
      assert.equal((await buy('centro', '2', '3000')).statusCode, 200);
      const frozen = await get(`/api/projections?branchId=centro&month=${month}`);
      assert.equal(frozen.profitAndLoss.compras, 30000); assert.equal(frozen.calculator.fields.numEmpleados, 5);
      // El mes siguiente arranca con el inventario del cierre.
      const after = await get(`/api/projections?branchId=centro&month=${next}`);
      assert.equal(after.inventoryStartFromClose, true); assert.equal(after.profitAndLoss.inventarioInicial, 30000);
      // "Todas" mezcla la copia fija de Centro con Milán en vivo.
      const all = await get(`/api/projections?branchId=all&month=${month}`);
      assert.equal(all.closed, false); assert.equal(all.profitAndLoss.compras, 30000 + 12000);

      assert.equal((await call('POST', '/api/projections/reopen', { branchId: 'centro', month, reason: 'x' })).statusCode, 400);
      const reopened = await call('POST', '/api/projections/reopen', { branchId: 'centro', month, reason: 'Faltaba una compra' });
      assert.equal(reopened.statusCode, 200, reopened.body);
      assert.equal(reopened.json().closed, false); assert.equal(reopened.json().profitAndLoss.compras, 36000);
      assert.equal((await call('POST', '/api/projections/reopen', { branchId: 'centro', month, reason: 'Otra vez' })).json().code, 'month_not_closed');
      // Se puede volver a cerrar; el historial guarda los dos cierres.
      assert.equal((await call('POST', '/api/projections/close', { branchId: 'centro', month })).statusCode, 200);
      assert.equal((await db.pool.query('SELECT count(*)::int AS n FROM projection_month_closes')).rows[0].n, 2);
      assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM audit_events WHERE action LIKE 'projection.%'")).rows[0].n, 3);
    });

    await t.test('Comparar sucursales y mes a mes', async () => {
      const compare = await get(`/api/projections/compare?month=${month}`);
      assert.deepEqual(compare.branches.map((b: { name: string }) => b.name), ['Centro', 'Milán']);
      const [centro, milan] = compare.branches as { profitAndLoss: { compras: number; gastosOp: number }; closed: boolean }[];
      assert.equal(centro!.closed, true); assert.equal(milan!.closed, false);
      assert.equal(compare.total.profitAndLoss.compras, centro!.profitAndLoss.compras + milan!.profitAndLoss.compras);
      assert.equal(compare.total.profitAndLoss.gastosOp, 500000);
      const history = await get('/api/projections/history?branchId=centro');
      // Desde enero de 2027 también trae los meses anteriores a este, hasta 12.
      assert.ok(history.items.length <= 12);
      const latest = history.items.slice(-2);
      assert.deepEqual(latest.map((i: { month: string }) => i.month), [month, next]);
      assert.equal(latest[0].closed, true); assert.equal(latest[1].partial, true);
    });

    await t.test('Proyectar el mes en curso con los meses cerrados', async () => {
      // Día 5 del mes siguiente: 4 días terminados; el arriendo aún no se registra y se proyecta con el del mes cerrado.
      const centro = await get(`/api/projections?branchId=centro&month=${next}`);
      assert.equal(centro.partial, true);
      const input = centro.forecast.input;
      assert.equal(input.elapsedDays, 5); assert.equal(input.completedDays, 4);
      assert.deepEqual(input.referenceMonths, [month]); assert.equal(input.fixedReference.arriendo, 500000);
      const rent = centro.forecast.result.expenses.find((e: { key: string }) => e.key === 'arriendo');
      assert.equal(rent.toDate, 0); assert.equal(rent.projected, 500000); assert.equal(rent.missing, true);
      assert.ok(centro.forecast.result.gastosOp >= 500000);
      // Milán no tiene meses cerrados: los gastos fijos son lo registrado.
      const milan = await get(`/api/projections?branchId=milan&month=${next}`);
      assert.equal(milan.forecast.input.fixedReference, null); assert.deepEqual(milan.forecast.input.referenceMonths, []);
      assert.equal(milan.forecast.input.costRateSource, 'month');
      // Un mes terminado: la base es lo real.
      const past = await get(`/api/projections?branchId=centro&month=${month}`);
      assert.equal(past.forecast.input.completedDays, past.days); assert.equal(past.forecast.result.ventas, past.profitAndLoss.ventas);
      assert.equal(past.forecast.result.totalGastos, past.profitAndLoss.totalGastos);
    });

    await t.test('Exportar a Excel', async () => {
      const r = await call('GET', `/api/projections/export?branchId=centro&month=${month}`);
      assert.equal(r.statusCode, 200);
      assert.match(String(r.headers['content-type']), /spreadsheetml/);
      assert.equal(r.rawPayload.subarray(0, 2).toString(), 'PK');
    });

    await t.test('Margen por producto: receta al último precio de compra contra el precio', async () => {
      const product = await call('POST', '/api/products', { ...common(), type: 'prepared', name: 'Batido sintético', reference: 'PROJ-BATIDO', category: 'Batidos', presentation: '12 onzas', unit: 'unit', price: '10000', tax: null, description: '' });
      assert.equal(product.statusCode, 200, product.body);
      const recipe = (itemId: string, quantity: string) => ({ ...common(), name: 'Receta sintética', instructions: 'Prueba', state: 'active', expectedActiveVersion: 0,
        lines: [{ id: 'line-1', itemId, quantity, unit: 'unit', conversion: null, kind: 'ingredient' }], options: [] });
      assert.equal((await call('POST', `/api/products/${product.json().id}/recipes`, recipe('leche-close', '1'))).statusCode, 200);
      const other = await call('POST', '/api/products', { ...common(), type: 'prepared', name: 'Fresa sintética en vaso', reference: 'PROJ-FRESA', category: 'Frutas', presentation: 'Vaso', unit: 'unit', price: '8000', tax: null, description: '' });
      assert.equal((await call('POST', `/api/products/${other.json().id}/recipes`, recipe('fresa-close', '1'))).statusCode, 200);
      const margins = await get('/api/projections/product-margins?branchId=centro');
      assert.equal(margins.goal, 65);
      const batido = margins.items.find((i: { name: string }) => i.name === 'Batido sintético');
      assert.equal(batido.cost, 3000); assert.equal(Math.round(batido.margin), 70); assert.equal(batido.ok, true);
      const fresa = margins.items.find((i: { name: string }) => i.name === 'Fresa sintética en vaso');
      assert.equal(fresa.cost, null); assert.equal(fresa.ok, null); assert.deepEqual(fresa.missing, ['Fresa sintética']);
      assert.equal((await call('GET', '/api/projections/product-margins?branchId=all')).statusCode, 400);
    });

    await t.test('Solo dueños', async () => {
      const manager = await call('POST', '/api/users', { name: 'Encargado cierre', login: 'manager-close', password, role: 'manager', branchIds: ['centro'], reason: 'Usuario sintético' });
      assert.equal(manager.statusCode, 201, manager.body);
      const login = await call('POST', '/api/login', { login: 'manager-close', password });
      const managerCookie = `nativos_session=${login.cookies[0]!.value}`;
      for (const [method, url, body] of [['GET', `/api/projections/compare?month=${month}`], ['GET', '/api/projections/history?branchId=centro'],
        ['GET', '/api/projections/product-margins?branchId=centro'], ['GET', `/api/projections/export?branchId=centro&month=${month}`],
        ['POST', '/api/projections/reopen', { branchId: 'centro', month, reason: 'No autorizado' }]] as const)
        assert.equal((await call(method, url, body, { cookie: managerCookie })).statusCode, 403, url);
    });

    assert.deepEqual(await findViolations(db.pool), []);
  } finally { await app.close(); await db.stop(); }
});
