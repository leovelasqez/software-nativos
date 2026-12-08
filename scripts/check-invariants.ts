// Revisa el catálogo de invariantes (docs/invariants.md) contra una base existente.
// Uso: DATABASE_URL=... node scripts/check-invariants.ts
// Abre una transacción de solo lectura con una única instantánea; no modifica datos.
import { Pool } from 'pg';
import { findViolations, invariantChecks } from '../src/server/invariants.ts';

const url = process.env.DATABASE_URL;
if (!url) { console.error('Define DATABASE_URL.'); process.exit(2); }
const pool = new Pool({ connectionString: url, max: 1 });
const client = await pool.connect();
try {
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const violations = await findViolations(client);
  await client.query('ROLLBACK');
  console.log(JSON.stringify({ checked: invariantChecks.length, violations }, null, 2));
  process.exitCode = violations.length ? 1 : 0;
} finally { client.release(); await pool.end(); }
