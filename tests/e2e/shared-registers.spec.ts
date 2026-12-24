import { test, expect, type Page } from '@playwright/test';
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { freePort, startLocalPostgres } from '../../scripts/local-postgres.ts';
import { createApp } from '../../src/server/app.ts';
import { migrate } from '../../src/server/db.ts';
import { exerciseSellers } from './sellers-flow.ts';
import { exerciseCajaAccess } from './caja-access-flow.ts';
import { exerciseLoginTerminals } from './login-terminals-flow.ts';

// Tiene su propia base para poder correr en paralelo con foundation.spec.ts, el recorrido más largo.
// Los datos se crean por API: su alta desde la interfaz se comprueba en foundation.spec.ts.
async function withRegisters(page: Page, exercise: (password: string, origin: string) => Promise<void>) {
  const db = await startLocalPostgres(resolve('.local/registers-browser-' + randomUUID()), { password: randomBytes(32).toString('hex') });
  const port = await freePort(); const origin = `http://127.0.0.1:${port}`;
  const app = await createApp({ pool: db.pool, origin, staticRoot: resolve('dist') });
  const password = randomBytes(24).toString('base64url');
  const post = async (path: string, data: object) => {
    const response = await page.request.post(origin + path, { headers: { origin, 'X-Nativos-Request': '1' }, data });
    expect(response.ok(), `${path}: ${await response.text()}`).toBe(true);
    return await response.json() as { id: string };
  };
  try {
    await migrate(db.pool); await app.listen({ port, host: '127.0.0.1' });
    await post('/api/setup', { name: 'Equipo de prueba', login: 'e2e-owner', password });
    const common = () => ({ branchId: 'centro', operationId: randomUUID(), reason: 'Datos sintéticos E2E' });
    await post('/api/users', { name: 'Cajero verificado', login: 'e2e-cashier', password, role: 'cashier', branchIds: ['centro'], reason: 'Datos sintéticos E2E' });
    await post('/api/sellers', { operationId: randomUUID(), name: 'Vendedor de prueba', active: true, branchIds: ['centro', 'milan'], reason: 'Datos sintéticos E2E' });
    const milk = await post('/api/items', { ...common(), name: 'Leche de prueba', reference: 'E2E-LECHE', kind: 'raw', baseUnit: 'ml' });
    const shake = await post('/api/products', { ...common(), type: 'prepared', name: 'Batido de prueba', reference: 'E2E-BATIDO', category: 'Pruebas',
      presentation: '12 onzas', unit: 'unit', price: '13000', tax: null, description: '' });
    await post(`/api/products/${shake.id}/recipes`, { ...common(), name: 'Batido de prueba', instructions: '', state: 'active', expectedActiveVersion: 0,
      lines: [{ id: 'leche', itemId: milk.id, quantity: '100', unit: 'ml', conversion: null, kind: 'ingredient' }],
      options: [{ id: 'leche-extra', name: 'Leche adicional', kind: 'addition', replacesLineId: null, price: '1000', line: { id: 'leche-extra-linea', itemId: milk.id, quantity: '50', unit: 'ml', conversion: null, kind: 'ingredient' } }] });
    await exercise(password, origin);
  } finally { await app.close(); await db.stop(); }
}

test('Vendedores con comisión y turnos compartidos entre navegadores', async ({ page }) => {
  await withRegisters(page, async (password, origin) => {
    await exerciseSellers(page, password, origin);
    await exerciseCajaAccess(page, password, origin);
  });
});

// Va aparte porque hace 9 ingresos seguidos: en un servidor recién abierto no llega al límite de 10 por minuto.
test('Ingreso de cajeros y dueños en equipos nuevos, sin conexión y con la Caja recién actualizada', async ({ page }) => {
  await withRegisters(page, (password, origin) => exerciseLoginTerminals(page, password, origin));
});
