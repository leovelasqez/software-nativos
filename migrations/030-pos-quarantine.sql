-- Operaciones de Caja auténticas que el servidor rechazó por reglas de negocio (turno inexistente,
-- cliente desconocido, etc.). Se guardan íntegras para revisión del dueño en lugar de bloquear la caja;
-- su recibo en pos_receipts conserva la cadena de secuencia sin aplicar ventas, inventario ni puntos.
CREATE TABLE pos_quarantine (
  operation_id text PRIMARY KEY,
  device_id text NOT NULL REFERENCES devices(id),
  installation_id text NOT NULL,
  branch_id text NOT NULL REFERENCES branches(id),
  actor_id text NOT NULL REFERENCES app_users(id),
  sequence bigint NOT NULL,
  kind text NOT NULL,
  code text NOT NULL,
  message text NOT NULL,
  operation jsonb NOT NULL,
  payload text NOT NULL,
  signed jsonb NOT NULL,
  occurred_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  reviewed_by text REFERENCES app_users(id),
  review_note text,
  CHECK ((reviewed_at IS NULL) = (reviewed_by IS NULL))
);
CREATE INDEX pos_quarantine_pending ON pos_quarantine(branch_id, created_at) WHERE reviewed_at IS NULL;
