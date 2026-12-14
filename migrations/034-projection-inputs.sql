-- Fase 2 de la calculadora de proyecciones (Leo, 14-12-2026): datos del mes que el sistema no conoce.
-- Hoy solo el número de empleados; los gastos fijos (nómina, arriendo…) se registran como Gasto en Compras.
CREATE TABLE projection_month_inputs (
  branch_id text NOT NULL REFERENCES branches(id),
  month date NOT NULL CHECK (extract(day FROM month) = 1),
  employees integer CHECK (employees BETWEEN 0 AND 1000),
  actor_id text NOT NULL REFERENCES app_users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (branch_id, month)
);
