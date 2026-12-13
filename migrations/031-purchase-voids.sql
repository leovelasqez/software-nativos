-- Anulación de compras mal registradas. Las compras y sus movimientos siguen
-- siendo inmutables: anular agrega un registro con motivo y, por cada entrada de
-- inventario de la compra, un movimiento 'purchase_void' que la contrarresta.
CREATE TABLE purchase_voids (
 id text PRIMARY KEY, purchase_id text NOT NULL UNIQUE REFERENCES purchases(id), actor_id text NOT NULL REFERENCES app_users(id),
 reason text NOT NULL CHECK(length(btrim(reason)) >= 3), data jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER purchase_void_history_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON purchase_voids FOR EACH STATEMENT EXECUTE FUNCTION protect_catalog_history();

-- Un movimiento 'purchase_void' apunta a la compra y a la entrada que contrarresta.
ALTER TABLE inventory_movements DROP CONSTRAINT movement_shape_v10;
ALTER TABLE inventory_movements ADD CONSTRAINT movement_shape_v11 CHECK(
 (kind='initial' AND quantity>=0 AND reverses_id IS NULL AND sale_id IS NULL AND event_id IS NULL AND purchase_id IS NULL AND transfer_event_id IS NULL AND count_id IS NULL AND internal_consumption_id IS NULL AND agent_import_id IS NULL) OR
 (kind='reversal' AND quantity<=0 AND reverses_id IS NOT NULL AND sale_id IS NULL AND event_id IS NULL AND purchase_id IS NULL AND transfer_event_id IS NULL AND count_id IS NULL AND internal_consumption_id IS NULL AND agent_import_id IS NULL) OR
 (kind='sale' AND quantity<=0 AND reverses_id IS NULL AND sale_id IS NOT NULL AND purchase_id IS NULL AND transfer_event_id IS NULL AND count_id IS NULL AND internal_consumption_id IS NULL AND agent_import_id IS NULL) OR
 (kind='waste' AND quantity<=0 AND reverses_id IS NULL AND event_id IS NOT NULL AND sale_id IS NULL AND purchase_id IS NULL AND transfer_event_id IS NULL AND count_id IS NULL AND internal_consumption_id IS NULL AND agent_import_id IS NULL) OR
 (kind='refund' AND quantity>=0 AND reverses_id IS NULL AND event_id IS NOT NULL AND sale_id IS NOT NULL AND purchase_id IS NULL AND transfer_event_id IS NULL AND count_id IS NULL AND internal_consumption_id IS NULL AND agent_import_id IS NULL) OR
 (kind='purchase' AND quantity>=0 AND reverses_id IS NULL AND sale_id IS NULL AND event_id IS NULL AND purchase_id IS NOT NULL AND transfer_event_id IS NULL AND count_id IS NULL AND internal_consumption_id IS NULL AND agent_import_id IS NULL) OR
 (kind='purchase_void' AND quantity<=0 AND reverses_id IS NOT NULL AND sale_id IS NULL AND event_id IS NULL AND purchase_id IS NOT NULL AND transfer_event_id IS NULL AND count_id IS NULL AND internal_consumption_id IS NULL AND agent_import_id IS NULL) OR
 (kind='transfer_dispatch' AND quantity<=0 AND reverses_id IS NULL AND sale_id IS NULL AND event_id IS NULL AND purchase_id IS NULL AND transfer_event_id IS NOT NULL AND count_id IS NULL AND internal_consumption_id IS NULL AND agent_import_id IS NULL) OR
 (kind='transfer_receipt' AND quantity>=0 AND reverses_id IS NULL AND sale_id IS NULL AND event_id IS NULL AND purchase_id IS NULL AND transfer_event_id IS NOT NULL AND count_id IS NULL AND internal_consumption_id IS NULL AND agent_import_id IS NULL) OR
 (kind='adjustment_in' AND quantity>=0 AND reverses_id IS NULL AND sale_id IS NULL AND event_id IS NULL AND purchase_id IS NULL AND transfer_event_id IS NULL AND count_id IS NOT NULL AND internal_consumption_id IS NULL AND agent_import_id IS NULL) OR
 (kind='adjustment_out' AND quantity<=0 AND reverses_id IS NULL AND sale_id IS NULL AND event_id IS NULL AND purchase_id IS NULL AND transfer_event_id IS NULL AND count_id IS NOT NULL AND internal_consumption_id IS NULL AND agent_import_id IS NULL) OR
 (kind='internal_consumption' AND quantity<=0 AND reverses_id IS NULL AND sale_id IS NULL AND event_id IS NULL AND purchase_id IS NULL AND transfer_event_id IS NULL AND count_id IS NULL AND internal_consumption_id IS NOT NULL AND agent_import_id IS NULL) OR
 (kind='import_initial' AND quantity>=0 AND reverses_id IS NULL AND sale_id IS NULL AND event_id IS NULL AND purchase_id IS NULL AND transfer_event_id IS NULL AND count_id IS NULL AND internal_consumption_id IS NULL AND agent_import_id IS NOT NULL) OR
 (kind='import_entry' AND quantity>=0 AND reverses_id IS NULL AND sale_id IS NULL AND event_id IS NULL AND purchase_id IS NULL AND transfer_event_id IS NULL AND count_id IS NULL AND internal_consumption_id IS NULL AND agent_import_id IS NOT NULL) OR
 (kind='import_adjustment_in' AND quantity>=0 AND reverses_id IS NULL AND sale_id IS NULL AND event_id IS NULL AND purchase_id IS NULL AND transfer_event_id IS NULL AND count_id IS NULL AND internal_consumption_id IS NULL AND agent_import_id IS NOT NULL) OR
 (kind='import_adjustment_out' AND quantity<=0 AND reverses_id IS NULL AND sale_id IS NULL AND event_id IS NULL AND purchase_id IS NULL AND transfer_event_id IS NULL AND count_id IS NULL AND internal_consumption_id IS NULL AND agent_import_id IS NOT NULL)
);
CREATE UNIQUE INDEX purchase_void_single_movement ON inventory_movements(reverses_id) WHERE kind='purchase_void';

-- Una factura anulada puede registrarse de nuevo corregida: la unicidad incluye
-- la revisión, que la aplicación sube en 1 por cada registro anulado previo.
DROP INDEX purchases_supplier_invoice_unique;
CREATE UNIQUE INDEX purchases_supplier_invoice_unique
  ON purchases (supplier_id, lower(data->>'invoiceNumber'), coalesce(data->>'invoiceRevision', '0'))
  WHERE data->>'invoiceNumber' IS NOT NULL;
