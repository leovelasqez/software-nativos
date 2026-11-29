CREATE INDEX pos_sales_branch_occurred ON pos_sales(branch_id, occurred_at);
CREATE INDEX pos_refunds_sale ON pos_refunds(sale_id);

-- The reconciliation payload is immutable. Keep the original document and index
-- its canonical millisecond value. Legacy noncanonical timestamps are handled by the reader.
CREATE FUNCTION pos_refund_occurred_ms(data jsonb) RETURNS bigint
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN (data->>'occurredAtMs') ~ '^-?[0-9]{1,16}$'
    THEN (data->>'occurredAtMs')::bigint END
$$;

CREATE INDEX pos_refunds_occurred ON pos_refunds(pos_refund_occurred_ms(data));
