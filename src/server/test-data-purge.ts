import type { Pool, PoolClient } from 'pg';

// Limpieza única de los datos de prueba registrados antes de la puesta en marcha
// del 9-12-2026 a las 9:00 a. m. (Bogotá). Decisiones del dueño (Leo, 9-12):
// - Se borran todas las ventas, devoluciones, pedidos, turnos y movimientos de
//   caja; el stock que descontaron vuelve (se borran sus movimientos de
//   inventario y el saldo derivado se ajusta por trigger).
// - Se borran los clientes y sus puntos, la compra y el proveedor de prueba, y
//   los avisos de WhatsApp de esos turnos y ventas.
// - No se tocan: catálogo, precios, recetas, el resto del inventario, Historial
//   Alegra, numeración de comprobantes (pos_receipts/pos_terminals) ni bitácora.
// Antes de borrar copia cada fila en el esquema RESPALDO, en la misma
// transacción. Se niega a correr si hay un turno abierto o cualquier dato de
// caja posterior al corte, y no repite si ya quedó registrada en la bitácora.
export const PURGE_CUTOFF = '2026-12-09T14:00:00Z';
export const RESPALDO = 'respaldo_pruebas_20261209';
const TEST_SUPPLIER = 'Proveedor prueba Claude';
const ACTION = 'test_data.purged';

// Orden de borrado: hijos antes que padres. Cada condición se evalúa antes de borrar.
const targets: { table: string; where: string }[] = [
  { table: 'notification_delivery_events', where: `intent_id IN (SELECT id FROM notification_intents WHERE causal_id IN (SELECT id FROM pos_shifts UNION ALL SELECT id FROM pos_sales))` },
  { table: 'notification_attempts', where: `intent_id IN (SELECT id FROM notification_intents WHERE causal_id IN (SELECT id FROM pos_shifts UNION ALL SELECT id FROM pos_sales))` },
  { table: 'notification_intents', where: `causal_id IN (SELECT id FROM pos_shifts UNION ALL SELECT id FROM pos_sales)` },
  { table: 'inventory_movements', where: `kind IN ('sale', 'refund', 'waste') OR purchase_id IN (SELECT p.id FROM purchases p JOIN suppliers s ON s.id = p.supplier_id WHERE s.data->>'name' = '${TEST_SUPPLIER}')` },
  { table: 'loyalty_ledger', where: 'true' },
  { table: 'loyalty_cancellations', where: 'true' },
  { table: 'loyalty_members', where: 'true' },
  { table: 'customers', where: 'true' },
  { table: 'pos_refunds', where: 'true' },
  { table: 'pos_cash_movements', where: 'true' },
  { table: 'pos_sales', where: 'true' },
  { table: 'pos_order_events', where: 'true' },
  { table: 'pos_orders_v2', where: 'true' },
  { table: 'pos_shifts', where: 'true' },
  { table: 'purchase_lines', where: `purchase_id IN (SELECT p.id FROM purchases p JOIN suppliers s ON s.id = p.supplier_id WHERE s.data->>'name' = '${TEST_SUPPLIER}')` },
  { table: 'purchases', where: `supplier_id IN (SELECT id FROM suppliers WHERE data->>'name' = '${TEST_SUPPLIER}')` },
  { table: 'suppliers', where: `data->>'name' = '${TEST_SUPPLIER}'` },
];

async function appendOnlyTriggers(c: PoolClient, table: string) {
  return (await c.query(`SELECT t.tgname FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
    WHERE t.tgrelid = $1::regclass AND NOT t.tgisinternal AND p.proname = 'protect_catalog_history'`, [table])).rows.map(r => r.tgname as string);
}

export async function purgeTestData(pool: Pool, now = new Date()) {
  if (now >= new Date(PURGE_CUTOFF)) return { status: 'skipped', reason: 'after_cutoff' };
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('SELECT pg_advisory_xact_lock(7301)');
    if ((await c.query('SELECT 1 FROM audit_events WHERE action = $1', [ACTION])).rowCount) { await c.query('ROLLBACK'); return { status: 'skipped', reason: 'already_done' }; }
    const blockers = (await c.query(`SELECT
        (SELECT count(*)::int FROM pos_shifts WHERE closed_at IS NULL) AS open_shifts,
        (SELECT count(*)::int FROM pos_shifts WHERE opened_at >= $1) AS shifts_after,
        (SELECT count(*)::int FROM pos_sales WHERE occurred_at >= $1) AS sales_after`, [PURGE_CUTOFF])).rows[0];
    if (blockers.open_shifts || blockers.shifts_after || blockers.sales_after) { await c.query('ROLLBACK'); return { status: 'blocked', ...blockers }; }

    const stockBefore = (await c.query('SELECT count(*)::int AS negative FROM inventory_balances WHERE quantity < 0')).rows[0].negative;
    await c.query(`CREATE SCHEMA ${RESPALDO}`);
    await c.query(`CREATE TABLE ${RESPALDO}.inventory_balances AS SELECT * FROM inventory_balances`);
    const copied: Record<string, number> = {};
    for (const { table, where } of targets) {
      copied[table] = (await c.query(`CREATE TABLE ${RESPALDO}.${table} AS SELECT * FROM ${table} WHERE ${where}`)).rowCount ?? 0;
    }
    const deleted: Record<string, number> = {};
    for (const { table } of targets) {
      const triggers = await appendOnlyTriggers(c, table);
      for (const name of triggers) await c.query(`ALTER TABLE ${table} DISABLE TRIGGER ${name}`);
      // Borra exactamente lo copiado al respaldo (misma condición, ya fijada en la copia).
      const key = table === 'loyalty_members' ? 'customer_id' : table === 'loyalty_cancellations' ? 'operation_id' : 'id';
      deleted[table] = (await c.query(`DELETE FROM ${table} WHERE ${key} IN (SELECT ${key} FROM ${RESPALDO}.${table})`)).rowCount ?? 0;
      for (const name of triggers) await c.query(`ALTER TABLE ${table} ENABLE TRIGGER ${name}`);
    }
    for (const table of Object.keys(copied)) if (copied[table] !== deleted[table]) throw new Error(`purge_mismatch:${table}`);
    const stockAfter = (await c.query('SELECT count(*)::int AS negative FROM inventory_balances WHERE quantity < 0')).rows[0].negative;
    const alegra = (await c.query('SELECT count(*)::int AS n FROM alegra_sales')).rows[0].n;
    await c.query(`INSERT INTO audit_events(actor_id, actor_kind, device_id, branch_id, scope_branch_ids, operation_id, action, reason, changes)
      VALUES ('system', 'agent', 'server', NULL, '{}', 'test-data-purge-20261209', $1, $2, $3)`,
      [ACTION, 'Borrado de datos de prueba antes de la puesta en marcha (autorizado por el dueño)', JSON.stringify({ cutoff: PURGE_CUTOFF, backupSchema: RESPALDO, deleted })]);
    await c.query('COMMIT');
    return { status: 'done', backupSchema: RESPALDO, deleted, negativeBalances: { before: stockBefore, after: stockAfter }, alegraSales: alegra };
  } catch (error) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally { c.release(); }
}
