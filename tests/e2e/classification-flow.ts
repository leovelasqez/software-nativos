import { expect, type Page } from '@playwright/test';

// Fase 1 de la calculadora de proyecciones (Leo, 14-12-2026): el dueño clasifica artículos y gastos anteriores.
export async function exerciseClassification(page: Page) {
  await page.goto('http://127.0.0.1:4320/');
  // isVisible() no espera: sin esto, en celular la prueba podía seguir sin abrir el menú.
  await expect(page.getByRole('heading', { name: 'Hola, Equipo' })).toBeVisible();
  if (await page.getByRole('button', { name: 'Mostrar navegación' }).isVisible()) await page.getByRole('button', { name: 'Mostrar navegación' }).click();
  await page.getByRole('navigation', { name: 'Navegación principal' }).getByRole('button', { name: 'Clasificar gastos y costos' }).click();
  await expect(page.getByRole('heading', { name: 'Clasificar gastos y costos' })).toBeVisible();
  const first = page.getByRole('combobox', { name: /^Tipo de costo de / }).first();
  const label = await first.getAttribute('aria-label');
  await first.selectOption({ label: 'Leche' });
  await expect(page.getByText(/^Guardado: /)).toBeVisible();
  await page.getByLabel('Solo sin clasificar').uncheck();
  await expect(page.getByRole('combobox', { name: label! })).toHaveValue('leche');
  await page.getByRole('button', { name: /^Gastos de la Caja · / }).click();
  await expect(page.getByRole('button', { name: /^Gastos de la Caja · / })).toHaveAttribute('aria-pressed', 'true');
}

// Fase 2: el dueño ve el mes de la sucursal y escribe el número de empleados.
export async function exerciseProjections(page: Page) {
  await page.goto('http://127.0.0.1:4320/');
  await expect(page.getByRole('combobox', { name: 'Sucursal', exact: true })).toBeVisible();
  if (await page.getByRole('button', { name: 'Mostrar navegación' }).isVisible()) await page.getByRole('button', { name: 'Mostrar navegación' }).click();
  await page.getByRole('navigation', { name: 'Navegación principal' }).getByRole('button', { name: 'Proyecciones del mes' }).click();
  await expect(page.getByRole('heading', { name: 'Proyecciones del mes' })).toBeVisible();
  await expect(page.getByRole('heading', { name: /^Para la calculadora de la franquicia/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: /^Tu estado de resultados/ })).toBeVisible();
  await page.getByLabel('Número de empleados').fill('6');
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(page.getByText('Número de empleados guardado.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copiar Número de empleados' })).toBeVisible();
  await expect(page.getByRole('img', { name: /^Cascada: ventas/ })).toBeVisible();
  // Fase 4: proyección del mes en curso y escenario que no se guarda.
  await page.getByRole('button', { name: 'Proyectar' }).click();
  await expect(page.getByRole('heading', { name: /^Si sigue así, cierras/ })).toBeVisible();
  await page.getByLabel('Arriendo más administración del escenario').fill('90000000');
  await expect(page.getByRole('table', { name: 'Proyección contra escenario' }).getByRole('row', { name: /^Utilidad neta/ })).toContainText('−$');
  await page.getByRole('button', { name: 'Restablecer' }).click();
  await expect(page.getByLabel('Arriendo más administración del escenario')).toHaveValue('');
  // Fase 3: comparar sucursales, mes a mes y margen por producto.
  await page.getByRole('button', { name: 'Comparar sucursales' }).click();
  await expect(page.getByRole('heading', { name: /^Sucursales lado a lado/ })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Utilidad neta' })).toBeVisible();
  await page.getByRole('button', { name: 'Mes a mes' }).click();
  await expect(page.getByRole('heading', { name: /^Mes a mes/ })).toBeVisible();
  await page.getByRole('button', { name: 'Margen por producto' }).click();
  await expect(page.getByRole('heading', { name: /^Margen por producto/ })).toBeVisible();
  await expect(page.getByText(/productos · \d+ bajo la meta/)).toBeVisible();
  await page.getByRole('button', { name: 'El mes' }).click();
  await expect(page.getByRole('heading', { name: /^Tu estado de resultados/ })).toBeVisible();
}
