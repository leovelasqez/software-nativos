import type { Pool, PoolClient } from 'pg';

// Catálogo de invariantes de datos. Cada consulta devuelve las filas que violan
// la regla; un estado correcto devuelve cero filas en todas. La justificación de
// cada una y su estado (demostrada, contraejemplo, sin verificar) está en
// docs/invariants.md. Solo lectura: no bloquea ni modifica datos.
export interface InvariantCheck { id: string; rule: string; sql: string }

const saleLines = `jsonb_array_elements(coalesce(s.data->'lines','[]'::jsonb))`;

export const invariantChecks: InvariantCheck[] = [
  { id: 'INV-01', rule: 'El saldo derivado de cada bodega y artículo es la suma de sus movimientos.',
    sql: `SELECT warehouse_id, item_id, m.total::text AS movements, b.quantity::text AS balance
      FROM (SELECT warehouse_id, item_id, sum(quantity) AS total FROM inventory_movements GROUP BY 1, 2) m
      FULL JOIN inventory_balances b USING (warehouse_id, item_id)
      WHERE m.total IS DISTINCT FROM b.quantity AND NOT (m.total IS NULL AND b.quantity = 0)` },
  { id: 'INV-02', rule: 'Una reversión anula exactamente un inicial vigente: mismo artículo, misma bodega y cantidad opuesta.',
    sql: `SELECT r.id FROM inventory_movements r LEFT JOIN inventory_movements o ON o.id = r.reverses_id
      WHERE r.kind = 'reversal' AND (o.id IS NULL OR o.kind NOT IN ('initial', 'import_initial')
        OR o.item_id <> r.item_id OR o.warehouse_id <> r.warehouse_id OR r.quantity <> -o.quantity)` },
  { id: 'INV-03', rule: 'Cada bodega y artículo tiene como máximo un inicial vigente (no revertido).',
    sql: `SELECT warehouse_id, item_id, count(*) FROM inventory_movements m
      WHERE kind IN ('initial', 'import_initial') AND NOT EXISTS (SELECT 1 FROM inventory_movements r WHERE r.reverses_id = m.id)
      GROUP BY 1, 2 HAVING count(*) > 1` },
  { id: 'INV-04', rule: 'El consumo de inventario de cada venta coincide con el consumo guardado en la venta, en su bodega.',
    sql: `WITH expected AS (SELECT s.id, c->>'itemId' AS item, sum((c->>'quantity')::numeric) AS q
        FROM pos_sales s, jsonb_array_elements(coalesce(s.data->'consumption', '[]'::jsonb)) c GROUP BY 1, 2),
      actual AS (SELECT sale_id AS id, item_id AS item, -sum(quantity) AS q FROM inventory_movements WHERE kind = 'sale' GROUP BY 1, 2)
      SELECT id, item, e.q::text AS expected, a.q::text AS actual FROM expected e FULL JOIN actual a USING (id, item)
      WHERE e.q IS DISTINCT FROM a.q
      UNION ALL
      SELECT m.sale_id, m.item_id, s.data->>'warehouseId', m.warehouse_id FROM inventory_movements m JOIN pos_sales s ON s.id = m.sale_id
      WHERE m.kind = 'sale' AND s.data ? 'warehouseId' AND m.warehouse_id <> s.data->>'warehouseId'` },
  { id: 'INV-05', rule: 'Cada devolución reingresa exactamente las unidades recuperables que registra.',
    sql: `WITH expected AS (SELECT r.id, c->>'itemId' AS item, sum((c->>'quantity')::numeric) AS q
        FROM pos_refunds r, jsonb_array_elements(coalesce(r.data->'consumption', '[]'::jsonb)) c GROUP BY 1, 2),
      actual AS (SELECT m.event_id AS id, m.item_id AS item, sum(m.quantity) AS q FROM inventory_movements m
        JOIN pos_refunds r ON r.id = m.event_id AND r.sale_id = m.sale_id WHERE m.kind = 'refund' GROUP BY 1, 2)
      SELECT id, item, e.q::text AS expected, a.q::text AS actual FROM expected e FULL JOIN actual a USING (id, item)
      WHERE e.q IS DISTINCT FROM a.q
      UNION ALL SELECT m.id, m.item_id, 'refund', 'sin devolución' FROM inventory_movements m
      WHERE m.kind = 'refund' AND NOT EXISTS (SELECT 1 FROM pos_refunds r WHERE r.id = m.event_id AND r.sale_id = m.sale_id)` },
  { id: 'INV-06', rule: 'Lo devuelto de cada línea nunca supera lo vendido y siempre pertenece a la venta.',
    sql: `SELECT r.sale_id, l->>'lineId' AS line, sum((l->>'quantity')::numeric)::text AS refunded, min(sl->>'quantity') AS sold
      FROM pos_refunds r CROSS JOIN jsonb_array_elements(r.data->'lines') l JOIN pos_sales s ON s.id = r.sale_id
      LEFT JOIN LATERAL (SELECT x AS sl FROM jsonb_array_elements(s.data->'lines') x WHERE x->>'id' = l->>'lineId') line ON true
      GROUP BY 1, 2 HAVING bool_or(sl IS NULL) OR sum((l->>'quantity')::numeric) > min((sl->>'quantity')::numeric)` },
  { id: 'INV-07', rule: 'La suma de las devoluciones de una venta nunca supera su total.',
    sql: `SELECT s.id, s.data->>'total' AS total, sum((r.data->>'total')::numeric)::text AS refunded
      FROM pos_sales s JOIN pos_refunds r ON r.sale_id = s.id GROUP BY s.id HAVING sum((r.data->>'total')::numeric) > (s.data->>'total')::numeric` },
  { id: 'INV-08', rule: 'Cada venta cuadra: total en pesos enteros, medios aplicados = total, reparto por línea + propina + envío = total y efectivo neto = efectivo recibido − cambio.',
    sql: `SELECT s.id FROM pos_sales s WHERE s.data ? 'products' AND (
        (s.data->>'total')::numeric % 1 <> 0
        OR (SELECT coalesce(sum((p->>'applied')::numeric), 0) FROM jsonb_array_elements(s.data->'payments') p) <> (s.data->>'total')::numeric
        OR (SELECT coalesce(sum((l->>'paidAmount')::numeric), 0) FROM ${saleLines} l) + (s.data->>'tipPaid')::numeric + (s.data->>'shippingPaid')::numeric <> (s.data->>'total')::numeric
        OR (SELECT coalesce(sum((p->>'received')::numeric), 0) FROM jsonb_array_elements(s.data->'payments') p WHERE p->>'method' = 'cash') - (s.data->>'change')::numeric <> s.cash_applied
        OR (s.data->>'change')::numeric < 0)
      UNION ALL SELECT s.id FROM pos_sales s WHERE s.cash_applied <> (s.data->>'cashApplied')::numeric
        OR NOT (s.data ? 'products') AND s.cash_applied NOT IN (0, (s.data->>'total')::numeric)` },
  { id: 'INV-09', rule: 'Cada devolución cuadra: medios = total, efectivo registrado = −efectivo devuelto.',
    sql: `SELECT r.id FROM pos_refunds r WHERE
        (SELECT coalesce(sum((p->>'received')::numeric), 0) FROM jsonb_array_elements(r.data->'payments') p) <> (r.data->>'total')::numeric
        OR r.cash_applied <> (r.data->>'cashApplied')::numeric
        OR r.cash_applied <> -(SELECT coalesce(sum((p->>'received')::numeric), 0) FROM jsonb_array_elements(r.data->'payments') p WHERE p->>'method' = 'cash')` },
  { id: 'INV-10', rule: 'Un turno cerrado conserva esperado = base + efectivo de ventas + devoluciones + movimientos + correcciones de medio de pago, y diferencia = contado − esperado.',
    sql: `SELECT id, expected::text, difference::text, total::text FROM (
        SELECT s.*, s.opening_cash
          + (SELECT coalesce(sum(cash_applied), 0) FROM pos_sales WHERE shift_id = s.id)
          + (SELECT coalesce(sum(cash_applied), 0) FROM pos_refunds WHERE shift_id = s.id)
          + (SELECT coalesce(sum(cash_delta), 0) FROM pos_cash_movements WHERE shift_id = s.id)
          + (SELECT coalesce(sum(cash_applied), 0) FROM pos_payment_corrections WHERE shift_id = s.id) AS total
        FROM pos_shifts s WHERE closed_at IS NOT NULL) x
      WHERE expected IS DISTINCT FROM total OR difference IS DISTINCT FROM counted - total` },
  { id: 'INV-11', rule: 'Los movimientos de caja tienen el efecto correcto y una corrección anula, una sola vez, un movimiento vigente del mismo turno, medio e importe.',
    sql: `SELECT m.id FROM pos_cash_movements m LEFT JOIN pos_cash_movements o ON o.id = m.reverses_id
      WHERE (m.class <> 'correction' AND (m.reverses_id IS NOT NULL OR m.cash_delta <>
          CASE WHEN m.payment_method <> 'cash' THEN 0 WHEN m.class = 'income' THEN m.amount ELSE -m.amount END))
        OR (m.class = 'correction' AND (o.id IS NULL OR o.class = 'correction' OR o.shift_id <> m.shift_id
          OR o.payment_method <> m.payment_method OR o.amount <> m.amount OR m.cash_delta <> -o.cash_delta))` },
  { id: 'INV-12', rule: 'El cursor de cada navegador de Caja apunta a su último acuse, las secuencias son contiguas y cada acuse encadena con el anterior.',
    sql: `SELECT t.device_id, t.installation_id, 'cursor' AS issue FROM pos_terminals t
        LEFT JOIN pos_receipts r ON r.device_id = t.device_id AND r.installation_id = t.installation_id AND r.sequence = t.last_sequence
        WHERE t.last_sequence > 0 AND r.operation_id IS DISTINCT FROM t.last_operation_id
          AND NOT (r.operation_id IS NULL AND NOT EXISTS (SELECT 1 FROM pos_receipts x WHERE x.device_id = t.device_id AND x.installation_id = t.installation_id))
      UNION ALL SELECT r.device_id, r.installation_id, 'después del cursor' FROM pos_receipts r
        JOIN pos_terminals t ON t.device_id = r.device_id AND t.installation_id = r.installation_id WHERE r.sequence > t.last_sequence
      UNION ALL SELECT device_id, installation_id, 'hueco' FROM pos_receipts GROUP BY 1, 2 HAVING max(sequence) - min(sequence) + 1 <> count(*)
      UNION ALL SELECT r.device_id, r.installation_id, 'cadena' FROM pos_receipts r
        JOIN pos_receipts p ON p.device_id = r.device_id AND p.installation_id = r.installation_id AND p.sequence = r.sequence - 1
        WHERE r.response ? 'receipt' AND r.response->'receipt'->>'previousOperationId' IS DISTINCT FROM p.operation_id` },
  { id: 'INV-13', rule: 'Toda venta, devolución y evento de pedido nace de una operación de Caja con acuse.',
    sql: `SELECT 'venta', id FROM pos_sales s WHERE NOT EXISTS (SELECT 1 FROM pos_receipts r WHERE r.operation_id = s.id)
      UNION ALL SELECT 'devolución', id FROM pos_refunds x WHERE NOT EXISTS (SELECT 1 FROM pos_receipts r WHERE r.operation_id = x.id)
      UNION ALL SELECT 'evento', id FROM pos_order_events x WHERE NOT EXISTS (SELECT 1 FROM pos_receipts r WHERE r.operation_id = x.id)
      UNION ALL SELECT 'corrección de medio', id FROM pos_payment_corrections x WHERE NOT EXISTS (SELECT 1 FROM pos_receipts r WHERE r.operation_id = x.id)` },
  { id: 'INV-14', rule: 'El saldo de puntos de cada cliente es la suma de su libro de puntos.',
    sql: `SELECT m.customer_id, m.balance::text, l.total::text FROM loyalty_members m
      LEFT JOIN (SELECT customer_id, sum((data->>'delta')::numeric) AS total FROM loyalty_ledger GROUP BY 1) l USING (customer_id)
      WHERE m.balance <> coalesce(l.total, 0)` },
  { id: 'INV-15', rule: 'Un traslado se despacha completo una vez, se recibe solo después y nunca más de lo despachado; sus movimientos reflejan cada evento en la bodega correcta.',
    sql: `SELECT l.id::text, 'recibido > despachado' FROM inventory_transfer_lines l
        WHERE (SELECT coalesce(sum(el.base_quantity), 0) FROM inventory_transfer_event_lines el JOIN inventory_transfer_events e ON e.id = el.event_id
          WHERE el.line_id = l.id AND e.kind = 'receipt') > l.base_quantity
      UNION ALL SELECT e.id, 'recepción sin despacho' FROM inventory_transfer_events e WHERE e.kind = 'receipt'
        AND NOT EXISTS (SELECT 1 FROM inventory_transfer_events d WHERE d.transfer_id = e.transfer_id AND d.kind = 'dispatch')
      UNION ALL SELECT d.id, 'despacho parcial' FROM inventory_transfer_events d JOIN inventory_transfer_lines l ON l.transfer_id = d.transfer_id
        LEFT JOIN inventory_transfer_event_lines el ON el.event_id = d.id AND el.line_id = l.id
        WHERE d.kind = 'dispatch' AND el.base_quantity IS DISTINCT FROM l.base_quantity
      UNION ALL SELECT coalesce(x.event_id, y.event_id), 'movimiento' FROM
        (SELECT e.id AS event_id, l.item_id, CASE e.kind WHEN 'dispatch' THEN t.source_warehouse_id ELSE t.target_warehouse_id END AS warehouse_id,
            sum(CASE e.kind WHEN 'dispatch' THEN -el.base_quantity ELSE el.base_quantity END) AS q
          FROM inventory_transfer_events e JOIN inventory_transfers t ON t.id = e.transfer_id
          JOIN inventory_transfer_event_lines el ON el.event_id = e.id JOIN inventory_transfer_lines l ON l.id = el.line_id GROUP BY 1, 2, 3) x
        FULL JOIN (SELECT transfer_event_id AS event_id, item_id, warehouse_id, sum(quantity) AS q FROM inventory_movements
          WHERE transfer_event_id IS NOT NULL GROUP BY 1, 2, 3) y USING (event_id, item_id, warehouse_id)
        WHERE x.q IS DISTINCT FROM y.q` },
  { id: 'INV-16', rule: 'Un conteo registra diferencia = contado − esperado y la ajusta con un único movimiento del mismo signo en su bodega.',
    sql: `SELECT l.id FROM inventory_count_lines l WHERE l.difference <> l.actual_quantity - l.expected_quantity OR l.actual_quantity < 0
      UNION ALL SELECT coalesce(x.count_id, y.count_id) FROM
        (SELECT l.count_id, l.item_id, c.warehouse_id, sum(l.difference) AS q FROM inventory_count_lines l JOIN inventory_counts c ON c.id = l.count_id
          WHERE l.difference <> 0 GROUP BY 1, 2, 3) x
        FULL JOIN (SELECT count_id, item_id, warehouse_id, sum(quantity) AS q FROM inventory_movements WHERE count_id IS NOT NULL GROUP BY 1, 2, 3) y
        USING (count_id, item_id, warehouse_id) WHERE x.q IS DISTINCT FROM y.q
      UNION ALL SELECT id FROM inventory_movements WHERE count_id IS NOT NULL AND (quantity = 0 OR (kind = 'adjustment_in') <> (quantity > 0))` },
  { id: 'INV-17', rule: 'Compras y consumos internos mueven exactamente sus líneas en su bodega (la anulación va aparte, INV-24); en una compra de catálogo lo pagado es la suma de artículos y gastos.',
    sql: `SELECT coalesce(x.purchase_id, y.purchase_id) FROM
        (SELECT l.purchase_id, l.item_id, p.warehouse_id, sum(l.base_quantity) AS q FROM purchase_lines l JOIN purchases p ON p.id = l.purchase_id GROUP BY 1, 2, 3) x
        FULL JOIN (SELECT purchase_id, item_id, warehouse_id, sum(quantity) AS q FROM inventory_movements WHERE kind = 'purchase' GROUP BY 1, 2, 3) y
        USING (purchase_id, item_id, warehouse_id) WHERE x.q IS DISTINCT FROM y.q
      UNION ALL SELECT p.id FROM purchases p WHERE NOT (p.data ? 'invoiceNumber')
        AND p.paid_amount <> (SELECT coalesce(sum(line_total), 0) FROM purchase_lines WHERE purchase_id = p.id)
          + (SELECT coalesce(sum((e->>'lineTotal')::numeric), 0) FROM jsonb_array_elements(coalesce(p.data->'expenseLines', '[]'::jsonb)) e)
      UNION ALL SELECT coalesce(x.id, y.id) FROM
        (SELECT l.consumption_id AS id, l.item_id, c.warehouse_id, -sum(l.base_quantity) AS q FROM inventory_internal_consumption_lines l
          JOIN inventory_internal_consumptions c ON c.id = l.consumption_id GROUP BY 1, 2, 3) x
        FULL JOIN (SELECT internal_consumption_id AS id, item_id, warehouse_id, sum(quantity) AS q FROM inventory_movements
          WHERE internal_consumption_id IS NOT NULL GROUP BY 1, 2, 3) y USING (id, item_id, warehouse_id) WHERE x.q IS DISTINCT FROM y.q` },
  { id: 'INV-18', rule: 'La versión vigente de cada producto y su receta activa existen, y la receta activa está publicada como activa.',
    sql: `SELECT p.id FROM catalog_products p WHERE NOT EXISTS (SELECT 1 FROM product_versions v WHERE v.product_id = p.id AND v.version = p.current_version)
        OR (p.active_recipe_version IS NOT NULL AND NOT EXISTS (SELECT 1 FROM recipe_versions r WHERE r.product_id = p.id
          AND r.version = p.active_recipe_version AND r.data->>'state' = 'active'))
        OR (p.kind = 'finished' AND p.active_recipe_version IS NOT NULL)` },
  { id: 'INV-19', rule: 'Si hay usuarios humanos, queda al menos un dueño activo con administración.',
    sql: `SELECT 'sin administrador' WHERE EXISTS (SELECT 1 FROM app_users WHERE kind = 'human')
      AND NOT EXISTS (SELECT 1 FROM app_users WHERE kind = 'human' AND active AND role = 'owner' AND 'settings.manage' = ANY(actions))` },
  { id: 'INV-20', rule: 'Cada sucursal tiene al menos un dueño activo con administración que la incluye.',
    sql: `SELECT b.id FROM branches b WHERE EXISTS (SELECT 1 FROM app_users WHERE kind = 'human') AND NOT EXISTS (SELECT 1 FROM app_users u
      WHERE u.kind = 'human' AND u.active AND u.role = 'owner' AND 'settings.manage' = ANY(u.actions) AND b.id = ANY(u.branch_ids))` },
  { id: 'INV-21', rule: 'Un pedido v2 solo se cobra mediante sus propias líneas: ningún cobro v1 usa su identificador.',
    sql: `SELECT s.id, s.order_id FROM pos_sales s JOIN pos_orders_v2 o ON o.id = s.order_id WHERE NOT (s.data ? 'products')` },
  { id: 'INV-22', rule: 'Ningún saldo de puntos es negativo.',
    sql: `SELECT customer_id, balance::text FROM loyalty_members WHERE balance < 0` },
  { id: 'INV-23', rule: 'Un turno cerrado no cierra antes de ninguna de sus ventas, devoluciones o movimientos de caja.',
    sql: `SELECT s.id, s.closed_at, ops.t AS last_operation FROM pos_shifts s
      JOIN LATERAL (SELECT max(t) AS t FROM (SELECT occurred_at AS t FROM pos_sales WHERE shift_id = s.id
        UNION ALL SELECT to_timestamp(pos_refund_occurred_ms(data) / 1000.0) FROM pos_refunds WHERE shift_id = s.id
        UNION ALL SELECT occurred_at FROM pos_cash_movements WHERE shift_id = s.id
        UNION ALL SELECT occurred_at FROM pos_payment_corrections WHERE shift_id = s.id) x) ops ON true
      WHERE s.closed_at IS NOT NULL AND ops.t > s.closed_at` },
  { id: 'INV-24', rule: 'Una compra anulada tiene todas sus entradas contrarrestadas una sola vez (mismo artículo, bodega y cantidad opuesta); una compra vigente no tiene ninguna.',
    sql: `SELECT e.id FROM inventory_movements e WHERE e.kind = 'purchase'
        AND EXISTS (SELECT 1 FROM purchase_voids v WHERE v.purchase_id = e.purchase_id)
        AND (SELECT count(*) FROM inventory_movements r WHERE r.reverses_id = e.id AND r.kind = 'purchase_void') <> 1
      UNION ALL SELECT r.id FROM inventory_movements r LEFT JOIN inventory_movements e ON e.id = r.reverses_id
        WHERE r.kind = 'purchase_void' AND (e.id IS NULL OR e.kind <> 'purchase' OR e.purchase_id <> r.purchase_id OR e.item_id <> r.item_id
          OR e.warehouse_id <> r.warehouse_id OR r.quantity <> -e.quantity
          OR NOT EXISTS (SELECT 1 FROM purchase_voids v WHERE v.purchase_id = r.purchase_id))` },
  { id: 'INV-25', rule: 'Una compra pagada con efectivo de la caja tiene exactamente su salida de efectivo en ese turno, por lo pagado, y solo las compras anuladas devuelven ese dinero.',
    sql: `SELECT p.id FROM purchases p WHERE p.payment_method = 'caja' AND NOT EXISTS (SELECT 1 FROM pos_cash_movements m
        WHERE m.id = p.data->>'cashMovementId' AND m.shift_id = p.data->>'cashShiftId' AND m.class = 'expense' AND m.payment_method = 'cash'
          AND m.amount = p.paid_amount AND m.data->>'purchaseId' = p.id)
      UNION ALL SELECT m.id FROM pos_cash_movements m WHERE m.data->>'source' = 'purchase' AND (
        (m.class = 'expense' AND NOT EXISTS (SELECT 1 FROM purchases p WHERE p.id = m.data->>'purchaseId' AND p.data->>'cashMovementId' = m.id))
        OR (m.class = 'correction' AND NOT EXISTS (SELECT 1 FROM purchase_voids v WHERE v.purchase_id = m.data->>'purchaseId'))
        OR m.class NOT IN ('expense', 'correction'))` },
  { id: 'INV-26', rule: 'Cada corrección de medio de pago es de una venta del mismo turno, conserva su total y mueve el efectivo esperado exactamente por la diferencia de efectivo.',
    sql: `SELECT x.id FROM pos_payment_corrections x JOIN pos_sales s ON s.id = x.sale_id WHERE
        x.shift_id <> s.shift_id
        OR (SELECT coalesce(sum((p->>'applied')::numeric), 0) FROM jsonb_array_elements(x.data->'payments') p) <> (s.data->>'total')::numeric
        OR (x.data->>'total')::numeric <> (s.data->>'total')::numeric
        OR x.cash_applied <> (x.data->>'cashDelta')::numeric
        OR (x.data->>'cashApplied')::numeric <> (SELECT coalesce(sum((p->>'applied')::numeric), 0) FROM jsonb_array_elements(x.data->'payments') p WHERE p->>'method' = 'cash')` },
  { id: 'INV-27', rule: 'Una compra pagada con efectivo que ya salió de la caja está ligada a una sola salida de gasto de su sucursal, por lo pagado, y cada salida está en a lo sumo una compra vigente.',
    sql: `SELECT p.id FROM purchases p WHERE p.payment_method = 'caja-registrada' AND NOT EXISTS (SELECT 1 FROM cash_movement_purchases l
        JOIN pos_cash_movements m ON m.id = l.movement_id
        WHERE l.purchase_id = p.id AND m.id = p.data->>'recordedCashMovementId' AND m.class = 'expense' AND m.branch_id = p.branch_id AND m.amount = p.paid_amount)
      UNION ALL SELECT l.purchase_id FROM cash_movement_purchases l JOIN purchases p ON p.id = l.purchase_id WHERE p.payment_method <> 'caja-registrada'
      UNION ALL SELECT l.movement_id FROM cash_movement_purchases l WHERE NOT EXISTS (SELECT 1 FROM purchase_voids v WHERE v.purchase_id = l.purchase_id)
        GROUP BY l.movement_id HAVING count(*) > 1
      UNION ALL SELECT l.movement_id FROM cash_movement_purchases l WHERE NOT EXISTS (SELECT 1 FROM purchase_voids v WHERE v.purchase_id = l.purchase_id)
        AND EXISTS (SELECT 1 FROM pos_cash_movements r WHERE r.reverses_id = l.movement_id)` },
];

export async function findViolations(db: Pool | PoolClient, limit = 20) {
  const found: { id: string; rule: string; rows: Record<string, unknown>[] }[] = [];
  for (const check of invariantChecks) {
    const rows = (await db.query(`SELECT * FROM (${check.sql}) violation LIMIT ${limit}`)).rows;
    if (rows.length) found.push({ id: check.id, rule: check.rule, rows });
  }
  return found;
}

// Una sola instantánea de solo lectura, con límite de tiempo, para revisar una base en uso.
export async function invariantReport(pool: Pool, limit = 5) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query("SET LOCAL statement_timeout = '60s'");
    const violations = await findViolations(client, limit);
    return { checked: invariantChecks.length, violations: violations.map(({ id, rows }) => ({ id, rows })) };
  } finally { await client.query('ROLLBACK').catch(() => undefined); client.release(); }
}
