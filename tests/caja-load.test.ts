import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { propertyOptions } from './property-options.ts';
import { money, when } from '../web/format.ts';

test('UAT-2412-01 (propiedad): reutilizar los formateadores muestra los mismos precios y horas', () => {
  const amount = fc.tuple(fc.integer({ min: -50_000_000, max: 50_000_000 }), fc.integer({ min: 0, max: 999_999 }))
    .map(([whole, fraction]) => `${whole}.${String(fraction).padStart(6, '0')}`);
  fc.assert(fc.property(amount, fc.constantFrom(undefined, 0, 2, 6), fc.date({ min: new Date('2020-01-01'), max: new Date('2040-01-01'), noInvalidDate: true }), (value, digits, date) => {
    assert.equal(money(value, digits), new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: digits ?? 6 }).format(Number(value)));
    assert.equal(when(date.valueOf()), date.toLocaleString('es-CO', { timeZone: 'America/Bogota' }));
  }), { ...propertyOptions(100), examples: [['8000.000000', undefined, new Date('2026-12-24T05:00:00Z')], ['12500.125000', undefined, new Date('2026-12-24T17:00:00Z')]] });
  for (const damaged of [NaN, undefined as unknown as number]) assert.equal(when(damaged), 'Fecha inválida');
});

test('UAT-2412-01: el ingreso consulta todas las sucursales a la vez y conserva el orden de las cajas', () => {
  const script = `
import { createRequire } from 'node:module'; import assert from 'node:assert/strict'; globalThis.require = createRequire(import.meta.url);
const { BrowserEngine, blankData } = await import('./web/offline/engine.ts');
const waiting = new Map();
globalThis.fetch = url => new Promise(resolve => waiting.set(String(url), resolve));
const reply = (branch, devices) => waiting.get('/api/branches/' + branch)(new Response(JSON.stringify({ devices })));
const devices = new BrowserEngine({}, blankData()).devicesFor([{ id: 'milan', name: 'Milán' }, { id: 'centro', name: 'Centro' }]);
await new Promise(resolve => setTimeout(resolve, 5));
assert.deepEqual([...waiting.keys()], ['/api/branches/milan', '/api/branches/centro'], 'las dos salen sin esperar respuesta');
reply('centro', [{ id: 'centro-vieja', name: 'Vieja', active: false }, { id: 'centro-caja', name: 'Caja Centro', active: true }]);
reply('milan', [{ id: 'milan-caja', name: 'Caja Milán', active: true }]);
assert.deepEqual(await devices, [{ id: 'centro-caja', name: 'Caja Centro', branchName: 'Centro' }, { id: 'milan-caja', name: 'Caja Milán', branchName: 'Milán' }]);
`;
  const result = spawnSync(process.execPath, ['--experimental-transform-types', '--input-type=module', '-e', script], { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
});
