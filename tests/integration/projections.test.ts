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
import { monthProjection } from '../../src/server/projections-api.ts';
import { payloadHash } from '../../src/pos-crypto.ts';
import { upgradeOrder, emptyLine } from '../../src/orders-domain.ts';
import type { OrderEvent, SaleV2 } from '../../src/orders-domain.ts';
import type { Operation } from '../../src/contracts.ts';
import type { PosEvent, Signed, Snapshot } from '../../src/pos-domain.ts';
import { EXPENSE_CATEGORIES, COST_CATEGORIES } from '../../src/classification.ts';
import { calculatorFields, calculatorResults, daysInMonth, FIXED_EXPENSES, forecastMonth, profitAndLoss } from '../../src/projections.ts';

// Leo 14-12-2026, fase 2 de la calculadora de proyecciones: el mes real de cada sucursal.
// Ventas sin propinas y con domicilios; gastos y compras por categoría; costo = inventario inicial + compras − final.
test('Proyecciones del mes con datos reales de la sucursal', { timeout: 240_000 }, async t => {
  const db = await startLocalPostgres(resolve('.local/projections-' + randomUUID()), { password: randomBytes(32).toString('hex') });
  await migrate(db.pool);
  const app = await createApp({ pool: db.pool, origin: 'http://127.0.0.1:4361', notificationScheduler: false });
  const password = randomBytes(24).toString('base64url'); let cookie = '', token = '', actorId = '';
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object, headers: Record<string, string> = {}) => app.inject({ method, url,
    headers: { host: '127.0.0.1:4361', cookie, 'x-nativos-request': '1', 'x-pos-token': token, ...headers }, ...(payload ? { payload } : {}) });
  let signed: Signed, snapshot: Snapshot, sequence = 0, previousOperationId: string | null = null;
  const send = async (event: OrderEvent | PosEvent, version: Operation['payloadVersion']) => {
    const payload = JSON.stringify(event); const operation: Operation = { version: 1, operationId: randomUUID(), deviceId: 'centro-caja',
      branchId: 'centro', actorId, sequence: sequence + 1, previousOperationId, payloadHash: payloadHash(payload), payloadVersion: version };
    const result = await call('POST', '/api/pos/sync', { operation, payload, signed });
    if (result.statusCode === 200) { sequence++; previousOperationId = operation.operationId; }
    return result;
  };
  const common = () => ({ branchId: 'centro', operationId: randomUUID(), reason: 'Dato sintético de proyecciones' });
  const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota', year: 'numeric', month: '2-digit' }).format(new Date());
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date());
  try {
    const setup = await call('POST', '/api/setup', { name: 'Dueño Proyecciones', login: 'owner-projections', password });
    assert.equal(setup.statusCode, 201, setup.body); actorId = setup.json().actorId; cookie = `nativos_session=${setup.cookies[0]!.value}`;
    const product = await call('POST', '/api/products', { ...common(), type: 'finished', name: 'Jugo sintético', reference: 'PROJ-JUGO',
      category: 'Pruebas', presentation: 'Unidad', unit: 'unit', price: '10000', tax: null, description: '' });
    assert.equal(product.statusCode, 200, product.body); const productId = product.json().id as string;
    const enrolled = await call('POST', '/api/pos/enroll', { deviceId: 'centro-caja', installationId: randomUUID() });
    assert.equal(enrolled.statusCode, 200, enrolled.body); token = enrolled.json().token;
    ({ signed, snapshot } = (await call('POST', '/api/pos/authorize', { deviceId: 'centro-caja', previous: null })).json());
    const shiftId = randomUUID();
    assert.equal((await send({ kind: 'shift.open', shiftId, openingCash: '100000', occurredAtMs: Date.now() }, 1)).statusCode, 200);

    await t.test('Ventas: sin propinas, con domicilios y menos devoluciones', async () => {
      const sell = async (quantity: string, tip: string, shipping: string) => {
        const delivery = shipping !== '0';
        const order = { ...upgradeOrder({ id: randomUUID(), revision: 0, snapshotId: snapshot.id, lines: [] }),
          lines: [emptyLine({ id: randomUUID(), productId, snapshotId: snapshot.id, quantity, optionIds: [] })],
          mode: delivery ? 'delivery' as const : 'counter' as const, address: delivery ? 'Dirección sintética' : '', shipping };
        const saved = await send({ kind: 'order.save', order, shiftId: null, occurredAtMs: Date.now() }, 2); assert.equal(saved.statusCode, 200, saved.body);
        const sale = await send({ kind: 'sale.split', orderId: order.id, revision: 1, selection: [{ lineId: order.lines[0]!.id, quantity }],
          customerId: null, tip: { kind: 'amount', value: tip }, shipping, payments: [{ method: 'cash', received: '100000' }], shiftId, occurredAtMs: Date.now() } as OrderEvent, 2);
        assert.equal(sale.statusCode, 200, sale.body);
        return (await db.pool.query<{ data: SaleV2 }>('SELECT data FROM pos_sales WHERE order_id=$1', [order.id])).rows[0]!.data;
      };
      const delivery = await sell('1', '1000', '3000');
      assert.equal(Number(delivery.total), 14000); assert.equal(Number(delivery.tipPaid), 1000);
      const counter = await sell('2', '0', '0');
      const refund = await send({ kind: 'sale.refund', saleId: counter.id, lines: [{ lineId: counter.lines[0]!.id, quantity: '1', recoverable: false }],
        tip: '0', shipping: '0', payments: [{ method: 'cash', received: '10000' }], reason: 'Devolución sintética', shiftId, occurredAtMs: Date.now() } as OrderEvent, 2);
      assert.equal(refund.statusCode, 200, refund.body);
      const result = (await call('GET', `/api/projections?branchId=centro&month=${month}`)).json();
      // 14.000 − 1.000 de propina (el domicilio sí cuenta) + 20.000 − 10.000 devueltos.
      assert.equal(result.calculator.fields.ventasMes, 23000);
      assert.deepEqual(result.counts, { sales: 2, refunds: 1 });
      assert.equal(result.partial, true); assert.equal(result.days, daysInMonth(month));
    });

    await t.test('Gastos de Compras y de la Caja caen en su fila; lo no clasificado va a "Otros gastos" y se avisa', async () => {
      const supplier = (await call('POST', '/api/suppliers', { ...common(), name: 'Proveedor proyecciones' })).json().id as string;
      const expense = (category: string, lineTotal: string) => call('POST', '/api/purchases', { ...common(), supplierId: supplier, purchasedOn: today,
        paymentMethod: 'transferencia', paidAmount: lineTotal, expenseLines: [{ concept: 'Gasto sintético', category, lineTotal }] });
      for (const [category, total] of [['Arriendo más administración', '500000'], ['Nómina', '300000'], ['Gas', '4000'], ['Varios', '700'], ['Gastos financieros', '1500']] as const)
        assert.equal((await expense(category, total)).statusCode, 200);
      assert.equal((await call('PUT', '/api/classification/expense-aliases', { text: 'gas', category: 'servicios' })).statusCode, 200);
      const movement = (amount: string, category?: string, reversesMovementId: string | null = null) => send({ kind: 'cash.movement', shiftId, movementId: randomUUID(),
        class: reversesMovementId ? 'correction' : 'expense', method: 'cash', amount, reason: 'Gasto sintético', reversesMovementId, occurredAtMs: Date.now(), ...(category ? { category } : {}) } as PosEvent, 1);
      assert.equal((await movement('8000', 'aseo')).statusCode, 200);
      assert.equal((await movement('2000')).statusCode, 200);
      assert.equal((await movement('50000', 'mantenimiento')).statusCode, 200);
      const wrong = (await db.pool.query<{ id: string }>("SELECT id FROM pos_cash_movements WHERE amount=50000")).rows[0]!.id;
      assert.equal((await movement('50000', undefined, wrong)).statusCode, 200);

      const result = (await call('GET', `/api/projections?branchId=centro&month=${month}`)).json();
      const gastos = Object.fromEntries(result.calculator.fields.gastos.map((g: { key: string; value: number }) => [g.key, g.value]));
      assert.equal(gastos.arriendo, 500000); assert.equal(gastos.nomina, 300000); assert.equal(gastos.servicios, 4000);
      assert.equal(gastos.aseo, 8000); assert.equal(gastos.mantenimiento, 0, 'el gasto corregido no cuenta');
      assert.equal(gastos.otrosGastos, 2700); assert.equal(gastos.gastosFinancieros, 1500);
      assert.equal(result.warnings.unclassifiedExpenses, 2700);
      assert.equal(result.calculator.results.gastosOp, 814700); assert.equal(result.calculator.results.gastosNoOp, 1500);
    });

    await t.test('Compras por tipo de costo del artículo e inventario al inicio y al final', async () => {
      await db.pool.query("INSERT INTO inventory_items(id,name,reference,kind,base_unit) VALUES('leche-proj','Leche sintética','LECHE-P','raw','unit'),('vaso-proj','Vaso sintético','VASO-P','consumable','unit')");
      assert.equal((await call('PUT', '/api/classification/items/leche-proj', { category: 'leche' })).statusCode, 200);
      const supplier = (await call('POST', '/api/suppliers', { ...common(), name: 'Proveedor de insumos' })).json().id as string;
      const bought = await call('POST', '/api/purchases', { ...common(), supplierId: supplier, warehouseId: 'centro-venta', purchasedOn: today, paymentMethod: 'transferencia', paidAmount: '31000',
        lines: [{ itemId: 'leche-proj', quantity: '10', unit: 'unit', conversion: null, unitPrice: '3000' }, { itemId: 'vaso-proj', quantity: '5', unit: 'unit', conversion: null, unitPrice: '200' }] });
      assert.equal(bought.statusCode, 200, bought.body);
      const used = await call('POST', '/api/warehouses/centro-venta/internal-consumptions', { ...common(), lines: [{ itemId: 'leche-proj', quantity: '4', unit: 'unit', conversion: null }] });
      assert.equal(used.statusCode, 200, used.body);

      const result = (await call('GET', `/api/projections?branchId=centro&month=${month}`)).json();
      const costos = Object.fromEntries(result.calculator.fields.costos.map((c: { key: string; value: number }) => [c.key, c.value]));
      assert.equal(costos.leche, 30000); assert.equal(costos.otrosCostos, 1000); assert.equal(result.warnings.unclassifiedPurchases, 1000);
      // Quedan 6 leches a 3.000 y 5 vasos a 200; el mes empezó sin inventario.
      assert.equal(result.calculator.fields.inventario, 19000);
      assert.equal(result.profitAndLoss.inventarioInicial, 0); assert.equal(result.profitAndLoss.compras, 31000);
      assert.equal(result.profitAndLoss.costoVendido, 12000);
      // Regresión (CI de Windows, 15-12): el reloj del proceso puede ir unos milisegundos detrás de la base; lo ya registrado igual cuenta.
      // En el primer minuto del mes, un minuto atrás todavía es el mes anterior: el reloj no pasa del inicio de este.
      const monthStart = Date.parse(`${month}-01T00:00:00-05:00`);
      const behind = await monthProjection(db.pool, ['centro'], month, new Date(Math.max(monthStart, Date.now() - 60_000)));
      assert.equal(behind.calculator.fields.inventario, 19000);
      // El mes siguiente arranca con el inventario con que cerró este, al último precio de compra.
      const [y, m] = month.split('-').map(Number) as [number, number];
      const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
      const later = await monthProjection(db.pool, ['centro'], next, new Date(`${next}-05T17:00:00Z`));
      assert.equal(later.profitAndLoss.inventarioInicial, 19000); assert.equal(later.profitAndLoss.compras, 0);
      assert.equal(later.calculator.fields.ventasMes, 0); assert.equal(later.profitAndLoss.costoVendido, 0);
    });

    await t.test('Número de empleados por sucursal y mes; "Todas" suma solo si las dos lo tienen', async () => {
      assert.equal((await call('GET', `/api/projections?branchId=centro&month=${month}`)).json().calculator.fields.numEmpleados, null);
      assert.equal((await call('PUT', '/api/projections/inputs', { branchId: 'centro', month, employees: 7 })).statusCode, 200);
      assert.equal((await call('GET', `/api/projections?branchId=centro&month=${month}`)).json().calculator.fields.numEmpleados, 7);
      assert.equal((await call('GET', `/api/projections?branchId=all&month=${month}`)).json().employees, null);
      assert.equal((await call('PUT', '/api/projections/inputs', { branchId: 'milan', month, employees: 3 })).statusCode, 200);
      const all = (await call('GET', `/api/projections?branchId=all&month=${month}`)).json();
      assert.equal(all.employees, 10); assert.deepEqual(all.employeesByBranch, { centro: 7, milan: 3 });
      assert.equal((await call('PUT', '/api/projections/inputs', { branchId: 'centro', month, employees: -1 })).statusCode, 400);
      assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM audit_events WHERE action='classification.projection_input'")).rows[0].n, 2);
    });

    await t.test('Solo dueños; meses desde diciembre de 2026 y nunca futuros', async () => {
      assert.equal((await call('GET', '/api/projections?branchId=centro&month=2026-11')).statusCode, 400);
      assert.equal((await call('GET', '/api/projections?branchId=centro&month=2099-01')).statusCode, 400);
      assert.equal((await call('GET', '/api/projections?branchId=centro&month=2026-13')).statusCode, 400);
      const manager = await call('POST', '/api/users', { name: 'Encargado proyecciones', login: 'manager-projections', password, role: 'manager', branchIds: ['centro'], reason: 'Usuario sintético' });
      assert.equal(manager.statusCode, 201, manager.body);
      const login = await call('POST', '/api/login', { login: 'manager-projections', password }); assert.equal(login.statusCode, 200, login.body);
      const managerCookie = `nativos_session=${login.cookies[0]!.value}`;
      assert.equal((await call('GET', `/api/projections?branchId=centro&month=${month}`, undefined, { cookie: managerCookie })).statusCode, 403);
      assert.equal((await call('PUT', '/api/projections/inputs', { branchId: 'centro', month, employees: 1 }, { cookie: managerCookie })).statusCode, 403);
    });

    assert.deepEqual(await findViolations(db.pool), []);
  } finally { await app.close(); await db.stop(); }
});

// Propiedades del cálculo puro: las fórmulas de la calculadora de la franquicia y la identidad del costo de lo vendido.
test('Propiedad: la calculadora y el estado de resultados cuadran', () => {
  assert.equal(daysInMonth('2026-12'), 31); assert.equal(daysInMonth('2027-02'), 28); assert.equal(daysInMonth('2028-02'), 29);
  const money = fc.integer({ min: 0, max: 50_000_000 });
  const bucket = (keys: string[]) => fc.record(Object.fromEntries(keys.map(k => [k, money])) as Record<string, fc.Arbitrary<number>>);
  fc.assert(fc.property(fc.integer({ min: 28, max: 31 }), money, bucket(EXPENSE_CATEGORIES.map(c => c.key)), bucket(COST_CATEGORIES.map(c => c.key)), money, money,
    (days, sales, expenses, purchases, inventoryStart, inventoryEnd) => {
      const input = { days, sales, employees: 5, expenses, purchases, inventoryStart, inventoryEnd };
      const fields = calculatorFields(input); const r = calculatorResults(fields, days);
      const totalExpenses = Object.values(expenses).reduce((a, b) => a + b, 0); const totalPurchases = Object.values(purchases).reduce((a, b) => a + b, 0);
      assert.equal(r.totalGastos, totalExpenses); assert.equal(r.totalCostos, totalPurchases);
      assert.equal(r.gastosNoOp, expenses.credito! + expenses.gastosLegales! + expenses.gastosFinancieros!);
      // Fórmula de la franquicia: la utilidad bruta suma el inventario, y "utilidad neta − inventario" lo vuelve a quitar.
      assert.equal(r.utilidadBruta, sales - totalPurchases + inventoryEnd);
      assert.equal(r.utilidadNetaMenosInv, sales - totalPurchases - totalExpenses);
      const p = profitAndLoss(input);
      assert.equal(p.costoVendido, inventoryStart + totalPurchases - inventoryEnd);
      assert.equal(p.utilidadNeta, sales - p.costoVendido - totalExpenses);
      // Con el mismo inventario al inicio y al final, las dos vistas dan la misma utilidad.
      if (inventoryStart === inventoryEnd) assert.equal(p.utilidadNeta, r.utilidadNetaMenosInv);
      const share = p.costShare.reduce((a, m) => a + m.value, 0);
      assert.ok(totalPurchases === 0 ? share === 0 : Math.abs(share - 100) < 1e-6);
      for (const m of p.metrics) assert.equal(m.ok, m.comparison === 'lt' ? m.value < m.target : m.value > m.target);
    }), propertyOptions());
});

// Fase 4: la proyección del mes en curso y los escenarios.
test('Propiedad: proyección del mes y escenarios', () => {
  const money = fc.integer({ min: 0, max: 50_000_000 });
  const expensesArb = fc.record(Object.fromEntries(EXPENSE_CATEGORIES.map(c => [c.key, money])) as Record<string, fc.Arbitrary<number>>);
  const fixedArb = fc.option(fc.record(Object.fromEntries(FIXED_EXPENSES.map(k => [k, money])) as Record<string, fc.Arbitrary<number>>), { nil: null });
  const close = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
  fc.assert(fc.property(fc.integer({ min: 28, max: 31 }), fc.integer({ min: 1, max: 31 }), money, money, expensesArb, fc.double({ min: 0, max: 100, noNaN: true }), fixedArb,
    fc.integer({ min: -50, max: 50 }), money,
    (days, dayOfMonth, salesCompleted, salesToday, expenses, costRate, fixedReference, salesChange, rent) => {
      const elapsedDays = Math.min(dayOfMonth, days);
      const input = { days, elapsedDays, completedDays: elapsedDays - 1, salesCompleted, sales: salesCompleted + salesToday, expenses, costRate, fixedReference };
      const base = forecastMonth(input);
      // Sin cambios, el escenario es la proyección.
      assert.deepEqual(forecastMonth(input, { salesChange: 0, expenses: {} }), base);
      // Las ventas proyectadas nunca bajan de lo ya vendido; el costo es su porcentaje.
      assert.ok(base.ventas >= input.sales - 1e-6);
      if (input.completedDays > 0) assert.ok(close(base.ventas, Math.max(input.sales, salesCompleted / input.completedDays * days)));
      assert.ok(close(base.costoVendido, base.ventas * costRate / 100));
      for (const e of base.expenses) {
        assert.ok(e.projected >= e.toDate - 1e-6, e.key);
        if (e.fixed) assert.equal(e.projected, Math.max(e.toDate, fixedReference?.[e.key] ?? 0));
        else assert.ok(close(e.projected, e.toDate / elapsedDays * days));
      }
      assert.ok(close(base.utilidadNeta, base.ventas - base.costoVendido - base.totalGastos));
      // Escenarios: cambiar el arriendo mueve la utilidad peso a peso; subir las ventas la sube si el costo es menor al 100 %.
      const withRent = forecastMonth(input, { expenses: { arriendo: rent } });
      const projectedRent = base.expenses.find(e => e.key === 'arriendo')!.projected;
      assert.ok(close(withRent.utilidadNeta, base.utilidadNeta - (rent - projectedRent)));
      const moved = forecastMonth(input, { salesChange });
      assert.ok(close(moved.ventas, base.ventas * (1 + salesChange / 100)));
      if (salesChange > 0 && costRate < 99 && base.ventas >= 1000) assert.ok(moved.utilidadNeta > base.utilidadNeta);
      // Un mes terminado se proyecta como fue.
      const finished = forecastMonth({ ...input, completedDays: days, elapsedDays: days, salesCompleted: input.sales });
      assert.equal(finished.ventas, input.sales);
      assert.ok(close(finished.totalGastos, Object.values(expenses).reduce((a, b) => a + b, 0)));
      assert.ok(finished.expenses.every(e => !e.missing));
    }), propertyOptions());
});
