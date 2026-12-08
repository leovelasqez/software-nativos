import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import type { Pool } from 'pg';
import { createApp } from '../src/server/app.ts';
import { loginRetryDelayMs } from './e2e/login-limit.ts';
import { propertyOptions } from './property-options.ts';

// Regresión ad9b46c (E2E de Caja sin internet): el recorrido hace más de 10 ingresos por minuto desde
// una IP y dos pasos no esperaban el 429. El contrato que el recorrido necesita es:
// el servidor acepta 10 intentos por IP y minuto, rechaza los siguientes con Retry-After entre 1 y 60 s
// sin afectar a otra IP, y la espera del recorrido nunca es menor que la que pide el servidor.

test('Límite de ingreso (propiedad): la espera del recorrido cubre siempre el Retry-After del servidor', () => {
  fc.assert(fc.property(fc.oneof(
    fc.integer({ min: -100, max: 200 }).map(String),
    fc.double({ noNaN: false }).map(String),
    fc.string({ maxLength: 8 }),
    fc.constant(undefined),
  ), header => {
    const delay = loginRetryDelayMs(header);
    assert.ok(Number.isFinite(delay) && delay >= 1000 && delay <= 60_000, `espera acotada: ${delay}`);
    const seconds = Number(header);
    if (header !== undefined && header.trim() !== '' && Number.isFinite(seconds) && seconds >= 1 && seconds <= 60)
      assert.ok(delay >= seconds * 1000, 'respeta el Retry-After que pide el servidor');
  }), propertyOptions(500));
});

test('Límite de ingreso (propiedad): 10 intentos por IP y minuto, luego 429 con Retry-After honrable', { timeout: 120_000 }, async () => {
  const empty = async () => ({ rows: [], rowCount: 0 });
  const pool = { query: empty, connect: async () => ({ query: empty, release() {} }) } as unknown as Pool;
  await fc.assert(fc.asyncProperty(
    fc.integer({ min: 1, max: 13 }),
    fc.ipV4(), fc.ipV4(),
    fc.string({ minLength: 1, maxLength: 40 }),
    async (attempts, ip, otherIp, login) => {
      fc.pre(ip !== otherIp);
      const app = await createApp({ pool, origin: 'http://127.0.0.1:4391', notificationScheduler: false });
      try {
        const attempt = (remoteAddress: string) => app.inject({ method: 'POST', url: '/api/login', remoteAddress,
          headers: { host: '127.0.0.1:4391', 'x-nativos-request': '1' }, payload: { login, password: 'clave-sintetica' } });
        for (let index = 1; index <= attempts; index++) {
          const response = await attempt(ip);
          if (index <= 10) { assert.notEqual(response.statusCode, 429, `intento ${index} dentro del límite`); continue; }
          assert.equal(response.statusCode, 429);
          const retryAfter = response.headers['retry-after'];
          assert.equal(typeof retryAfter, 'string');
          const seconds = Number(retryAfter);
          assert.ok(Number.isInteger(seconds) && seconds >= 1 && seconds <= 60, `Retry-After ${retryAfter}`);
          assert.ok(loginRetryDelayMs(retryAfter as string) >= seconds * 1000);
        }
        assert.notEqual((await attempt(otherIp)).statusCode, 429, 'otra IP conserva su propio límite');
      } finally { await app.close(); }
    }), propertyOptions(8));
});
