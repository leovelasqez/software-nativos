CREATE UNIQUE INDEX purchases_supplier_invoice_unique
  ON purchases (supplier_id, lower(data->>'invoiceNumber'))
  WHERE data->>'invoiceNumber' IS NOT NULL;
