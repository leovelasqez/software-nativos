-- Historial de ventas de Alegra (REQ-011-02/03). Solo consulta: no descuenta inventario,
-- no abre turnos, no genera puntos ni comisiones. La clave es el ID interno de la factura
-- en Alegra; la huella permite repetir una carga sin duplicar ni sobrescribir.
CREATE TABLE alegra_history_batches (
  id text PRIMARY KEY,
  actor_id text NOT NULL REFERENCES app_users(id),
  operation_id text NOT NULL UNIQUE,
  file_name text NOT NULL,
  cutoff date NOT NULL,
  received integer NOT NULL CHECK (received >= 0),
  inserted integer NOT NULL CHECK (inserted >= 0),
  duplicates integer NOT NULL CHECK (duplicates >= 0),
  conflicts integer NOT NULL CHECK (conflicts >= 0),
  conflict_ids text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE alegra_sales (
  source_id bigint PRIMARY KEY,
  number text NOT NULL,
  issued_on date NOT NULL,
  issued_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('open','closed','void','draft')),
  branch_id text REFERENCES branches(id),
  station_name text, warehouse_id text, warehouse_name text,
  seller_id text, seller_name text,
  client_id text, client_name text, client_identification text,
  subtotal numeric NOT NULL, discount numeric NOT NULL, tax numeric NOT NULL, total numeric NOT NULL,
  total_paid numeric NOT NULL, balance numeric NOT NULL,
  payment_form text, payment_method text,
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
  batch_id text NOT NULL REFERENCES alegra_history_batches(id)
);
CREATE INDEX alegra_sales_recent ON alegra_sales(issued_at DESC, source_id DESC);
CREATE INDEX alegra_sales_branch_recent ON alegra_sales(branch_id, issued_at DESC, source_id DESC);
CREATE TABLE alegra_sale_lines (
  source_id bigint NOT NULL REFERENCES alegra_sales(source_id),
  position integer NOT NULL CHECK (position >= 1),
  item_id text, item_name text NOT NULL,
  quantity numeric NOT NULL, price numeric NOT NULL, discount_percent numeric NOT NULL, total numeric NOT NULL,
  PRIMARY KEY (source_id, position)
);
CREATE TABLE alegra_sale_payments (
  source_id bigint NOT NULL REFERENCES alegra_sales(source_id),
  position integer NOT NULL CHECK (position >= 1),
  payment_id text, paid_on date, method text, amount numeric NOT NULL, status text,
  PRIMARY KEY (source_id, position)
);
CREATE FUNCTION alegra_history_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'alegra_history_is_append_only'; END $$;
CREATE TRIGGER alegra_sales_append_only BEFORE UPDATE OR DELETE ON alegra_sales FOR EACH ROW EXECUTE FUNCTION alegra_history_append_only();
CREATE TRIGGER alegra_sale_lines_append_only BEFORE UPDATE OR DELETE ON alegra_sale_lines FOR EACH ROW EXECUTE FUNCTION alegra_history_append_only();
CREATE TRIGGER alegra_sale_payments_append_only BEFORE UPDATE OR DELETE ON alegra_sale_payments FOR EACH ROW EXECUTE FUNCTION alegra_history_append_only();
