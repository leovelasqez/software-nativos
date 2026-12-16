import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';

// AC-003-09: the administrative purchase flow is online, scoped to the selected
// branch, and its stock effect is confirmed by the server before the dialog closes.
export async function exercisePurchases(page: Page) {
  const nav = page.locator('.sidebar nav');
  if (!await nav.isVisible()) await page.getByRole('button', { name: 'Mostrar navegación' }).click();
  await nav.getByRole('button', { name: 'Compras y proveedores', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Compras y proveedores', exact: true })).toBeVisible();
  const dialog = page.getByRole('dialog');
  // AC-017-08: the first purchase starts with a supplier in this branch.
  const register = page.getByRole('button', { name: '+ Registrar compra o gasto', exact: true });
  await expect(register).toBeDisabled();
  await expect(register).toHaveAccessibleDescription('Crea un proveedor antes de registrar una compra.');
  await page.getByRole('button', { name: 'Crear proveedor', exact: true }).click();
  await dialog.getByLabel('Nombre').fill('Proveedor E2E');
  await dialog.getByLabel('Documento / NIT (opcional)').fill('900000001');
  await dialog.getByRole('button', { name: 'Guardar proveedor', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(register).toBeEnabled();
  await register.click();
  // Leo 13-12-2026: primero se elige si es compra o gasto; luego sale solo ese formulario.
  await expect(dialog.getByRole('heading', { name: '¿Qué vas a registrar?', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Compra', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: 'Registrar compra', exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '+ Agregar gasto', exact: true })).toHaveCount(0);
  await dialog.getByLabel('Proveedor').selectOption({ label: 'Proveedor E2E' });
  // Cajeras 15-12-2026: el artículo se busca escribiendo parte del nombre, sin tildes ni mayúsculas.
  await dialog.getByRole('combobox', { name: 'Artículo 1' }).fill('LECHE prue');
  await dialog.getByRole('option', { name: 'Leche de prueba (ml)' }).click();
  await expect(dialog.getByRole('combobox', { name: 'Artículo 1' })).toHaveValue('Leche de prueba (ml)');
  // Queja de cajera (15-12-2026): si escribe la unidad en la cantidad, se le avisa en el momento.
  await dialog.getByLabel('Cantidad 1 (ml)').fill('900 ML');
  await expect(dialog.getByRole('alert').filter({ hasText: 'Escribe solo el número' })).toBeVisible();
  // Compras en la unidad del proveedor con el valor total de la factura: 0,002 litros por $14 entran como 2 ml ($7 por ml).
  await dialog.getByLabel('Unidad de compra 1').selectOption({ label: 'litro' });
  await dialog.getByLabel('Cantidad 1 (litro)').fill('0.002');
  await expect(dialog.getByRole('alert').filter({ hasText: 'Escribe solo el número' })).toHaveCount(0);
  await dialog.getByLabel('Valor pagado 1 (COP)').fill('14');
  await expect(dialog.getByTestId('purchase-entry-1')).toHaveText('Entran 2 ml al inventario · $ 7.000 por litro · el costo del artículo pasa a $ 7 por ml.');
  await expect(dialog.getByLabel('Importe pagado (debe coincidir con los artículos)')).toHaveValue('14');
  await dialog.getByRole('button', { name: 'Registrar compra', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole('heading', { name: 'Proveedor E2E', exact: true })).toBeVisible();
  await expect(page.locator('article').filter({ has: page.getByRole('heading', { name: 'Proveedor E2E', exact: true }) })).toContainText('14');
  await expect(page.locator('article').filter({ has: page.getByRole('heading', { name: 'Proveedor E2E', exact: true }) })).toContainText('0,002 litros · entran 2 ml');
  // Compra mal registrada: se anula con motivo (queda en el historial) y se registra corregida desde sus datos.
  const purchases = page.locator('article').filter({ has: page.getByRole('heading', { name: 'Proveedor E2E', exact: true }) });
  await purchases.locator('summary').first().click(); // UX-1312-08: Anular compra está en el detalle de la compra.
  await purchases.getByRole('button', { name: 'Anular compra', exact: true }).click();
  await expect(dialog).toContainText('Leche de prueba: −2 ml');
  await dialog.getByLabel('Motivo del cambio').fill('Precio unitario mal digitado');
  await dialog.getByRole('button', { name: 'Anular compra', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: 'Compra anulada', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Registrar corregida', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: 'Registrar compra corregida', exact: true })).toBeVisible();
  await expect(dialog.getByLabel('Proveedor')).toHaveValue(/.+/);
  await expect(dialog.getByLabel('Cantidad 1 (litro)')).toHaveValue('0.002');
  await dialog.getByLabel('Valor pagado 1 (COP)').fill('12');
  await dialog.getByLabel('Importe pagado (debe coincidir con los artículos)').fill('12');
  await dialog.getByRole('button', { name: 'Registrar compra', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(purchases).toHaveCount(2);
  await expect(purchases.filter({ hasText: 'Anulada el' })).toContainText('Precio unitario mal digitado');
  await expect(purchases.filter({ hasNotText: 'Anulada el' })).toContainText('12');
  // Leo 13-12-2026: un gasto que no es inventario se elige como Gasto y se registra con su medio de pago.
  await register.click();
  await dialog.getByRole('button', { name: 'Gasto', exact: true }).click();
  await expect(dialog.getByLabel('Artículo 1')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: '+ Agregar artículo', exact: true })).toHaveCount(0);
  // Un proveedor nuevo se crea sin salir de la compra y queda elegido.
  await dialog.getByRole('button', { name: '+ Nuevo proveedor', exact: true }).click();
  const supplierDialog = page.getByRole('dialog', { name: 'Nuevo proveedor' });
  await supplierDialog.getByLabel('Nombre').fill('Gasera E2E');
  await supplierDialog.getByRole('button', { name: 'Guardar proveedor', exact: true }).click();
  await expect(supplierDialog).not.toBeVisible();
  const purchaseDialog = page.getByRole('dialog', { name: 'Registrar gasto pagado' });
  await expect(purchaseDialog.getByLabel('Proveedor (a quién se pagó)')).toHaveValue(/.+/);
  await expect(purchaseDialog.getByLabel('Proveedor (a quién se pagó)').locator('option:checked')).toHaveText('Gasera E2E');
  await dialog.getByLabel('Proveedor (a quién se pagó)').selectOption({ label: 'Proveedor E2E' });
  await dialog.getByLabel('Medio de pago').selectOption({ label: 'Transferencia' });
  await expect(dialog.getByLabel('Bodega de entrada')).toHaveCount(0);
  await dialog.getByLabel('Concepto del gasto 1').fill('Pipeta de gas');
  await dialog.getByLabel('Categoría 1').selectOption({ label: 'Servicios públicos' });
  await dialog.getByLabel('Valor 1 (COP)').fill('45000');
  await dialog.getByLabel('Importe pagado (debe coincidir con los gastos)').fill('45000');
  await expect(dialog.getByText('Total', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Registrar gasto', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(purchases.filter({ hasText: 'Solo gastos, sin inventario' })).toContainText('Transferencia');
  // Resumen del mes: la compra anulada no suma; los gastos van aparte de la mercancía.
  await expect(page.locator('.purchase-summary')).toContainText('2 compras · 1 anulada (no suman)');
  // Filtros: el buscador encuentra el gasto por su concepto y el listado de proveedores lleva a sus compras.
  await page.getByLabel('Buscar', { exact: true }).fill('pipeta');
  await expect(purchases).toHaveCount(1);
  await page.getByLabel('Buscar', { exact: true }).fill('');
  await page.locator('.purchase-suppliers > summary').click();
  await page.getByRole('button', { name: 'Ver compras de Proveedor E2E', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Todo', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(purchases).toHaveCount(3);
}
