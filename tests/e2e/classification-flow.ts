import { expect, type Page } from '@playwright/test';

// Fase 1 de la calculadora de proyecciones (Leo, 14-12-2026): el dueño clasifica artículos y gastos anteriores.
export async function exerciseClassification(page: Page) {
  await page.goto('http://127.0.0.1:4320/');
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
