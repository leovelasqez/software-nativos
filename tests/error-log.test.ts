import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import type { Pool } from 'pg';
import { internalErrorLog } from '../src/server/error-log.ts';
import { createApp } from '../src/server/app.ts';
import { propertyOptions } from './property-options.ts';

test('el registro de errores internos usa la ruta y omite la consulta', () => {
  const error = Object.assign(new Error('relation "missing" does not exist'), { code: '42P01' });
  const line = JSON.parse(internalErrorLog(error, { method: 'GET', url: '/api/reports/sales?token=secreto', routeOptions: { url: '/api/reports/sales' } }));
  assert.equal(line.event, 'http.internal_error');
  assert.equal(line.route, '/api/reports/sales');
  assert.equal(line.code, '42P01');
  assert.equal(line.message, 'relation "missing" does not exist');
  assert.ok(Array.isArray(line.stack) && line.stack.length > 0 && line.stack.length <= 6);
  assert.doesNotMatch(JSON.stringify(line), /secreto/);
});

test('el registro de errores internos tolera valores que no son errores', () => {
  const line = JSON.parse(internalErrorLog('falló', { method: 'POST', url: '/api/x?y=1' }));
  assert.deepEqual(line, { event: 'http.internal_error', method: 'POST', route: '/api/x', name: 'string', message: 'unknown_error' });
});

// Regresión ad9b46c: los 500 inesperados se respondían sin dejar rastro en los logs de Railway.
// Para cualquier fallo de la base de datos en cualquier ruta, la respuesta es la genérica, se escribe
// exactamente una línea `http.internal_error` con el patrón de la ruta y nunca la consulta ni el detalle al cliente.
test('Logs de errores (propiedad): todo 500 inesperado deja una sola línea JSON sin la consulta', async () => {
  const origin = 'http://127.0.0.1:4390';
  const reserved = new Set(['23505', '23503', '23514']);
  const failure = fc.oneof(
    fc.record({
      message: fc.string({ maxLength: 400 }),
      code: fc.option(fc.string({ minLength: 1, maxLength: 80 }).filter(code => !reserved.has(code)), { nil: undefined }),
      name: fc.constantFrom('Error', 'TypeError', 'DatabaseError'),
    }).map(({ message, code, name }) => {
      const error = name === 'TypeError' ? new TypeError(message) : new Error(message);
      if (name === 'DatabaseError') error.name = name;
      return code === undefined ? error : Object.assign(error, { code });
    }),
    fc.string({ maxLength: 50 }),
  );
  let current: unknown = new Error('inicial');
  const fail = async () => { throw current; };
  const pool = { query: fail, connect: async () => ({ query: fail, release() {} }) } as unknown as Pool;
  const app = await createApp({ pool, origin, notificationScheduler: false });
  const routes = [
    { url: '/health', pattern: '/health' },
    { url: '/api/reports/sales', pattern: '/api/reports/:kind' },
    { url: '/api/dashboard', pattern: '/api/dashboard' },
  ];
  const original = console.error;
  try {
    await fc.assert(fc.asyncProperty(failure, fc.constantFrom(...routes),
      fc.string({ minLength: 4, maxLength: 30 }).map(value => 'secreto' + Buffer.from(value).toString('hex')),
      async (error, route, secret) => {
        current = error;
        const lines: string[] = [];
        console.error = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
        const query = route.url === '/health' ? '' : `?branchId=centro&token=${secret}`;
        const response = await app.inject({ method: 'GET', url: route.url + query, headers: {
          host: '127.0.0.1:4390', cookie: 'nativos_session=' + 'a'.repeat(43) } });
        console.error = original;
        assert.equal(response.statusCode, 500, response.body);
        assert.deepEqual(response.json(), { code: 'internal_error', message: 'No se pudo completar la operación. Intenta de nuevo.' });
        assert.equal(lines.length, 1, 'cada 500 escribe exactamente una línea');
        assert.ok(!lines[0]!.includes('\n'));
        const line = JSON.parse(lines[0]!) as Record<string, unknown>;
        assert.equal(line.event, 'http.internal_error');
        assert.equal(line.route, route.pattern);
        assert.equal(line.method, 'GET');
        assert.ok(!lines[0]!.includes(secret), 'la consulta no llega al log');
        if (error instanceof Error) {
          assert.equal(line.message, error.message.slice(0, 300));
          const code = (error as { code?: string }).code;
          if (code !== undefined) assert.equal(line.code, code.slice(0, 50));
        }
      }), propertyOptions(60));
  } finally { console.error = original; await app.close(); }
});
