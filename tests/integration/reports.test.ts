import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { resolve } from 'node:path';
import fc from 'fast-check';
import ExcelJS from 'exceljs';
import { propertyOptions } from '../property-options.ts';
import { startLocalPostgres } from '../../scripts/local-postgres.ts';
import { migrate } from '../../src/server/db.ts';
import { createApp } from '../../src/server/app.ts';

function zipEntry(file: Buffer, target: string) { let offset = 0; while (file.readUInt32LE(offset) === 0x04034b50) { const size = file.readUInt32LE(offset + 18); const nameSize = file.readUInt16LE(offset + 26); const extraSize = file.readUInt16LE(offset + 28); const name = file.subarray(offset + 30, offset + 30 + nameSize).toString(); const start = offset + 30 + nameSize + extraSize; if (name === target) return inflateRawSync(file.subarray(start, start + size)).toString(); offset = start + size; } throw new Error('Entrada XLSX no encontrada.'); }

async function loadWorkbook(payload: Buffer) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Uint8Array.from(payload).buffer);
  return workbook;
}

function workbookContext(workbook: ExcelJS.Workbook) {
  const fields = new Map<string, string>();
  workbook.getWorksheet('Contexto')!.eachRow(row => fields.set(row.getCell(1).text, row.getCell(2).text));
  return fields;
}

test('AC-008-01/03 (propiedad): cambiar el tamaño de página conserva todas las filas de Caja y del Excel', { timeout: 120_000 }, async () => {
  const db = await startLocalPostgres(resolve('.local/reports-test-' + randomUUID()), { password: randomBytes(32).toString('hex') }); const app = await createApp({ pool: db.pool, origin: 'http://127.0.0.1:4350' });
  try {
    await migrate(db.pool); const password = randomBytes(24).toString('base64url'); const setup = await app.inject({ method: 'POST', url: '/api/setup', payload: { name: 'Dueño Informes', login: 'owner-reports', password }, headers: { host: '127.0.0.1:4350', 'x-nativos-request': '1' } }); assert.equal(setup.statusCode, 201, setup.body); const cookie = `nativos_session=${setup.cookies[0]!.value}`;
    const actor = (await db.pool.query("SELECT id FROM app_users WHERE login='owner-reports'")).rows[0].id; const now = new Date();
    for (let index = 0; index < 120; index++) await db.pool.query('INSERT INTO pos_shifts(id,device_id,branch_id,actor_id,opening_cash,opened_at,closed_at,expected,counted,difference) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [`shift-${String(index).padStart(3, '0')}`, 'centro-caja', 'centro', actor, '0', now, now, String(index), String(index), '0']);
    const headers = { host: '127.0.0.1:4350', cookie }; const page = await app.inject({ method: 'GET', url: '/api/reports/cash?branchId=centro&limit=20', headers }); assert.equal(page.statusCode, 200, page.body); assert.equal(page.json().items.length, 20); assert.ok(page.json().nextCursor);
    assert.equal(page.json().context.lastSynchronizedAt.centro, null);
    await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 100 }), async limit => {
      const remaining = new Set(Array.from({ length: 120 }, (_, index) => `shift-${String(index).padStart(3, '0')}`));
      let cursor: string | null = null;
      do {
        const query = new URLSearchParams({ branchId: 'centro', limit: String(limit) });
        if (cursor) query.set('after', cursor);
        const result = await app.inject({ url: '/api/reports/cash?' + query, headers });
        assert.equal(result.statusCode, 200, result.body);
        const { items, nextCursor } = result.json() as { items: { id: string }[]; nextCursor: string | null };
        assert.ok(items.length > 0 && items.length <= limit);
        for (const item of items) assert.ok(remaining.delete(item.id), `Fila inesperada o repetida: ${item.id}`);
        cursor = nextCursor;
      } while (cursor);
      assert.equal(remaining.size, 0);
    }), { ...propertyOptions(10), examples: [[1], [20], [100]] });
    const movedAt = new Date(now.getTime() + 1000); // el más reciente: primera página (UAT-0912-02)
    await db.pool.query("INSERT INTO pos_cash_movements(id,shift_id,device_id,branch_id,actor_id,class,payment_method,amount,cash_delta,reason,occurred_at,data) VALUES('report-cash-movement','shift-000','centro-caja','centro',$1,'expense','cash','3000','-3000','Gasto sintético',$2,'{}')", [actor, movedAt]);
    const cashWithMovement = await app.inject({ method: 'GET', url: '/api/reports/cash?branchId=centro&limit=100', headers }); assert.equal(cashWithMovement.statusCode, 200, cashWithMovement.body); assert.deepEqual(cashWithMovement.json().items.find((item: { id: string }) => item.id === 'report-cash-movement'), { id: 'report-cash-movement', kind: 'movement', shiftId: 'shift-000', branchId: 'centro', class: 'expense', paymentMethod: 'cash', amount: '3000.000000', cashDelta: '-3000.000000', reason: 'Gasto sintético', actorName: 'Dueño Informes', occurredAt: movedAt.toISOString() });
    await db.pool.query("INSERT INTO inventory_items(id,name,reference,kind,base_unit) VALUES('report-item','Artículo informe','report-item','raw','unit')");
    await db.pool.query("INSERT INTO inventory_minimums(warehouse_id,item_id,minimum) VALUES('centro-venta','report-item','12')");
    const inventory = await app.inject({ method: 'GET', url: '/api/reports/inventory?branchId=centro', headers }); assert.equal(inventory.statusCode, 200, inventory.body); assert.deepEqual(inventory.json().items, [{ id: 'centro-venta:report-item', warehouseId: 'centro-venta', warehouse: 'Bodega de venta', itemId: 'report-item', name: 'Artículo informe', reference: 'report-item', unit: 'unit', quantity: '0.000000', minimum: '12.000000' }]);
    // Informes → Inventario: resumen de lo que necesita atención (0 < 12 = bajo mínimo).
    assert.deepEqual(inventory.json().summary, { items: 1, negative: 0, low: 1, ok: 0, noMinimum: 0 });
    const exported = await app.inject({ method: 'GET', url: '/api/reports/cash/export?branchId=centro', headers }); assert.equal(exported.statusCode, 200, exported.body); assert.match(String(exported.headers['content-type']), /spreadsheetml/); const data = Buffer.from(exported.rawPayload); assert.equal(data.subarray(0, 2).toString(), 'PK'); const worksheet = zipEntry(data, 'xl/worksheets/sheet2.xml'); assert.equal((worksheet.match(/<row /g) ?? []).length, 122);
  } finally { await app.close(); await db.stop(); }
});

test('AC-008-02/04/06 y AC-022-01 (propiedad): ventas y devoluciones conservan su detalle histórico y su fecha local', { timeout: 120_000 }, async () => {
  const db = await startLocalPostgres(resolve('.local/reports-filters-test-' + randomUUID()), { password: randomBytes(32).toString('hex') }); const app = await createApp({ pool: db.pool, origin: 'http://127.0.0.1:4351' });
  try {
    await migrate(db.pool); const password = randomBytes(24).toString('base64url'); const setup = await app.inject({ method: 'POST', url: '/api/setup', payload: { name: 'Dueño Informes', login: 'owner-report-filters', password }, headers: { host: '127.0.0.1:4351', 'x-nativos-request': '1' } }); assert.equal(setup.statusCode, 201, setup.body); const cookie = `nativos_session=${setup.cookies[0]!.value}`;
    const actor = (await db.pool.query("SELECT id FROM app_users WHERE login='owner-report-filters'")).rows[0].id; const now = new Date(); const nowMs = now.getTime();
    await db.pool.query('INSERT INTO pos_shifts(id,device_id,branch_id,actor_id,opening_cash,opened_at,closed_at,expected,counted,difference) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', ['report-shift', 'centro-caja', 'centro', actor, '0', now, now, '0', '0', '0']);
    const originalLine = { id: 'line-report', productId: 'product-report', name: 'Batido histórico', presentation: '16 onz', options: ['Leche de avena'], quantity: '2', amount: '400' };
    const sale = { id: 'report-sale', receiptNumber: 'report-receipt', customer: { id: 'customer-report' }, lines: [originalLine, { id: 'line-other', productId: 'product-other', name: 'Producto no devuelto', quantity: '1', amount: '600' }], products: '1000', discount: '100', loyalty: { redeemedAmount: '25' }, tipPaid: '50', shippingPaid: '75', cashApplied: '500', payments: [{ method: 'cash', applied: '500' }, { method: 'nequi', applied: '500' }] };
    await db.pool.query('INSERT INTO pos_sales(id,order_id,shift_id,device_id,branch_id,actor_id,receipt_number,data,cash_applied,occurred_at,review_required) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', ['report-sale', 'report-order', 'report-shift', 'centro-caja', 'centro', actor, 'report-receipt', JSON.stringify(sale), '500', now, false]);
    const returnedLine = { lineId: originalLine.id, quantity: '1', amount: '170', recoverable: false };
    const refund = { lines: [returnedLine], total: '200', tip: '10', shipping: '20', cashApplied: '-50', payments: [{ method: 'nequi', received: '150' }], occurredAtMs: nowMs };
    await db.pool.query('INSERT INTO pos_refunds(id,sale_id,shift_id,data,cash_applied) VALUES($1,$2,$3,$4,$5)', ['report-refund', 'report-sale', 'report-shift', JSON.stringify(refund), '-50']);
    const headers = { host: '127.0.0.1:4351', cookie }; const result = await app.inject({ method: 'GET', url: '/api/reports/sales?branchId=centro&productId=product-report&customerId=customer-report&paymentMethod=nequi', headers }); assert.equal(result.statusCode, 200, result.body); const body = result.json(); assert.equal(body.items.length, 2); assert.deepEqual(body.items.map((item: { kind: string }) => item.kind).sort(), ['refund', 'sale']); assert.deepEqual(body.totals, { products: '1000', discounts: '100', redemption: '25', tips: '40', shipping: '55', refunds: '200', cash: '450', digital: '350' });
    assert.deepEqual(body.items.find((item: { kind: string }) => item.kind === 'sale').lines, sale.lines);
    const returned = body.items.find((item: { kind: string }) => item.kind === 'refund');
    assert.equal(returned.receiptNumber, sale.receiptNumber);
    assert.deepEqual(returned.lines, [{ ...returnedLine, name: originalLine.name, presentation: originalLine.presentation, options: originalLine.options }]);
    const invalid = await app.inject({ method: 'GET', url: '/api/reports/sales?branchId=centro&supplierId=supplier-report', headers }); assert.equal(invalid.statusCode, 400, invalid.body);
    const cashierPassword = randomBytes(24).toString('base64url'); const cashier = await app.inject({ method: 'POST', url: '/api/users', payload: { name: 'Cajero informes', login: 'cashier-report-filters', password: cashierPassword, role: 'cashier', branchIds: ['centro'], reason: 'Permiso sintético de informes' }, headers: { ...headers, 'x-nativos-request': '1' } }); assert.equal(cashier.statusCode, 201, cashier.body);
    const login = await app.inject({ method: 'POST', url: '/api/login', payload: { login: 'cashier-report-filters', password: cashierPassword }, headers: { host: '127.0.0.1:4351', 'x-nativos-request': '1' } }); assert.equal(login.statusCode, 200, login.body); const cashierHeaders = { host: '127.0.0.1:4351', cookie: `nativos_session=${login.cookies[0]!.value}` };
    const cashierReport = await app.inject({ method: 'GET', url: '/api/reports/sales?branchId=centro&paymentMethod=nequi', headers: cashierHeaders }); assert.equal(cashierReport.statusCode, 200, cashierReport.body); assert.doesNotMatch(cashierReport.body, /cost|margin/i);
    const cashierExport = await app.inject({ method: 'GET', url: '/api/reports/sales/export?branchId=centro&paymentMethod=nequi', headers: cashierHeaders }); assert.equal(cashierExport.statusCode, 200, cashierExport.body); assert.doesNotMatch(Buffer.from(cashierExport.rawPayload).toString('utf8'), /cost|margin/i);
    const salesWorksheet = zipEntry(Buffer.from(cashierExport.rawPayload), 'xl/worksheets/sheet2.xml');
    assert.equal((salesWorksheet.match(/Batido histórico/g) ?? []).length, 2);
    const salesBook = await loadWorkbook(cashierExport.rawPayload);
    const salesContext = workbookContext(salesBook);
    assert.equal(salesContext.get('Informe'), 'Ventas');
    assert.equal(salesContext.get('Cobertura'), 'Operaciones sincronizadas');
    assert.equal(salesContext.get('Zona horaria del informe'), 'America/Bogota');
    assert.equal(salesContext.get('Moneda'), 'COP');
    assert.equal(salesContext.get('Filtro: Medio de pago'), 'nequi');
    assert.equal(salesContext.get('Última sincronización (UTC) · Centro'), 'Sin confirmar');
    const salesHeaders = salesBook.getWorksheet('Datos')!.getRow(1).values;
    assert.ok(Array.isArray(salesHeaders) && ['Comprobante', 'Detalle de productos', 'Pagos'].every(label => salesHeaders.includes(label)));

    let trial = 0;
    await fc.assert(fc.asyncProperty(
      fc.array(fc.record({ name: fc.constantFrom('Café', 'Batido', 'Piña'), presentation: fc.constantFrom('Vaso', '12 onzas', 'Unidad'),
        quantity: fc.integer({ min: 2, max: 10 }) }), { minLength: 2, maxLength: 6 }),
      fc.nat(), fc.integer({ min: 0, max: 1000 }),
      async (entries, selected, offset) => {
        const id = `history-trial-${++trial}`;
        const midnight = Date.UTC(2024, 0, trial, 5);
        const day = new Date(midnight).toISOString().slice(0, 10);
        const lines = entries.map(({ name, presentation, quantity }, index) => ({ ...originalLine,
          id: `${id}-line-${index}`, productId: `${id}-product-${index}`, name: `${name} histórico ${id}-${index}`, presentation,
          quantity: String(quantity), amount: String(100 * quantity), options: [index % 2 ? 'Sin hielo' : 'Leche de avena'],
        }));
        const returned = lines[selected % lines.length]!;
        const resultLine = { ...returnedLine, lineId: returned.id, amount: '100' };
        const receipt = `${id}-recibo`;
        await db.pool.query(`INSERT INTO pos_sales(id,order_id,shift_id,device_id,branch_id,actor_id,receipt_number,data,cash_applied,occurred_at,review_required)
          VALUES($1,$2,'report-shift','centro-caja','centro',$3,$4,$5,0,$6,false)`, [id, `${id}-order`, actor, receipt,
          { ...sale, id, receiptNumber: receipt, lines }, new Date(midnight - 1)]);
        const refundId = `${id}-refund`;
        await db.pool.query("INSERT INTO pos_refunds VALUES($1,$2,'report-shift',$3,0)", [refundId, id,
          { ...refund, id: refundId, lines: [resultLine], occurredAtMs: midnight + offset }]);
        const query = new URLSearchParams({ branchId: 'centro', productId: returned.productId, from: day, to: day });
        const daily = await app.inject({ url: '/api/reports/sales?' + query, headers });
        assert.equal(daily.statusCode, 200, daily.body);
        assert.equal(daily.json().items.length, 1);
        const [row] = daily.json().items;
        assert.equal(row.id, refundId);
        assert.equal(row.receiptNumber, receipt);
        assert.deepEqual(row.lines, [{ ...resultLine, name: returned.name, presentation: returned.presentation, options: returned.options }]);
        query.delete('from'); query.delete('to');
        const full = await app.inject({ url: '/api/reports/sales?' + query, headers });
        assert.equal(full.statusCode, 200, full.body);
        assert.deepEqual(full.json().items.find((row: { kind: string }) => row.kind === 'sale')?.lines, lines);
        const excel = await app.inject({ url: '/api/reports/sales/export?' + query, headers });
        assert.equal(excel.statusCode, 200, excel.body);
        const sheet = zipEntry(excel.rawPayload, 'xl/worksheets/sheet2.xml');
        for (const line of lines) assert.equal(sheet.split(line.name).length - 1, line.id === returned.id ? 2 : 1);
      }), propertyOptions(8));

    // AC-022-01: Bogotá's midnight and the previous refund's cumulative rounding.
    const historical = { ...sale, id: 'historic-sale', branchId: 'centro', sellerId: 'historic-seller',
      lines: [{ ...originalLine, quantity: '3', amount: '1000.000001' }] };
    await db.pool.query(`INSERT INTO pos_sales(id,order_id,shift_id,device_id,branch_id,actor_id,receipt_number,data,cash_applied,occurred_at,review_required)
      VALUES('historic-sale','historic-order','report-shift','centro-caja','centro',$1,'historic-receipt',$2,0,'2025-02-01T12:00:00Z',false)`, [actor, historical]);
    const start = Date.parse('2025-02-13T05:00:00Z');
    const end = Date.parse('2025-02-14T05:00:00Z');
    for (const [id, occurredAtMs, lines] of [
      ['prior', start - 1, [returnedLine]], ['first', start, [returnedLine]],
      ['last', String(end - 1).padStart(15, ' '), []], ['later', end, [returnedLine]],
    ] as const) {
      await db.pool.query("INSERT INTO pos_refunds VALUES($1,'historic-sale','report-shift',$2,0)",
        [id, { id, occurredAtMs, lines, total: '170', tip: '0', shipping: '0', cashApplied: '0', payments: [{ method: 'nequi', received: '170' }] }]);
    }
    const range = '?branchId=centro&from=2025-02-13&to=2025-02-13';
    const day = await app.inject({ url: '/api/reports/sales' + range, headers: cashierHeaders });
    assert.equal(day.statusCode, 200, day.body);
    assert.deepEqual(day.json().items.map((row: { id: string; occurredAt: string }) => [row.id, row.occurredAt]),
      [['last', new Date(end - 1).toISOString()], ['first', new Date(start).toISOString()]]); // lo más reciente primero (UAT-0912-02)
    assert.equal(day.json().totals.refunds, '340');
    const dayExcel = await app.inject({ url: '/api/reports/sales/export' + range + '&limit=1', headers: cashierHeaders });
    assert.equal(dayExcel.statusCode, 200, dayExcel.body);
    assert.equal((zipEntry(dayExcel.rawPayload, 'xl/worksheets/sheet2.xml').match(/<row /g) ?? []).length, 3);
    const sellers = await app.inject({ url: '/api/reports/sellers' + range, headers });
    assert.equal(sellers.statusCode, 200, sellers.body);
    assert.equal(sellers.json().items[0].refundCount, 2);
    assert.equal(sellers.json().totals.products, '-333.333333');
    const sync = '2025-02-13T18:00:00.000Z';
    await db.pool.query(
      "INSERT INTO pos_terminals(device_id,installation_id,token_hash,last_sync_at) VALUES('milan-caja','synthetic-report','synthetic',$1)",
      [sync],
    );
    const sellersExcel = await app.inject({ url: '/api/reports/sellers/export' + range.replace('branchId=centro', 'branchId=all'), headers });
    assert.equal(sellersExcel.statusCode, 200, sellersExcel.body);
    const sellersBook = await loadWorkbook(sellersExcel.rawPayload);
    const sellersContext = workbookContext(sellersBook);
    assert.equal(sellersContext.get('Informe'), 'Ventas por vendedor');
    assert.equal(sellersContext.get('Última sincronización (UTC) · Centro'), 'Sin confirmar');
    assert.equal(sellersContext.get('Última sincronización (UTC) · Milán'), sync);
    const sellerData = sellersBook.getWorksheet('Datos')!;
    const columns = new Map<string, number>();
    sellerData.getRow(1).eachCell((cell, index) => columns.set(cell.text, index));
    assert.ok(columns.has('Número de devoluciones') && columns.has('Productos'));
    assert.equal(sellerData.getRow(2).getCell(columns.get('Número de devoluciones')!).text, '2');
    assert.equal(sellerData.getRow(2).getCell(columns.get('Productos')!).text, '-333.333333');
  } finally { await app.close(); await db.stop(); }
});

test('AC-006-10/11 Administración consulta el cierre completo de un turno, igual al comprobante de la Caja', { timeout: 120_000 }, async () => {
  const db = await startLocalPostgres(resolve('.local/reports-shift-' + randomUUID()), { password: randomBytes(32).toString('hex') }); const app = await createApp({ pool: db.pool, origin: 'http://127.0.0.1:4352' });
  try {
    await migrate(db.pool);
    const setup = await app.inject({ method: 'POST', url: '/api/setup', payload: { name: 'Dueño Turnos', login: 'owner-shifts', password: randomBytes(24).toString('base64url') }, headers: { host: '127.0.0.1:4352', 'x-nativos-request': '1' } }); assert.equal(setup.statusCode, 201, setup.body);
    const headers = { host: '127.0.0.1:4352', cookie: `nativos_session=${setup.cookies[0]!.value}` }; const actor = setup.json().actorId as string;
    const opened = new Date('2026-12-10T13:00:00Z'), soldAt = new Date('2026-12-10T14:00:00Z'), movedAt = new Date('2026-12-10T15:00:00Z'), closedAt = new Date('2026-12-10T22:00:00Z');
    await db.pool.query("INSERT INTO pos_shifts(id,device_id,branch_id,actor_id,opening_cash,opened_at) VALUES('turno-abierto','centro-caja','centro',$1,'100000',$2)", [actor, opened]);
    const sale = (id: string, cash: string, nequi: string) => ({ id, orderId: 'o-' + id, receiptNumber: 'R-' + id, occurredAtMs: soldAt.getTime(), actorName: 'Dueño Turnos', products: String(Number(cash) + Number(nequi)), total: String(Number(cash) + Number(nequi)), discount: '0', tip: '0', shipping: '0', tipPaid: '0', shippingPaid: '0', change: '0', cashApplied: cash, payments: [{ method: 'cash', applied: cash }, { method: 'nequi', applied: nequi }], lines: [] });
    await db.pool.query("INSERT INTO pos_sales(id,order_id,shift_id,device_id,branch_id,actor_id,receipt_number,data,cash_applied,occurred_at,review_required) VALUES('venta-1','o-venta-1','turno-abierto','centro-caja','centro',$1,'R-venta-1',$2,'20000',$3,false)", [actor, JSON.stringify(sale('venta-1', '20000', '15000')), soldAt]);
    await db.pool.query("INSERT INTO pos_cash_movements(id,shift_id,device_id,branch_id,actor_id,class,payment_method,amount,cash_delta,reason,occurred_at,data) VALUES('retiro-1','turno-abierto','centro-caja','centro',$1,'withdrawal','cash','5000','-5000','Pago domicilio',$2,'{}')", [actor, movedAt]);
    const open = await app.inject({ url: '/api/shifts/turno-abierto/report', headers }); assert.equal(open.statusCode, 200, open.body);
    const preview = open.json(); assert.ok(preview.viewedAtMs >= opened.getTime()); assert.equal(preview.shift.closedAtMs, null);
    assert.equal(preview.shift.expected, '115000'); assert.equal(preview.totals.sales, '35000'); assert.equal(preview.totals.withdrawal, '5000');
    assert.deepEqual(preview.movements.map((m: { kind: string }) => m.kind), ['sale', 'withdrawal']);
    assert.equal(preview.payments.find((p: { method: string }) => p.method === 'nequi').sales, '15000');
    // Turno abierto en otro navegador: el administrador consulta sus comprobantes sincronizados desde el servidor.
    const sales = await app.inject({ url: '/api/shifts/turno-abierto/sales', headers }); assert.equal(sales.statusCode, 200, sales.body);
    assert.deepEqual(sales.json().items.map((item: { id: string; receiptNumber: string; total: string }) => [item.id, item.receiptNumber, item.total]), [['venta-1', 'R-venta-1', '35000']]);
    assert.equal((await app.inject({ url: '/api/shifts/no-existe/sales', headers })).statusCode, 404);
    assert.equal((await app.inject({ url: '/api/shifts/turno-abierto/sales', headers: { host: '127.0.0.1:4352' } })).statusCode, 401);
    await db.pool.query("UPDATE pos_shifts SET closed_at=$1,counted='114000',expected='115000',difference='-1000' WHERE id='turno-abierto'", [closedAt]);
    const closed = await app.inject({ url: '/api/shifts/turno-abierto/report', headers }); assert.equal(closed.statusCode, 200, closed.body);
    const receipt = closed.json(); assert.equal(receipt.viewedAtMs, undefined); assert.equal(receipt.shift.counted, '114000'); assert.equal(receipt.shift.difference, '-1000'); assert.equal(receipt.shift.closedAtMs, closedAt.getTime());
    assert.equal(receipt.shift.actorName, 'Dueño Turnos'); assert.equal(receipt.totals.net, '30000');
    const listed = await app.inject({ url: '/api/reports/cash?branchId=centro', headers }); assert.equal(listed.statusCode, 200, listed.body);
    assert.equal(listed.json().items.find((item: { id: string }) => item.id === 'turno-abierto').actorName, 'Dueño Turnos');
    assert.equal((await app.inject({ url: '/api/shifts/no-existe/report', headers })).statusCode, 404);
    assert.equal((await app.inject({ url: '/api/shifts/turno-abierto/report', headers: { host: '127.0.0.1:4352' } })).statusCode, 401);
  } finally { await app.close(); await db.stop(); }
});
