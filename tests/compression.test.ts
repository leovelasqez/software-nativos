import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync } from 'node:zlib';
import Fastify from 'fastify';
import fc from 'fast-check';
import type { Pool } from 'pg';
import { createApp } from '../src/server/app.ts';
import { acceptedEncoding, registerCompression } from '../src/server/compression.ts';
import { propertyOptions } from './property-options.ts';

const decode = (encoding: unknown, body: Buffer) => (encoding === 'br' ? brotliDecompressSync(body) : encoding === 'gzip' ? gunzipSync(body) : body).toString('utf8');

test('Compresión (propiedad): cualquier respuesta se recupera idéntica con la codificación que pidió el cliente', async () => {
  const app = Fastify(); registerCompression(app);
  let value: unknown = null; app.get('/', async () => value);
  await fc.assert(fc.asyncProperty(fc.array(fc.string({ unit: 'binary', maxLength: 80 }), { maxLength: 120 }), fc.constantFrom('br', 'gzip', 'gzip, br', 'gzip, deflate, br, zstd', 'br;q=0, gzip', 'identity', undefined), async (rows, accept) => {
    value = { rows };
    const response = await app.inject({ url: '/', headers: accept ? { 'accept-encoding': accept } : {} });
    const encoding = response.headers['content-encoding'];
    assert.equal(decode(encoding, response.rawPayload), JSON.stringify(value));
    assert.equal(response.headers.vary, 'Accept-Encoding');
    assert.equal(Number(response.headers['content-length'] ?? response.rawPayload.length), response.rawPayload.length);
    if (encoding) assert.equal(encoding, acceptedEncoding(accept)); else assert.ok(!acceptedEncoding(accept) || response.rawPayload.length < 1_400);
  }), propertyOptions(150));
  value = { rows: Array(500).fill('producto repetido') };
  assert.ok((await app.inject({ url: '/', headers: { 'accept-encoding': 'gzip, br' } })).rawPayload.length < 400);
  assert.equal(acceptedEncoding('br;q=0, gzip;q=0.5'), 'gzip'); assert.equal(acceptedEncoding('*'), null); assert.equal(acceptedEncoding(undefined), null);
  await app.close();
});

test('la interfaz se sirve ya comprimida, con la misma caché y tipo, y el service worker siempre del original', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nativos-static-'));
  const empty = async () => ({ rows: [], rowCount: 0 });
  const pool = { query: empty, connect: async () => ({ query: empty, release() {} }) } as unknown as Pool;
  try {
    await mkdir(join(root, 'assets'));
    const files = { 'index.html': '<!doctype html><title>Nativos</title>', 'pos.html': '<!doctype html><title>Caja</title>', 'sw.js': 'self.x=1;', 'assets/app-AbCd1234.js': 'console.log(1);'.repeat(200) };
    for (const [name, text] of Object.entries(files)) {
      await writeFile(join(root, name), text);
      // Como el build: solo los archivos cuyo nombre cambia con su contenido llevan copia comprimida.
      if (name.startsWith('assets/')) { await writeFile(join(root, name + '.br'), brotliCompressSync(text)); await writeFile(join(root, name + '.gz'), gzipSync(text)); }
    }
    const app = await createApp({ pool, origin: 'http://127.0.0.1:4391', staticRoot: root, notificationScheduler: false });
    try {
      for (const [url, name, cache, type] of [['/', 'index.html', 'no-store', 'text/html'], ['/caja', 'pos.html', 'no-store', 'text/html'], ['/sw.js', 'sw.js', 'no-store', 'javascript'],
        ['/assets/app-AbCd1234.js', 'assets/app-AbCd1234.js', 'public, max-age=31536000, immutable', 'javascript']] as const)
        for (const encoding of ['br', 'gzip', undefined]) {
          const response = await app.inject({ url, headers: { host: '127.0.0.1:4391', ...(encoding ? { 'accept-encoding': encoding } : {}) } });
          assert.equal(response.statusCode, 200, `${url} ${response.body}`);
          const expected = name.startsWith('assets/') ? encoding : undefined;
          assert.equal(response.headers['content-encoding'], expected, url);
          assert.equal(decode(expected, response.rawPayload), files[name]);
          assert.equal(response.headers['cache-control'], cache, url); assert.match(String(response.headers['content-type']), new RegExp(type));
          if (expected) assert.match(String(response.headers.vary), /accept-encoding/i);
        }
      await writeFile(join(root, 'sw.js'), 'self.x=2;');
      assert.equal((await app.inject({ url: '/sw.js', headers: { host: '127.0.0.1:4391', 'accept-encoding': 'gzip, br' } })).body, 'self.x=2;');
    } finally { await app.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});
