import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { isTemporaryCluster } from '../scripts/local-postgres.ts';

test('solo las bases de prueba se borran al terminar: nunca las de desarrollo, el piloto ni otra carpeta', () => {
  const id = randomUUID();
  for (const name of [`.local/test-${id}`, `.local/e2e-${id}`, `.local/reports-filters-test-${id}`]) assert.equal(isTemporaryCluster(name), true, name);
  for (const name of ['.local', '.local/development', '.local/pilot', '.local/pilot-backups', '.local/backups', '.local/alegra-history', `.local/${id}`, `.local/pilot/test-${id}`,
    `.local/test-${id}/backups`, `.local/../test-${id}`, `test-${id}`, `/var/lib/test-${id}`]) assert.equal(isTemporaryCluster(name), false, name);
});
