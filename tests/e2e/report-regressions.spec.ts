import { test, expect } from '@playwright/test';
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import fc from 'fast-check';
import { freePort, startLocalPostgres } from '../../scripts/local-postgres.ts';
import { createApp } from '../../src/server/app.ts';
import { migrate } from '../../src/server/db.ts';
import { propertyOptions } from '../property-options.ts';

const selectors = [
  { kind: 'sales', label: 'Producto', key: 'productId' },
  { kind: 'sales', label: 'Cliente', key: 'customerId' },
  { kind: 'purchases', label: 'Proveedor', key: 'supplierId' },
] as const;

test('AC-008-05 y AC-017-04 (propiedad): los filtros recorren páginas y las tablas conservan palabras e importes', async ({ page }) => {
  const db = await startLocalPostgres(resolve('.local/report-browser-' + randomUUID()), { password: randomBytes(32).toString('hex') });
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const app = await createApp({ pool: db.pool, origin, staticRoot: resolve('dist') });
  try {
    await migrate(db.pool);
    await app.listen({ port, host: '127.0.0.1' });
    const headers = { origin, 'X-Nativos-Request': '1' };
    const setup = await page.request.post(origin + '/api/setup', { headers, data: {
      name: 'Dueño informes', login: 'report-browser-owner', password: randomBytes(24).toString('base64url'),
    } });
    expect(setup.status()).toBe(201);
    const choices: Record<string, { id: string; name: string }[]> = { productId: [], customerId: [], supplierId: [] };
    for (let n = 1; n <= 9; n++) {
      const product = `Producto sintético ${n}`;
      const created = await page.request.post(origin + '/api/products', { headers, data: {
        branchId: 'centro', operationId: randomUUID(), reason: 'Prueba de paginación', type: 'finished',
        name: product, reference: `RPT-P${n}`, category: 'Pruebas', presentation: 'Unidad', unit: 'unit', price: '1000',
        tax: null, description: '',
      } });
      expect(created.ok(), await created.text()).toBe(true);
      choices.productId!.push({ id: (await created.json()).id, name: product });
      const supplier = { id: `rpt-supplier-${n}`, name: `Proveedor sintético ${n}`, document: '', contact: '' };
      await db.pool.query("INSERT INTO suppliers(id,branch_id,data) VALUES($1,'centro',$2)", [supplier.id, supplier]);
      choices.supplierId!.push(supplier);
    }
    // The customer endpoint uses a fixed page size and rejects a limit parameter.
    for (let n = 1; n <= 105; n++) {
      const number = String(n).padStart(3, '0');
      const customer = { id: `rpt-customer-${number}`, name: `Cliente sintético ${number}`, document: `RPT-C${number}`,
        phone: '3000000000', email: '', address: '' };
      await db.pool.query('INSERT INTO customers(id,document_key,data) VALUES($1,$2,$3)', [customer.id, customer.document, customer]);
      choices.customerId!.push(customer);
    }
    await page.route(url => /^\/api\/(products|suppliers)$/.test(url.pathname), async route => {
      const url = new URL(route.request().url());
      url.searchParams.set('limit', '3');
      await route.fulfill({ response: await route.fetch({ url: url.toString() }) });
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(origin);
    await page.getByRole('combobox', { name: 'Sucursal', exact: true }).selectOption('centro');
    await page.getByRole('navigation').getByRole('button', { name: 'Informes', exact: true }).click();
    const kind = page.getByRole('combobox', { name: 'Informe', exact: true });
    const selection = fc.constantFrom(...selectors);
    await fc.assert(fc.asyncProperty(selection, fc.nat(104), async (filter, index) => {
      await kind.selectOption(filter.kind);
      // UX-1312-06: los filtros secundarios viven en "Más filtros".
      await page.locator('details.report-more').evaluate(d => { (d as HTMLDetailsElement).open = true; });
      const options = page.getByRole('combobox', { name: filter.label, exact: true });
      const records = choices[filter.key]!;
      await expect(options.locator('option')).toHaveCount(records.length + 1);
      const chosen = records[index % records.length]!;
      await options.selectOption({ label: chosen.name });
      await expect(options).toHaveValue(chosen.id);
      const [response] = await Promise.all([
        page.waitForResponse(response => {
          const url = new URL(response.url());
          return url.pathname === `/api/reports/${filter.kind}` && url.searchParams.get(filter.key) === chosen.id;
        }),
        page.getByRole('button', { name: 'Aplicar filtros', exact: true }).click(),
      ]);
      expect(response.ok(), await response.text()).toBe(true);
      const data = await response.json();
      expect(data.context.filters[filter.key]).toBe(chosen.id);
    }), { ...propertyOptions(5), examples: [[selectors[0], 8], [selectors[1], 104], [selectors[2], 8]] });

    await kind.selectOption('inventory');
    const table = page.getByRole('region', { name: 'Resultados del informe' }).getByRole('table');
    // Inventario: una fila por artículo con su existencia, mínimo y estado (la bodega solo se nombra si hay varias).
    const itemCell = table.getByRole('row').nth(1).getByRole('cell').first();
    await expect(itemCell).toContainText('Producto sintético');
    await fc.assert(fc.asyncProperty(fc.integer({ min: 320, max: 1440 }), fc.boolean(), async (width, dark) => {
      await page.setViewportSize({ width, height: 844 });
      const theme = page.getByRole('switch', { name: 'Modo oscuro' });
      if (await theme.getAttribute('aria-checked') !== String(dark)) await theme.click();
      await expect(itemCell).toHaveCSS('overflow-wrap', 'normal');
      await expect(table.getByRole('row').nth(1).getByRole('cell').nth(1)).toHaveCSS('white-space', 'nowrap');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }), { ...propertyOptions(4), examples: [[320, false], [1440, true]] });
  } finally { await app.close(); await db.stop(); }
});
