import { resolve } from 'node:path';
import { Pool } from 'pg';
import { createApp } from '../src/server/app.ts';
import { migrate } from '../src/server/db.ts';
import { productionConfig } from '../src/server/production-config.ts';
import { invariantReport } from '../src/server/invariants.ts';
import { testDataReport } from '../src/server/test-data-report.ts';
import { purgeTestData } from '../src/server/test-data-purge.ts';

const config = productionConfig();
const pool = new Pool({
  connectionString: config.databaseUrl,
  max: config.poolMax,
  connectionTimeoutMillis: 10_000,
  idleTimeoutMillis: 30_000,
});

let app: Awaited<ReturnType<typeof createApp>> | null = null;
let closing = false;

async function shutdown() {
  if (closing) return;
  closing = true;
  if (app) await app.close();
  await pool.end();
}

try {
  await migrate(pool);
  // Limpieza única de datos de prueba previa a la puesta en marcha (9-12-2026, autorizada por el dueño).
  // Corre antes de aceptar conexiones; no hace nada después del corte, si ya se hizo o si hay un turno abierto.
  try { console.log(JSON.stringify({ event: 'test_data.purge', ...await purgeTestData(pool) })); }
  catch (error) { console.error(JSON.stringify({ event: 'test_data.purge_failed', message: error instanceof Error ? error.message : 'unknown_error' })); }
  app = await createApp({ pool, origin: config.origin, staticRoot: resolve('dist'),
    ...(config.setupToken ? { setupToken: config.setupToken } : {}) });
  await app.listen({ port: config.port, host: '0.0.0.0' });
  console.log(`Nativos disponible en ${config.origin}`);
  // Revisión de solo lectura en segundo plano: deja en los logs las reglas de docs/invariants.md que la base no cumple.
  void invariantReport(pool).then(report => console.log(JSON.stringify({ event: 'invariants.checked', ...report })),
    error => console.warn(JSON.stringify({ event: 'invariants.check_failed', message: error instanceof Error ? error.message : 'unknown_error' })));
  // Inventario temporal (solo lectura) de los datos de prueba previos a la puesta en marcha del 9-12-2026.
  void testDataReport(pool).then(report => console.log(JSON.stringify({ event: 'test_data.inventory', ...report })),
    error => console.warn(JSON.stringify({ event: 'test_data.inventory_failed', message: error instanceof Error ? error.message : 'unknown_error' })));
  process.once('SIGINT', () => { void shutdown(); });
  process.once('SIGTERM', () => { void shutdown(); });
} catch (error) {
  console.error('No se pudo iniciar Nativos en el entorno alojado.', error instanceof Error ? error.message : 'unknown_error');
  await shutdown();
  process.exitCode = 1;
}
