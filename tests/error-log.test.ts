import test from 'node:test';
import assert from 'node:assert/strict';
import { internalErrorLog } from '../src/server/error-log.ts';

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
