import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { connect } from 'node:net';
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import { createApp } from '../src/server/app.ts';

// Regresión (CI, 8 al 22-12-2026): Edge dejaba abierta una conexión sin solicitudes y app.close() no terminaba nunca;
// los recorridos de Informes y WhatsApp agotaban su tiempo después de pasar todas sus comprobaciones.
test('Cierre del servidor: no espera conexiones sin solicitudes y termina al completar la que está en curso', { timeout: 10_000 }, async () => {
  const empty = async () => ({ rows: [], rowCount: 0 });
  const pool = { query: empty, connect: async () => ({ query: empty, release() {} }) } as unknown as Pool;
  const app = await createApp({ pool, origin: 'http://127.0.0.1:4391', notificationScheduler: false });
  let start!: () => void; const started = new Promise<void>(resolve => { start = resolve; });
  let finish!: () => void; const finished = new Promise<void>(resolve => { finish = resolve; });
  app.get('/lenta', async () => { start(); await finished; return 'completa'; });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = app.server.address() as AddressInfo;
  const unused = connect(port, '127.0.0.1'), busy = connect(port, '127.0.0.1');
  try {
    const unusedClosed = once(unused, 'close');
    await once(unused, 'connect');
    let answer = ''; busy.setEncoding('utf8').on('data', (chunk: string) => { answer += chunk; });
    const busyClosed = once(busy, 'close');
    busy.write('GET /lenta HTTP/1.1\r\nHost: 127.0.0.1:4391\r\n\r\n');
    await started;
    const closed = app.close();
    await unusedClosed;
    finish();
    await closed; await busyClosed;
    assert.match(answer, /^HTTP\/1\.1 200 /); assert.ok(answer.endsWith('completa'), answer);
  } finally { finish(); unused.destroy(); busy.destroy(); }
});
