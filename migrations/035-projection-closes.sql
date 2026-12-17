-- Fase 3 de la calculadora de proyecciones (Leo, 16-12-2026): cerrar un mes guarda una copia fija del reporte
-- de cada sucursal. Reabrir no borra la copia: la marca como reabierta, con motivo, y deja cerrar de nuevo.
CREATE TABLE projection_month_closes (
  id text PRIMARY KEY,
  branch_id text NOT NULL REFERENCES branches(id),
  month date NOT NULL CHECK (extract(day FROM month) = 1),
  data jsonb NOT NULL,
  actor_id text NOT NULL REFERENCES app_users(id),
  closed_at timestamptz NOT NULL DEFAULT now(),
  reopened_at timestamptz,
  reopened_by text REFERENCES app_users(id),
  reopen_reason text CHECK (reopen_reason IS NULL OR length(btrim(reopen_reason)) BETWEEN 3 AND 500),
  CHECK ((reopened_at IS NULL) = (reopened_by IS NULL) AND (reopened_at IS NULL) = (reopen_reason IS NULL))
);
CREATE UNIQUE INDEX projection_month_closes_open ON projection_month_closes(branch_id, month) WHERE reopened_at IS NULL;
