import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { AxeBuilder } from '@axe-core/playwright';
import fc from 'fast-check';
import { propertyOptions } from '../property-options.ts';

export async function exerciseCatalog(page: Page) {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const nav = async (name: string) => {
    const navigation = page.locator('.sidebar nav');
    await expect(navigation).toBeAttached();
    if (!await navigation.isVisible()) await page.getByRole('button', { name: 'Mostrar navegación' }).click();
    await navigation.getByRole('button', { name, exact: true }).click();
  };
  const dialog = page.getByRole('dialog');
  const findRecipe = async () => {
    await page.getByRole('searchbox', { name: 'Buscar receta' }).fill('E2E-BATIDO');
    await page.getByRole('button', { name: 'Ver receta de Batido de prueba · 12 onzas', exact: true }).click();
  };
  const reason = async () => dialog.getByLabel('Motivo del cambio').fill('Verificación sintética del incremento 2');
  const save = async (name: string) => { await dialog.getByRole('button', { name, exact: true }).click(); await expect(dialog).not.toBeVisible(); };
  await nav('Productos'); await page.getByRole('button', { name: '+ Nuevo producto', exact: true }).click();
  await expect(dialog.getByLabel('Nombre', { exact: true })).toBeFocused();
  await page.keyboard.press('Tab'); await expect(dialog.getByLabel('Referencia', { exact: true })).toBeFocused();
  await dialog.getByLabel('Nombre', { exact: true }).fill('Batido de prueba'); await dialog.getByLabel('Referencia', { exact: true }).fill('E2E-BATIDO');
  await dialog.getByLabel('Tipo', { exact: true }).selectOption('prepared'); await dialog.getByLabel('Categoría').fill('Pruebas'); await dialog.getByLabel('Presentación').fill('12 onzas'); await dialog.getByLabel('Precio final (COP)').fill('12000'); 
  await save('Guardar producto'); await expect(page.getByRole('heading', { name: 'Pruebas 1', exact: true })).toBeVisible(); await expect(page.getByText(/Requiere receta activa/)).toBeVisible();
  // Productos: filtros por categoría y tipo; sin coincidencias ofrece quitar filtros.
  await page.getByLabel('Tipo', { exact: true }).selectOption('finished'); await expect(page.getByRole('heading', { name: 'Batido de prueba', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Quitar filtros' }).first().click(); await page.getByLabel('Categoría', { exact: true }).selectOption('Pruebas'); await expect(page.getByRole('heading', { name: 'Batido de prueba', exact: true })).toBeVisible(); await page.getByLabel('Categoría', { exact: true }).selectOption('');
  // UX-1312-03: Productos es catálogo compartido y no muestra selector de sucursal; Inventario sí.
  await expect(page.getByLabel('Sucursal', { exact: true })).toHaveCount(0);
  await nav('Inventario'); await page.getByLabel('Sucursal', { exact: true }).selectOption('centro'); await page.getByRole('button', { name: '+ Nuevo artículo' }).click();
  await dialog.getByLabel('Nombre del artículo').fill('Leche de prueba'); await dialog.getByLabel('Referencia').fill('E2E-LECHE'); await dialog.getByLabel('Unidad base', { exact: true }).selectOption('ml'); await save('Guardar registro');
  // UX-1312-14: las acciones viven en el detalle del artículo (se abre tocando la fila).
  const openItem = () => page.getByRole('list', { name: /^Artículos/ }).getByRole('button', { name: /^Leche de prueba/ }).click();
  await openItem(); await page.getByRole('button', { name: 'Registrar inicial · Leche de prueba', exact: true }).click(); await dialog.getByLabel('Cantidad inicial').fill('2'); await dialog.getByLabel('Unidad de entrada').fill('l'); await dialog.getByLabel('Costo por ml (COP, opcional)').fill('3'); await save('Guardar registro');
  await expect(page.getByText('2.000 ml', { exact: true })).toBeVisible();
  await openItem(); await expect(dialog.getByText('Movimientos de este artículo')).toBeVisible(); await expect(dialog.getByRole('heading', { name: 'Inventario inicial', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Mínimo · Leche de prueba', exact: true }).click(); await dialog.getByLabel('Mínimo en unidad base').fill('2500'); await save('Guardar registro');
  await expect(page.getByText('En mínimo o por debajo', { exact: true })).toBeVisible();
  await nav('Recetas'); await findRecipe(); await page.getByRole('button', { name: 'Nueva receta de Batido de prueba · 12 onzas', exact: true }).click();
  await dialog.getByRole('combobox', { name: 'Línea 1 · Artículo' }).fill('leche de prueba'); await dialog.getByRole('option', { name: 'Leche de prueba (ml)' }).click(); await save('Guardar receta');
  await expect(page.getByText(/VERSIÓN 1 · BORRADOR/)).toBeVisible(); await page.getByRole('button', { name: 'Crear versión desde v1', exact: true }).click();
  await dialog.getByLabel('Estado', { exact: true }).selectOption('active'); await dialog.getByRole('button', { name: 'Guardar receta' }).click(); await expect(dialog.getByRole('alert')).toContainText('Línea 1');
  await dialog.getByLabel('Línea 1 · Cantidad', { exact: true }).fill('100'); await dialog.getByRole('button', { name: '+ Agregar opción' }).click();
  await dialog.getByLabel('Opción 1 · Nombre', { exact: true }).fill('Leche adicional'); await dialog.getByRole('combobox', { name: 'Opción 1 · Artículo' }).fill('leche de prueba'); await dialog.getByRole('option', { name: 'Leche de prueba (ml)' }).click(); await dialog.getByLabel('Opción 1 · Cantidad', { exact: true }).fill('50'); await dialog.getByLabel('Opción 1 · Precio adicional (COP)', { exact: true }).fill('1000');
  await save('Guardar receta'); await expect(page.getByText(/VERSIÓN 2 · ACTIVA VIGENTE/)).toBeVisible(); await expect(page.getByRole('status').filter({ hasText: 'Costo de receta v2' })).toContainText('300');
  await fc.assert(fc.asyncProperty(fc.constantFrom('E2E-BATIDO', '12 onzas', 'BATIDO DE PRUEBA'),
    fc.integer({ min: 320, max: 1440 }), async (query, width) => {
      await page.setViewportSize({ width, height: 844 });
      const search = page.getByRole('searchbox', { name: 'Buscar receta' });
      await search.fill('');
      await search.fill(query);
      await page.getByRole('button', { name: 'Ver receta de Batido de prueba · 12 onzas', exact: true }).click();
      const version = page.getByRole('article').filter({ hasText: 'VERSIÓN 2 · ACTIVA VIGENTE' });
      // Los ingredientes de la versión activa se ven sin abrir nada más.
      const line = version.getByRole('row', { name: /Leche de prueba/ });
      await expect(line).toBeVisible(); await expect(line.getByRole('cell')).toHaveText('100 ml');
    }), { ...propertyOptions(3), examples: [['E2E-BATIDO', 320], ['12 onzas', 1440]] });
  await nav('Productos'); await expect(page.getByText(/Requiere receta activa/)).toHaveCount(0);
  await page.getByRole('button', { name: 'Editar Batido de prueba', exact: true }).click(); await dialog.getByLabel('Precio final (COP)').fill('13000'); await save('Guardar producto'); await expect(page.getByRole('article').filter({ hasText: 'Batido de prueba' })).toContainText('13.000');
  await page.reload(); await nav('Productos'); await expect(page.getByRole('heading', { name: 'Batido de prueba', exact: true })).toBeVisible();
  // Archivar pide confirmación y motivo; cerrar sin guardar no archiva.
  await page.getByRole('button', { name: 'Archivar Batido de prueba', exact: true }).click(); await expect(dialog.getByRole('heading', { name: 'Archivar Batido de prueba' })).toBeVisible(); await expect(dialog.getByLabel('Motivo del cambio')).toBeFocused();
  await page.keyboard.press('Escape'); await expect(dialog).not.toBeVisible(); await expect(page.getByRole('heading', { name: 'Batido de prueba', exact: true })).toBeVisible();
  await fc.assert(fc.asyncProperty(fc.integer({ min: 320, max: 1600 }), fc.boolean(), async (width, dark) => {
    await page.setViewportSize({ width, height: 844 });
    const theme = page.getByRole('switch', { name: 'Modo oscuro' });
    if (await theme.getAttribute('aria-checked') !== String(dark)) await theme.click();
    const row = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Batido de prueba', exact: true }) });
    const archive = row.getByRole('button', { name: 'Archivar Batido de prueba', exact: true });
    await expect(archive).toBeVisible();
    await expect(archive.locator('svg')).toHaveCount(1);
    expect(await row.evaluate(element => {
      const children = Array.from(element.children, child => child.getBoundingClientRect());
      return children.every((a, index) => a.left >= 0 && a.right <= innerWidth && children.slice(index + 1)
        .every(b => a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1));
    })).toBe(true);
  }), { ...propertyOptions(5), examples: [[320, true], [800, false], [1440, false]] });
  await mkdir('test-results/unified-web/regression/regression', { recursive: true });
  for (const viewport of [{ width: 1440, height: 1000, name: 'desktop' }, { width: 390, height: 844, name: 'mobile' }]) {
    await page.setViewportSize(viewport);
    for (const dark of [false, true]) {
      const toggle = page.getByRole('switch', { name: 'Modo oscuro' }); if ((await toggle.getAttribute('aria-checked') === 'true') !== dark) await toggle.click();
      for (const name of ['Productos', 'Recetas', 'Inventario']) {
        await nav(name);
        if (name === 'Recetas') await findRecipe();
        await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
        const report = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze(); expect(report.violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target) }))).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
        await page.screenshot({ path: `test-results/unified-web/regression/regression/${viewport.name}-${dark ? 'dark' : 'light'}-${name.toLowerCase()}.png`, fullPage: true });
      }
    }
  }
  await nav('Productos'); await page.getByRole('button', { name: '+ Nuevo producto', exact: true }).click();
  const report = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze(); expect(report.violations.map(v => v.id)).toEqual([]);
  await page.screenshot({ path: 'test-results/unified-web/regression/regression/mobile-product-form.png', fullPage: true }); await page.keyboard.press('Escape');
  await nav('Recetas'); await findRecipe();
  await page.getByRole('button', { name: 'Editar receta', exact: true }).click();
  await expect(dialog.getByLabel('Nombre de receta')).toBeFocused();
  const recipeReport = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze(); expect(recipeReport.violations.map(v => v.id)).toEqual([]);
  await page.screenshot({ path: 'test-results/unified-web/regression/regression/mobile-recipe-form.png', fullPage: true });
  await dialog.getByRole('button', { name: 'Guardar receta', exact: true }).scrollIntoViewIfNeeded(); await expect(dialog.getByRole('button', { name: 'Guardar receta', exact: true })).toBeVisible();
  // Crear un ingrediente desde la receta (16-12-2026): queda elegido en una línea nueva con su unidad base.
  const recipeDialog = page.getByRole('dialog', { name: 'Editar receta' });
  await recipeDialog.getByRole('button', { name: '+ Crear ingrediente nuevo', exact: true }).click();
  const itemDialog = page.getByRole('dialog', { name: 'Crear ingrediente' });
  await itemDialog.getByLabel('Nombre del ingrediente').fill('Crema de avellanas de prueba');
  await itemDialog.getByRole('button', { name: 'Crear ingrediente', exact: true }).click(); await expect(itemDialog).toHaveCount(0);
  await expect(recipeDialog.getByRole('combobox', { name: 'Línea 2 · Artículo' })).toHaveValue('Crema de avellanas de prueba (g)');
  await expect(recipeDialog.getByLabel('Línea 2 · Unidad', { exact: true })).toHaveValue('g');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '+ Crear ingrediente', exact: true }).click();
  await itemDialog.getByLabel('Nombre del ingrediente').fill('Crema de avellanas de prueba');
  await itemDialog.getByRole('button', { name: 'Crear ingrediente', exact: true }).click(); await expect(itemDialog.getByRole('alert')).toContainText('Ya existe');
  await page.keyboard.press('Escape');
  await nav('Inventario'); await page.getByRole('button', { name: 'Revertir inicial', exact: true }).click(); await reason(); await save('Guardar registro');
  await expect(page.getByText('0 ml', { exact: true })).toBeVisible(); await expect(page.getByRole('heading', { name: 'Reversión · Leche de prueba', exact: true })).toBeVisible();
}
