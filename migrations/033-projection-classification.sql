-- Fase 1 de la calculadora de proyecciones (Leo, 14-12-2026): clasificar gastos y costos con las
-- categorías fijas de src/classification.ts. Son asignaciones vigentes (se pueden cambiar);
-- cada cambio queda en audit_events.

-- Texto libre de categorías ya usado en gastos de compras -> categoría fija.
CREATE TABLE expense_category_aliases (
  alias text PRIMARY KEY CHECK (length(alias) BETWEEN 1 AND 120),
  category text NOT NULL CHECK (category IN ('arriendo','nomina','servicios','contador','calidad','papeleria','transporte','impuestos','mantenimiento','mercadeo','plataformas','aseo','otrosGastos','credito','gastosLegales','gastosFinancieros')),
  actor_id text NOT NULL REFERENCES app_users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Categoría asignada después a un gasto de la Caja registrado sin categoría.
CREATE TABLE cash_movement_categories (
  movement_id text PRIMARY KEY REFERENCES pos_cash_movements(id),
  category text NOT NULL CHECK (category IN ('arriendo','nomina','servicios','contador','calidad','papeleria','transporte','impuestos','mantenimiento','mercadeo','plataformas','aseo','otrosGastos','credito','gastosLegales','gastosFinancieros')),
  actor_id text NOT NULL REFERENCES app_users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Tipo de costo de cada artículo de inventario.
CREATE TABLE inventory_item_cost_categories (
  item_id text PRIMARY KEY REFERENCES inventory_items(id),
  category text NOT NULL CHECK (category IN ('proveeduria','naranja','frutasVerduras','leche','panaderia','alimentos','yogurt','materialEmpaque','otrosCostos')),
  actor_id text NOT NULL REFERENCES app_users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
