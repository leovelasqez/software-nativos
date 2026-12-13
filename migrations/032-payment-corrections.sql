-- Corrección del medio de pago de una venta (p. ej. quedó como transferencia y se pagó en efectivo).
-- La venta sigue inmutable: cada corrección es un registro aparte con el medio anterior, el nuevo,
-- el motivo, quién la hizo y cuándo. cash_applied es el cambio del efectivo esperado del turno.
CREATE TABLE pos_payment_corrections (
 id text PRIMARY KEY, sale_id text NOT NULL REFERENCES pos_sales(id), shift_id text NOT NULL REFERENCES pos_shifts(id),
 device_id text NOT NULL REFERENCES devices(id), branch_id text NOT NULL REFERENCES branches(id), actor_id text NOT NULL REFERENCES app_users(id),
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 3 AND 500), data jsonb NOT NULL,
 cash_applied numeric(30,6) NOT NULL, occurred_at timestamptz NOT NULL
);
CREATE INDEX pos_payment_corrections_sale ON pos_payment_corrections(sale_id,occurred_at,id);
CREATE INDEX pos_payment_corrections_shift ON pos_payment_corrections(shift_id);
CREATE TRIGGER pos_payment_correction_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON pos_payment_corrections FOR EACH STATEMENT EXECUTE FUNCTION protect_catalog_history();
