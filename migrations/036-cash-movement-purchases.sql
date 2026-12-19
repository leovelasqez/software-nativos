-- Corregir salidas de caja mal anotadas (Leo, 19-12-2026): un gasto de la Caja que en realidad fue una
-- compra se "pasa a compra" sin sacar el efectivo otra vez. La compra usa el medio 'caja-registrada'
-- y queda ligada aquí a la salida que ya existe. Si esa compra se anula, la salida queda libre otra vez.
CREATE TABLE cash_movement_purchases (
  purchase_id text PRIMARY KEY REFERENCES purchases(id),
  movement_id text NOT NULL REFERENCES pos_cash_movements(id),
  actor_id text NOT NULL REFERENCES app_users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX cash_movement_purchases_movement ON cash_movement_purchases(movement_id);
