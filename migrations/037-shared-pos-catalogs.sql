-- Cada venta o compra cambia las existencias y crea un catálogo nuevo de Caja. Guardar en cada uno todos
-- los productos y recetas (~170 KB comprimidos) llenaba el volumen a razón de ~22 MB al día.
-- La parte que solo cambia al editar el catálogo se guarda una vez, identificada por su contenido.
CREATE TABLE pos_snapshot_catalogs (id text PRIMARY KEY, data jsonb NOT NULL);
CREATE TRIGGER pos_snapshot_catalog_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON pos_snapshot_catalogs FOR EACH STATEMENT EXECUTE FUNCTION protect_catalog_history();

-- Los catálogos anteriores conservan todo en data y catalog_id nulo: no se reescribe historia.
ALTER TABLE pos_snapshots ADD COLUMN catalog_id text REFERENCES pos_snapshot_catalogs(id);

-- Única forma de leer un catálogo completo, sea anterior o posterior a esta migración.
CREATE VIEW pos_full_snapshots AS
  SELECT s.id, s.device_id, s.data || coalesce(c.data, '{}'::jsonb) AS data
  FROM pos_snapshots s LEFT JOIN pos_snapshot_catalogs c ON c.id = s.catalog_id;
