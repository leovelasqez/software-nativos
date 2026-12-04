import { readdir, readFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const validId = /^AC-\d{3}-\d{2}$/;
const required: unknown = JSON.parse(await readFile(resolve(root, 'contracts/acceptance-cases.json'), 'utf8'));
if (!Array.isArray(required) || required.some(id => typeof id !== 'string' || !validId.test(id))
  || new Set(required).size !== required.length) {
  throw new Error('Invalid or duplicate acceptance IDs in contracts/acceptance-cases.json');
}

const cases = new Map<string, Set<string>>();
for (const entry of await readdir(resolve(root, 'tests'), { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !entry.name.endsWith('.ts')) continue;
  const path = resolve(entry.parentPath, entry.name);
  const source = ts.createSourceFile(path, await readFile(path, 'utf8'), ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const registration = ts.isIdentifier(callee) && callee.text === 'test'
        || ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)
          && (callee.expression.text === 't' && callee.name.text === 'test'
            || callee.expression.text === 'test' && callee.name.text === 'step');
      const title = node.arguments[0];
      if (registration && title && ts.isStringLiteralLike(title)) {
        for (const match of title.text.matchAll(/\b(AC-\d{3})-(\d{2})((?:\/\d{2})*)\b/g)) {
          const location = relative(root, path).replaceAll('\\', '/');
          for (const number of [match[2]!, ...match[3]!.split('/').filter(Boolean)]) {
            const id = `${match[1]}-${number}`;
            const locations = cases.get(id) ?? new Set<string>();
            locations.add(location);
            cases.set(id, locations);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

const missing = required.filter(id => !cases.has(id));
if (missing.length) throw new Error(`Acceptance cases without a test registration: ${missing.join(', ')}`);

if (process.argv.includes('--json')) {
  const locations = Object.fromEntries([...cases.keys()].sort().map(id => [id, [...cases.get(id)!].sort()]));
  process.stdout.write(JSON.stringify(locations, null, 2) + '\n');
} else {
  process.stdout.write(`Acceptance cases: ${required.length} tracked, ${cases.size} with named tests.\n`);
}
