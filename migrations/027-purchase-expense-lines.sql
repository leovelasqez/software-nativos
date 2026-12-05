ALTER TABLE purchases ALTER COLUMN warehouse_id DROP NOT NULL;
ALTER TABLE purchases ADD CONSTRAINT purchase_warehouse_or_expense CHECK (
  warehouse_id IS NOT NULL OR coalesce(
    data->'lines' = '[]'::jsonb AND jsonb_typeof(data->'expenseLines') = 'array' AND data->'expenseLines'->0 IS NOT NULL,
    false
  )
);
