import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import fc from 'fast-check';
import { serviceWorkerSource } from '../src/service-worker.ts';
import { propertyOptions } from './property-options.ts';

test('AC-021-06/AC-022-03: precarga reproducible de Caja y del inicio de Administración', async () => {
  const temporaryRoot = resolve('.local'); await mkdir(temporaryRoot, { recursive: true });
  const directory = await mkdtemp(join(temporaryRoot, 'sw-manifest-'));
  try {
    await mkdir(join(directory, 'dist/.vite'), { recursive: true });
    await writeFile(join(directory, 'dist/index.html'), '<html>Administración sintética</html>');
    await writeFile(join(directory, 'dist/pos.html'), '<html>Caja sintética</html>');
    await writeFile(join(directory, 'dist/.vite/manifest.json'), JSON.stringify({
      'index.html': { file: 'assets/admin.js', imports: ['shared'], dynamicImports: ['catalog'] },
      'pos.html': { file: 'assets/pos.js', imports: ['shared'], dynamicImports: ['receipt'] },
      shared: { file: 'assets/client-CUy.js', css: ['assets/client-CtO.css'], assets: ['assets/font.woff2'] },
      catalog: { file: 'assets/catalog.js' },
      receipt: { file: 'assets/receipt.js', imports: ['shared'] },
    }));
    await promisify(execFile)(process.execPath, [fileURLToPath(new URL('../scripts/build-offline.ts', import.meta.url))], { cwd: directory, windowsHide: true });
    const source = await readFile(join(directory, 'dist/sw.js'), 'utf8');
    const paths = JSON.parse(source.match(/const PATHS=(\[[^\n]*\]);/)?.[1] ?? 'null');
    assert.deepEqual(paths, ['/', '/caja', '/theme.js', '/manifest.webmanifest', '/nativos-icon.svg', '/assets/admin.js', '/assets/client-CUy.js', '/assets/client-CtO.css', '/assets/font.woff2', '/assets/pos.js', '/assets/receipt.js']);
  } finally {
    const target = await realpath(directory); const root = await realpath(temporaryRoot); const inside = relative(root, target);
    assert.ok(inside && inside !== '..' && !inside.startsWith('..' + sep) && !isAbsolute(inside));
    await rm(target, { recursive: true, force: true });
  }
});

test('AC-021-06 y AC-022-03 (propiedad): el manifiesto de inicio es idéntico al permutar recursos', async () => {
  const root = resolve('.local'); await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, 'sw-property-'));
  const manifestPath = join(directory, 'dist/.vite/manifest.json');
  const build = promisify(execFile);
  const script = fileURLToPath(new URL('../scripts/build-offline.ts', import.meta.url));
  try {
    await mkdir(join(directory, 'dist/.vite'), { recursive: true });
    await writeFile(join(directory, 'dist/index.html'), '<html>Administración</html>');
    await writeFile(join(directory, 'dist/pos.html'), '<html>Caja</html>');
    const buildManifest = async (assets: string[]) => {
      const manifest = Object.fromEntries(assets.map(file => [file, { file: `assets/${file}.js` }]));
      await writeFile(manifestPath, JSON.stringify({ ...manifest,
        'pos.html': { file: 'assets/pos.js', imports: assets, dynamicImports: ['caja'] },
        'index.html': { file: 'assets/admin.js', dynamicImports: ['catalog'] },
        caja: { file: 'assets/receipt.js' }, catalog: { file: 'assets/catalog.js' },
      }));
      await build(process.execPath, [script], { cwd: directory, windowsHide: true });
      return readFile(join(directory, 'dist/sw.js'), 'utf8');
    };
    const asset = fc.string({ unit: fc.constantFrom(...'AZaz09_-'), minLength: 2, maxLength: 8 });
    await fc.assert(fc.asyncProperty(fc.uniqueArray(asset, { minLength: 2, maxLength: 12 }), async assets => {
      const first = await buildManifest(assets);
      assert.equal(await buildManifest(assets.toReversed()), first);
      const paths = JSON.parse(first.match(/const PATHS=(\[[^\n]*\]);/)?.[1] ?? 'null');
      assert.deepEqual(paths.slice(5), [...assets.map(name => `/assets/${name}.js`),
        '/assets/admin.js', '/assets/pos.js', '/assets/receipt.js'].sort());
    }), { ...propertyOptions(8), examples: [[['z9', 'A9', 'a0']]] });
  } finally {
    const target = await realpath(directory); const parent = await realpath(root); const inside = relative(parent, target);
    assert.ok(inside && inside !== '..' && !inside.startsWith('..' + sep) && !isAbsolute(inside));
    await rm(target, { recursive: true, force: true });
  }
});

test('AC-019-06: activación retira solo caches anteriores de la interfaz y excluye API', async () => {
  const caches = new Set(['nativos-shell-old', 'nativos-shell-current', 'other-cache']);
  const events = new Map<string, (event: unknown) => void>();
  let claimed = false;
  let skipped = false;
  let loginReady = true;
  runInNewContext(serviceWorkerSource('current', ['/', '/caja', '/assets/app.js']), {
    URL,
    MessageChannel,setTimeout,clearTimeout,
    self: { location: { origin: 'https://nativos.example' }, skipWaiting:async()=>{skipped=true;}, clients: { matchAll:async()=>[{postMessage:(_message:unknown,ports:MessagePort[])=>ports[0]!.postMessage({ready:loginReady})}],claim: async () => { claimed = true; } }, addEventListener: (kind: string, fn: (event: unknown) => void) => events.set(kind, fn) },
    caches: { keys: async () => [...caches], delete: async (name: string) => caches.delete(name) },
  });
  let activation: Promise<unknown> | undefined;
  events.get('activate')!({ waitUntil: (result: Promise<unknown>) => { activation = result; } });
  await activation;
  assert.equal(claimed, true);
  assert.equal(skipped,false);
  events.get('message')!({data:{type:'unrelated'},waitUntil:()=>{throw new Error('Unexpected update');}});
  assert.equal(skipped,false);
  let update:Promise<unknown>|undefined;
  events.get('message')!({data:{type:'nativos-login-update'},waitUntil:(promise:Promise<unknown>)=>{update=promise;}});
  await update;assert.equal(skipped,true);
  loginReady=false;skipped=false;
  events.get('message')!({data:{type:'nativos-login-update'},waitUntil:(promise:Promise<unknown>)=>{update=promise;}});
  await update;assert.equal(skipped,false);
  assert.deepEqual([...caches], ['nativos-shell-current', 'other-cache']);
  for (const url of ['https://nativos.example/api/me', 'https://other.example/assets/app.js']) {
    let intercepted = false;
    events.get('fetch')!({ request: { url, method: 'GET' }, respondWith: () => { intercepted = true; } });
    assert.equal(intercepted, false);
  }
});
