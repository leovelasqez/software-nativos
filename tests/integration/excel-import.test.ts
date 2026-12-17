import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import fc from 'fast-check';
import { propertyOptions } from '../property-options.ts';
import { startLocalPostgres } from '../../scripts/local-postgres.ts';
import { migrate } from '../../src/server/db.ts';
import { createApp } from '../../src/server/app.ts';
import { isSnapshot } from '../../src/pos-contract.ts';
import { excelFixture } from '../excel-fixture.ts';

test('AC-002-08 (propiedad): Caja conserva textos largos y decimales de catálogos importados', { timeout: 180_000 }, async () => {
  const db = await startLocalPostgres(resolve('.local/excel-import-test-' + randomUUID()), { password: randomBytes(32).toString('hex') });
  const app = await createApp({ pool: db.pool, origin: 'http://127.0.0.1:4381' });
  try {
    await migrate(db.pool);
    const setup = await app.inject({ method: 'POST', url: '/api/setup', headers: { host: '127.0.0.1:4381', 'x-nativos-request': '1' }, payload: { name: 'Dueño Excel', login: 'excel-owner', password: randomBytes(24).toString('hex') } });
    assert.equal(setup.statusCode, 201, setup.body);
    const headers = { host: '127.0.0.1:4381', 'x-nativos-request': '1', cookie: `nativos_session=${setup.cookies[0]!.value}` };
    let address = 0;
    const post = (url: string, payload: object) => app.inject({ method: 'POST', url: '/api/catalog/imports/' + url, payload,
      headers, remoteAddress: `127.0.1.${++address}` });
    const count = async (table: string) => Number((await db.pool.query(`SELECT count(*) FROM ${table}`)).rows[0].count);
    const longText = 'Dato largo de prueba '.repeat(8).slice(0, 159) + 'X';
    const wideDecimal = '1000000000.000001';
    const workbook = await excelFixture(w => {
      const products = w.getWorksheet('Productos')!;
      products.getCell('B3').value = longText;
      products.getCell('E3').value = longText;
      products.getCell('F3').value = wideDecimal;
      w.getWorksheet('Recetas')!.getCell('B2').value = longText;
      const ingredients = w.getWorksheet('Ingredientes')!;
      ingredients.getCell('D3').value = '1000000000';
      ingredients.getCell('E3').value = 'paquete';
      ingredients.getCell('G3').value = wideDecimal;
      ingredients.getCell('H3').value = longText;
      const options = w.getWorksheet('Opciones')!;
      options.getCell('C3').value = longText;
      options.getCell('G3').value = '1000000000';
      options.getCell('J3').value = wideDecimal;
      options.getCell('K3').value = wideDecimal;
      options.getCell('L3').value = longText;
    });
    const payload = { branchId: 'centro', reason: 'Prueba sintética Excel', fileName: 'prueba.xlsx', content: workbook.toString('base64') };
    const denied = await app.inject({ method: 'POST', url: '/api/catalog/imports/preview', payload, headers: { ...headers, cookie: '' } }); assert.equal(denied.statusCode, 401);
    assert.equal((await post('preview', { ...payload, branchId: 'not-allowed' })).statusCode, 403);
    const template = await app.inject({ method: 'GET', url: '/api/catalog/imports/template?branchId=centro', headers }); assert.equal(template.statusCode, 200); assert.ok(template.rawPayload.length > 1000);
    const preview = await post('preview', payload); assert.equal(preview.statusCode, 200, preview.body); assert.equal(preview.json().valid, true, preview.body);
    assert.equal(await count('catalog_products'), 0); assert.equal(await count('inventory_items'), 0);
    const previewId = preview.json().previewId as string;
    // Force a late failure, after new insumos and the first product were inserted.
    await db.pool.query("CREATE FUNCTION fail_excel_product() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.reference='BOT-TEST' THEN RAISE EXCEPTION 'synthetic rollback'; END IF; RETURN NEW; END $$");
    await db.pool.query('CREATE TRIGGER fail_excel BEFORE INSERT ON catalog_products FOR EACH ROW EXECUTE FUNCTION fail_excel_product()');
    assert.equal((await post('confirm', { previewId })).statusCode, 500);
    assert.equal(await count('catalog_products'), 0); assert.equal(await count('inventory_items'), 0); assert.equal(await count('recipe_versions'), 0);
    await db.pool.query('DROP TRIGGER fail_excel ON catalog_products');
    const confirm = await post('confirm', { previewId }); assert.equal(confirm.statusCode, 200, confirm.body);
    assert.deepEqual(confirm.json().summary, { products: 2, recipes: 1, items: 2, lines: 2, options: 2 });
    assert.equal(await count('catalog_products'), 2); assert.equal(await count('inventory_items'), 3); assert.equal(await count('recipe_versions'), 1);
    assert.deepEqual((await post('confirm', { previewId })).json(), confirm.json());
    assert.equal(Number((await db.pool.query("SELECT count(*) FROM audit_events WHERE action='catalog.excel_imported'")).rows[0].count), 1);
    const recipe = (await db.pool.query('SELECT data FROM recipe_versions')).rows[0].data;
    assert.equal(recipe.lines[0].baseQuantity, '150');
    assert.equal(recipe.options[1].line.baseQuantity, '1000000000000001000');
    const authorized = await app.inject({
      method: 'POST', url: '/api/pos/authorize',
      payload: { deviceId: 'centro-caja', previous: null, sellerSupport: true },
      headers: { ...headers, 'x-pos-installation': randomUUID() },
    });
    assert.equal(authorized.statusCode, 200);
    const snapshot = authorized.json().snapshot as unknown;
    assert.ok(isSnapshot(snapshot), JSON.stringify(isSnapshot.errors));
    const imported = snapshot.products.find(product => product.reference === 'BOT-TEST')!;
    assert.equal(imported.name, longText);
    assert.equal(imported.presentation, longText);
    assert.equal(imported.price, wideDecimal);
    assert.equal(snapshot.recipes[0]!.name, longText);
    assert.equal(snapshot.recipes[0]!.lines[1]!.conversion!.source, longText);
    assert.equal(snapshot.recipes[0]!.options[1]!.name, longText);
    assert.equal(snapshot.recipes[0]!.options[1]!.line.conversion!.source, longText);
    await fc.assert(fc.asyncProperty(
      fc.integer({ min: 81, max: 160 }),
      fc.integer({ min: 1_000_000_000, max: 9_000_000_000 }),
      fc.integer({ min: 1, max: 999_999 }),
      async (length, pesos, micros) => {
        const suffix = randomUUID().slice(0, 8).toUpperCase();
        const text = 'Nombre con ñ y café '.repeat(9).slice(0, length - 1) + 'X';
        const price = `${pesos}.${String(micros).padStart(6, '0').replace(/0+$/, '')}`;
        const file = await excelFixture(w => {
          for (const [sheet, columns] of [['Insumos nuevos', [1]], ['Productos', [1]], ['Recetas', [1]],
            ['Ingredientes', [1, 3]], ['Opciones', [1, 6]]] as const) {
            w.getWorksheet(sheet)!.eachRow((row, index) => {
              if (index > 1) for (const column of columns) {
                const cell = row.getCell(column);
                cell.value = `${String(cell.value)}-${suffix}`;
              }
            });
          }
          const products = w.getWorksheet('Productos')!;
          products.getCell('B3').value = text;
          products.getCell('E3').value = text;
          products.getCell('F3').value = price;
          w.getWorksheet('Recetas')!.getCell('B2').value = text;
          w.getWorksheet('Opciones')!.getCell('L3').value = text;
        });
        const estimate = await post('preview', { ...payload, content: file.toString('base64') });
        assert.equal(estimate.statusCode, 200, estimate.body);
        assert.equal(estimate.json().valid, true, estimate.body);
        const imported = await post('confirm', { previewId: estimate.json().previewId });
        assert.equal(imported.statusCode, 200, imported.body);
        const download = await app.inject({ method: 'POST', url: '/api/pos/authorize',
          payload: { deviceId: 'centro-caja', previous: null, sellerSupport: true },
          headers: { ...headers, 'x-pos-installation': randomUUID() } });
        assert.equal(download.statusCode, 200, download.body);
        const downloaded: unknown = download.json().snapshot;
        assert.ok(isSnapshot(downloaded), JSON.stringify(isSnapshot.errors));
        const bottle = downloaded.products.find(product => product.reference === `BOT-TEST-${suffix}`);
        const prepared = downloaded.products.find(product => product.reference === `JUG-TEST-${suffix}`);
        const recipe = downloaded.recipes.find(recipe => recipe.productId === prepared?.id);
        assert.deepEqual([bottle?.name, bottle?.presentation, bottle?.price, recipe?.name,
          recipe?.options[1]?.line.conversion?.source], [text, text, price, text, text]);
      }), propertyOptions(6));
    const duplicate = await post('preview', payload); assert.equal(duplicate.json().valid, false); assert.ok(duplicate.json().issues.length >= 3);
    const onlyItem = await excelFixture(w => {
      for (const name of ['Productos', 'Recetas', 'Ingredientes', 'Opciones', 'Insumos nuevos']) w.getWorksheet(name)!.eachRow((r, n) => { if (n > 1) r.values = []; });
      w.getWorksheet('Insumos nuevos')!.addRow(['NEW-ONLY', 'Insumo nuevo sintético', 'Materia prima', 'g']);
    });
    const itemPayload = { ...payload, content: onlyItem.toString('base64') };
    const itemPreview = (await post('preview', itemPayload)).json(); assert.equal(itemPreview.valid, true, JSON.stringify(itemPreview));
    await db.pool.query("UPDATE excel_catalog_imports SET expires_at=now()-interval '1 minute' WHERE id=$1", [itemPreview.previewId]);
    assert.equal((await post('confirm', { previewId: itemPreview.previewId })).statusCode, 409);
    const changed = (await post('preview', itemPayload)).json();
    await db.pool.query("INSERT INTO inventory_items(id,name,reference,kind,base_unit) VALUES('conflict','Conflicto sintético','NEW-ONLY','raw','g')");
    assert.equal((await post('confirm', { previewId: changed.previewId })).statusCode, 409);
    // Tipo de costo (proyecciones, 16-12-2026): columna opcional; los archivos sin ella siguen sirviendo.
    const costed = await excelFixture(w => {
      for (const name of ['Productos', 'Recetas', 'Ingredientes', 'Opciones', 'Insumos nuevos']) w.getWorksheet(name)!.eachRow((r, n) => { if (n > 1) r.values = []; });
      w.getWorksheet('Insumos nuevos')!.addRows([['COST-LECHE', 'Leche con tipo sintética', 'Materia prima', 'ml', 'leche'], ['COST-NONE', 'Sin tipo sintético', 'Materia prima', 'g', '']]);
    });
    const costedPreview = (await post('preview', { ...payload, content: costed.toString('base64') })).json();
    assert.equal(costedPreview.valid, true, JSON.stringify(costedPreview.issues));
    assert.deepEqual(costedPreview.items.map((i: { costCategory: string | null }) => i.costCategory), ['leche', null]);
    assert.equal((await post('confirm', { previewId: costedPreview.previewId })).statusCode, 200);
    assert.deepEqual((await db.pool.query("SELECT i.reference,c.category FROM inventory_items i JOIN inventory_item_cost_categories c ON c.item_id=i.id WHERE i.reference LIKE 'COST-%'")).rows, [{ reference: 'COST-LECHE', category: 'leche' }]);
    const wrongType = await excelFixture(w => { w.getWorksheet('Insumos nuevos')!.getCell('E2').value = 'Gasolina'; });
    const wrongPreview = (await post('preview', { ...payload, content: wrongType.toString('base64') })).json();
    assert.equal(wrongPreview.valid, false); assert.ok(wrongPreview.issues.some((i: { field: string }) => i.field === 'Tipo de costo'));
    const oldTemplate = await excelFixture(w => { w.getWorksheet('Insumos nuevos')!.spliceColumns(5, 1); w.getWorksheet('Insumos nuevos')!.addRow(['OLD-TPL', 'Plantilla anterior sintética', 'Consumible', 'unit']); });
    const oldPreview = (await post('preview', { ...payload, content: oldTemplate.toString('base64') })).json();
    assert.ok(!oldPreview.issues.some((i: { field: string }) => i.field === 'Tipo de costo'), JSON.stringify(oldPreview.issues));
    // Sin permiso de escribir costos se pueden importar insumos, pero no ponerles tipo de costo.
    await db.pool.query("UPDATE app_users SET actions=array_remove(actions,'cost.write') WHERE login='excel-owner'");
    const managerCosted = await excelFixture(w => {
      for (const name of ['Productos', 'Recetas', 'Ingredientes', 'Opciones', 'Insumos nuevos']) w.getWorksheet(name)!.eachRow((r, n) => { if (n > 1) r.values = []; });
      w.getWorksheet('Insumos nuevos')!.addRow(['COST-MGR', 'Gerente sintético', 'Materia prima', 'g', 'Leche']);
    });
    assert.equal((await post('preview', { ...payload, content: managerCosted.toString('base64') })).statusCode, 403);
    await db.pool.query("UPDATE app_users SET actions=array_append(actions,'cost.write') WHERE login='excel-owner'");
    // Revoke access after preview: even an idempotent retry must check current permissions.
    await db.pool.query("UPDATE app_users SET actions=ARRAY['data.read']::text[] WHERE login='excel-owner'");
    assert.equal((await post('confirm', { previewId })).statusCode, 403);
  } finally { await app.close(); await db.stop(); }
});
