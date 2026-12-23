-- El costo vigente de cada artículo busca sus compras y descarta las anuladas. Sin estos índices, costos de bodega
-- y proyecciones recorrían todas las compras y todos los movimientos por cada artículo.
CREATE INDEX purchase_lines_item ON purchase_lines(item_id);
CREATE INDEX inventory_movements_purchase ON inventory_movements(purchase_id) WHERE purchase_id IS NOT NULL;
