import type { Pool } from 'pg';

// Inventario de solo lectura de los datos operativos registrados antes de la
// puesta en marcha (ventas, turnos, caja, movimientos, puntos, compras...).
// Sirve para decidir con el dueño qué se borra como dato de prueba. No bloquea
// ni modifica nada; el resultado va a los logs como un evento JSON.
const queries: Record<string, string> = {
  shifts: `SELECT branch_id, count(*)::int AS n, count(*) FILTER (WHERE closed_at IS NULL)::int AS open,
      min(opened_at) AS first, max(opened_at) AS last FROM pos_shifts GROUP BY 1 ORDER BY 1`,
  sales: `SELECT branch_id, count(*)::int AS n, sum((data->>'total')::numeric)::text AS total,
      min(occurred_at) AS first, max(occurred_at) AS last FROM pos_sales GROUP BY 1 ORDER BY 1`,
  refunds: `SELECT count(*)::int AS n, coalesce(sum((data->>'total')::numeric), 0)::text AS total FROM pos_refunds`,
  orders: `SELECT (SELECT count(*)::int FROM pos_orders_v2) AS orders, (SELECT count(*)::int FROM pos_order_events) AS events,
      (SELECT count(*)::int FROM pos_orders_v2 o WHERE NOT EXISTS (SELECT 1 FROM pos_sales s WHERE s.order_id = o.id)) AS without_sale`,
  cashMovements: `SELECT class, count(*)::int AS n, sum(amount)::text AS amount FROM pos_cash_movements GROUP BY 1 ORDER BY 1`,
  receipts: `SELECT t.device_id, t.active, t.last_sequence, t.last_sync_at,
      (SELECT count(*)::int FROM pos_receipts r WHERE r.device_id = t.device_id) AS receipts FROM pos_terminals t ORDER BY 1`,
  movementsByKind: `SELECT kind, count(*)::int AS n, sum(quantity)::text AS qty, min(created_at) AS first, max(created_at) AS last
      FROM inventory_movements GROUP BY 1 ORDER BY 1`,
  stockMovementsAfterFirstSale: `SELECT kind, count(*)::int AS n FROM inventory_movements
      WHERE kind NOT IN ('sale', 'refund', 'waste') AND created_at > (SELECT min(occurred_at) FROM pos_sales) GROUP BY 1 ORDER BY 1`,
  itemsTouchedBySales: `SELECT count(DISTINCT (warehouse_id, item_id))::int AS n FROM inventory_movements WHERE kind IN ('sale', 'refund', 'waste')`,
  negativeBalances: `SELECT count(*)::int AS n FROM inventory_balances WHERE quantity < 0`,
  loyalty: `SELECT (SELECT count(*)::int FROM loyalty_members) AS members, (SELECT coalesce(sum(balance), 0)::text FROM loyalty_members) AS balance,
      (SELECT count(*)::int FROM loyalty_ledger) AS ledger, (SELECT count(*)::int FROM loyalty_ledger WHERE sale_id IS NOT NULL) AS ledger_with_sale,
      (SELECT count(*)::int FROM loyalty_cancellations) AS cancellations, (SELECT count(*)::int FROM loyalty_rules) AS rules`,
  customers: `SELECT id, data->>'name' AS name, (SELECT count(*)::int FROM pos_sales s WHERE s.data->'customer'->>'id' = c.id) AS sales,
      (SELECT balance FROM loyalty_members m WHERE m.customer_id = c.id) AS points FROM customers c ORDER BY 2 LIMIT 60`,
  suppliers: `SELECT id, data->>'name' AS name, created_at FROM suppliers ORDER BY created_at LIMIT 60`,
  purchases: `SELECT p.id, s.data->>'name' AS supplier, p.purchased_on, p.paid_amount::text, p.created_at,
      (SELECT count(*)::int FROM purchase_lines l WHERE l.purchase_id = p.id) AS lines FROM purchases p LEFT JOIN suppliers s ON s.id = p.supplier_id ORDER BY p.created_at LIMIT 60`,
  transfers: `SELECT count(*)::int AS n, min(created_at) AS first, max(created_at) AS last FROM inventory_transfers`,
  counts: `SELECT count(*)::int AS n, min(counted_at) AS first, max(counted_at) AS last FROM inventory_counts`,
  internalConsumptions: `SELECT count(*)::int AS n, min(created_at) AS first, max(created_at) AS last FROM inventory_internal_consumptions`,
  notifications: `SELECT type, state, count(*)::int AS n FROM notification_intents GROUP BY 1, 2 ORDER BY 1, 2`,
  sellers: `SELECT count(*)::int AS n FROM sellers`,
  auditByAction: `SELECT action, count(*)::int AS n FROM audit_events GROUP BY 1 ORDER BY 2 DESC LIMIT 40`,
  catalog: `SELECT (SELECT count(*)::int FROM catalog_products) AS products, (SELECT count(*)::int FROM product_versions) AS product_versions,
      (SELECT count(*)::int FROM recipe_versions) AS recipe_versions, (SELECT count(*)::int FROM inventory_items) AS items`,
  alegraHistory: `SELECT (SELECT count(*)::int FROM alegra_sales) AS sales, (SELECT coalesce(sum(total), 0)::text FROM alegra_sales) AS total`,
};

export async function testDataReport(pool: Pool) {
  const result: Record<string, unknown> = {};
  for (const [name, sql] of Object.entries(queries)) {
    try { result[name] = (await pool.query(sql)).rows; }
    catch (error) { result[name] = { error: error instanceof Error ? error.message : 'unknown_error' }; }
  }
  return result;
}
