-- Derived stock balance per warehouse and item, kept in sync by trigger.
-- inventory_movements stays the source of truth; this table only avoids
-- summing the full movement history on every Caja refresh, report and alert.
CREATE TABLE inventory_balances (
  warehouse_id text NOT NULL REFERENCES warehouses(id),
  item_id text NOT NULL REFERENCES inventory_items(id),
  quantity numeric NOT NULL,
  PRIMARY KEY (warehouse_id, item_id)
);
CREATE FUNCTION inventory_balance_apply() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    UPDATE inventory_balances SET quantity = quantity - OLD.quantity
      WHERE warehouse_id = OLD.warehouse_id AND item_id = OLD.item_id;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    INSERT INTO inventory_balances(warehouse_id, item_id, quantity) VALUES (NEW.warehouse_id, NEW.item_id, NEW.quantity)
      ON CONFLICT (warehouse_id, item_id) DO UPDATE SET quantity = inventory_balances.quantity + EXCLUDED.quantity;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER inventory_balance_sync AFTER INSERT OR DELETE OR UPDATE OF warehouse_id, item_id, quantity ON inventory_movements
  FOR EACH ROW EXECUTE FUNCTION inventory_balance_apply();
CREATE FUNCTION inventory_balance_no_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN TRUNCATE inventory_balances; RETURN NULL; END $$;
CREATE TRIGGER inventory_balance_truncate AFTER TRUNCATE ON inventory_movements
  FOR EACH STATEMENT EXECUTE FUNCTION inventory_balance_no_truncate();
INSERT INTO inventory_balances(warehouse_id, item_id, quantity)
  SELECT warehouse_id, item_id, sum(quantity) FROM inventory_movements GROUP BY warehouse_id, item_id;

-- Newest-first movement history per warehouse (keyset pagination).
CREATE INDEX inventory_movements_recent ON inventory_movements(warehouse_id, created_at DESC, id DESC);
-- Active initial movement lookups (costs, "Registrar inicial").
CREATE INDEX inventory_movements_initial ON inventory_movements(warehouse_id, item_id, created_at DESC, id DESC) WHERE kind IN ('initial', 'import_initial');
-- Shift close and cash report aggregate by shift.
CREATE INDEX pos_sales_shift ON pos_sales(shift_id);
CREATE INDEX pos_refunds_shift ON pos_refunds(shift_id);
CREATE INDEX pos_shifts_branch_opened ON pos_shifts(branch_id, opened_at);
CREATE INDEX pos_cash_movements_branch_occurred ON pos_cash_movements(branch_id, occurred_at);
