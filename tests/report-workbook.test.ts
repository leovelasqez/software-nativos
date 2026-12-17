import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import fc from 'fast-check';
import { reportWorkbook } from '../src/server/report-workbook.ts';
import type { ReportContext } from '../src/server/report-workbook.ts';
import { reportNames } from '../src/report-labels.ts';
import type { ReportKind } from '../src/report-labels.ts';
import { propertyOptions } from './property-options.ts';

// Regresión 4bdc5ea: el Excel de informes mostraba claves técnicas (sellerId, occurredAtMs), identificadores
// de sucursal y el contexto como JSON. Para cualquier informe, sucursales y filas: los encabezados son
// etiquetas legibles y únicas, las sucursales aparecen por nombre y no se pierde ni se altera ninguna fila.
const keys = ['id', 'kind', 'branchId', 'occurredAt', 'occurredAtMs', 'receiptNumber', 'sellerId', 'sellerName',
  'customerId', 'customer', 'supplierId', 'supplier', 'productId', 'warehouseId', 'warehouse', 'itemId', 'item',
  'lines', 'products', 'payments', 'saleCount', 'refundCount', 'refunds', 'total', 'paidAmount', 'pendingAmount',
  'category', 'quantity', 'minimum', 'reason', 'commissionKnown', 'commissionPending', 'tips', 'shipping'];
const text = fc.string({ minLength: 1, maxLength: 20 }).filter(value => value.trim() === value && /^[\p{L}\p{N} .,-]+$/u.test(value));

test('Excel de informes (propiedad): encabezados legibles y únicos, sucursales por nombre y filas intactas', async () => {
  const branchId = fc.stringMatching(/^[a-z][a-z0-9-]{1,10}$/);
  const scenario = fc.record({
    kind: fc.constantFrom(...Object.keys(reportNames) as ReportKind[]),
    // Ids y nombres únicos: dos sucursales con el mismo nombre compartirían la etiqueta de su fila de contexto.
    branches: fc.uniqueArray(fc.tuple(branchId, text), { minLength: 1, maxLength: 4, selector: ([id]) => id }).filter(list => new Set(list.map(([, name]) => name)).size === list.length),
    synced: fc.option(fc.constant('2026-12-08T13:00:00.000Z'), { nil: null }),
    paymentMethod: fc.option(fc.constantFrom('cash', 'nequi'), { nil: null }),
    rows: fc.array(fc.dictionary(fc.constantFrom(...keys), fc.oneof(text, fc.constant(null),
      fc.array(fc.record({ name: text, quantity: fc.constantFrom('1', '2.5') }), { maxLength: 2 })), { minKeys: 1 }), { maxLength: 12 }),
  });
  await fc.assert(fc.asyncProperty(scenario, async ({ kind, branches, synced, paymentMethod, rows }) => {
    const names = new Map(branches);
    const branchIds = branches.map(([id]) => id);
    const context: ReportContext = { kind, branchIds, from: null, to: '2026-12-08', timeZone: 'America/Bogota',
      filters: { productId: null, customerId: null, supplierId: null, paymentMethod, sellerId: null },
      lastSynchronizedAt: Object.fromEntries(branchIds.map((id, index) => [id, index === 0 ? synced : null])) };
    const items = rows.map((row, index) => ({ ...row, id: `fila-${index}` }));
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Uint8Array.from(reportWorkbook(context, names, items, { total: '10' })).buffer);

    const fields = new Map<string, string>();
    workbook.getWorksheet('Contexto')!.eachRow(row => fields.set(row.getCell(1).text, row.getCell(2).text));
    assert.equal(fields.get('Informe'), reportNames[kind]);
    assert.equal(fields.get('Sucursales'), branches.map(([, name]) => name).join(', '));
    assert.equal(fields.get('Desde'), 'Sin límite');
    for (const [id, name] of branches)
      assert.equal(fields.get(`Última sincronización (UTC) · ${name}`), context.lastSynchronizedAt[id] ?? 'Sin confirmar');
    assert.equal(fields.has('Filtro: Medio de pago'), paymentMethod !== null);
    assert.ok(![...fields.keys()].some(key => /^(kind|branchIds|filters|lastSynchronizedAt)$/.test(key)), 'sin claves técnicas en el contexto');

    const sheet = workbook.getWorksheet('Datos')!;
    const columns = [...new Set(items.flatMap(item => Object.keys(item)))];
    const headers = columns.map((_, index) => sheet.getRow(1).getCell(index + 1).text);
    assert.equal(new Set(headers).size, headers.length, `encabezados únicos: ${headers.join(' | ')}`);
    for (const header of headers) assert.doesNotMatch(header, /[a-z][A-Z]|_/, `encabezado técnico: ${header}`);
    assert.equal(sheet.actualRowCount, items.length === 0 ? (columns.length ? 1 : 0) : items.length + 1);
    items.forEach((item, row) => columns.forEach((column, index) => {
      const value = (item as Record<string, unknown>)[column];
      const expected = value === undefined || value === null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
      assert.equal(sheet.getRow(row + 2).getCell(index + 1).text, expected, `${column} de la fila ${row}`);
    }));
  }), propertyOptions(80));
});

// Leo (17-12-2026): el detalle de compras y gastos se exporta como texto legible, una línea por artículo o gasto.
test('Excel de Compras y Gastos de proveedor: el detalle sale legible, no como JSON', async () => {
  const context: ReportContext = { kind: 'purchases', branchIds: ['centro'], from: '2026-12-16', to: '2026-12-16', timeZone: 'America/Bogota',
    filters: { productId: null, customerId: null, supplierId: null, paymentMethod: null, sellerId: null }, lastSynchronizedAt: { centro: null } };
  const items = [{ id: 'c1', supplier: 'ARA', detail: [
    { kind: 'item', name: 'Café molido', quantity: '1', unit: 'paquete', baseUnit: 'g', package: 'Paquete de 250 g', lineTotal: '14000' },
    { kind: 'expense', name: 'Domicilio', category: 'Otros gastos', lineTotal: '6000' }] },
  { id: 'g1', category: 'Nómina', entries: [{ purchasedOn: '2026-12-16', supplier: 'Carolina', concept: 'Turno Erika', lineTotal: '45000' }] }];
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Uint8Array.from(reportWorkbook(context, new Map([['centro', 'Centro']]), items, { total: '1' })).buffer);
  const sheet = workbook.getWorksheet('Datos')!;
  const headers = (sheet.getRow(1).values as unknown[]).slice(1).map(String);
  const cell = (row: number, header: string) => sheet.getRow(row).getCell(headers.indexOf(header) + 1).text;
  assert.deepEqual(headers.filter(h => h === 'Detalle').length, 2);
  assert.equal(cell(2, 'Detalle'), 'Café molido: 1 paquete (Paquete de 250 g) = 14000\nGasto Domicilio (Otros gastos) = 6000');
  assert.equal(sheet.getRow(3).getCell(headers.lastIndexOf('Detalle') + 1).text, '2026-12-16 Carolina: Turno Erika = 45000');
});
