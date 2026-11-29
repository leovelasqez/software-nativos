import { writeFile, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { serviceWorkerSource } from '../src/service-worker.ts';

type Chunk = { file: string; imports?: string[]; dynamicImports?: string[]; css?: string[]; assets?: string[] };
const manifest = JSON.parse(await readFile('dist/.vite/manifest.json', 'utf8')) as Record<string, Chunk>;
const assets = new Set<string>();
const visited = new Set<string>();
function addChunk(key: string, includeDynamicImports: boolean) {
  if (visited.has(key)) return;
  visited.add(key);
  const chunk = manifest[key];
  if (!chunk) throw new Error('Falta un recurso de inicio en el manifiesto: ' + key);
  for (const path of [chunk.file, ...(chunk.css ?? []), ...(chunk.assets ?? [])]) assets.add('/' + path);
  for (const reference of chunk.imports ?? []) addChunk(reference, includeDynamicImports);
  if (includeDynamicImports) for (const reference of chunk.dynamicImports ?? []) addChunk(reference, true);
}
// Visit all of Caja first, including its deferred modules, then the Administration shell.
addChunk('pos.html', true);
addChunk('index.html', false);
const paths = ['/', '/caja', '/theme.js', '/manifest.webmanifest', '/nativos-icon.svg', ...[...assets].sort()];
const version = createHash('sha256').update(await readFile('dist/index.html'))
  .update(await readFile('dist/pos.html')).update(JSON.stringify(paths)).digest('hex').slice(0, 16);
await writeFile('dist/sw.js', serviceWorkerSource(version, paths));
