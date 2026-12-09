// Revisa el catálogo de invariantes (docs/invariants.md) contra una base existente.
// Uso: DATABASE_URL=... node scripts/check-invariants.ts
// Abre una transacción de solo lectura con una única instantánea; no modifica datos.
import { Pool } from 'pg';
import { invariantReport } from '../src/server/invariants.ts';

const url = process.env.DATABASE_URL;
if (!url) { console.error('Define DATABASE_URL.'); process.exit(2); }
const pool = new Pool({ connectionString: url, max: 1 });
try {
  const report = await invariantReport(pool, 20);
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.violations.length ? 1 : 0;
} finally { await pool.end(); }
