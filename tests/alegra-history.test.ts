import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { Ajv } from 'ajv';
import { propertyOptions } from './property-options.ts';
import { alegraInvoice } from './alegra-fixture.ts';
import { decimalText, historyBranch, historyInvoiceSchema, invoiceFingerprint, normalizeAlegraInvoice } from '../src/alegra-history.ts';

test('REQ-011-02: una factura de Alegra se normaliza sin inventar datos y cumple el esquema', () => {
  const invoice = normalizeAlegraInvoice(alegraInvoice(39465));
  assert.equal(invoice.sourceId, '39465'); assert.equal(invoice.number, '39444'); assert.equal(invoice.total, '17000');
  assert.equal(invoice.lines[0]!.name, 'copo semillas chía'); assert.equal(invoice.payments[0]!.method, 'cash');
  assert.equal(historyBranch(invoice), 'milan');
  const ajv = new Ajv({ allErrors: true }); assert.ok(ajv.validate(historyInvoiceSchema, invoice), JSON.stringify(ajv.errors));
  const bare = normalizeAlegraInvoice(alegraInvoice(10, { seller: null, station: undefined, warehouse: { id: '019d75b6-1888-7607-b96f-a76de2f867d0' }, payments: undefined, datetime: undefined }));
  assert.equal(bare.sellerName, null); assert.equal(bare.datetime, null); assert.deepEqual(bare.payments, []);
  assert.equal(historyBranch(bare), 'centro');
  assert.equal(historyBranch({ stationName: null, warehouseId: null }), null);
  assert.throws(() => normalizeAlegraInvoice(alegraInvoice(11, { status: 'paid' })), /invalid_invoice_status/);
  assert.throws(() => normalizeAlegraInvoice(alegraInvoice(12, { total: 'mucho' })), /invalid_amount/);
});

test('REQ-011-02 (propiedad): los importes conservan su valor exacto y la huella no depende del orden de las claves', () => {
  fc.assert(fc.property(fc.integer({ min: -1_000_000_000, max: 1_000_000_000 }), fc.integer({ min: 0, max: 99 }), (whole, hundredths) => {
    const value = whole + Math.sign(whole || 1) * hundredths / 100;
    assert.equal(Number(decimalText(value)), Number(value.toFixed(2)));
    assert.match(decimalText(value), /^-?(0|[1-9]\d*)(\.\d*[1-9])?$/);
  }), propertyOptions());
  fc.assert(fc.property(fc.integer({ min: 1, max: 1e9 }), fc.integer({ min: 0, max: 5_000_000 }), (id, total) => {
    const invoice = normalizeAlegraInvoice(alegraInvoice(id, { total, subtotal: total }));
    const shuffled = Object.fromEntries(Object.entries(invoice).reverse()) as typeof invoice;
    assert.equal(invoiceFingerprint(shuffled), invoiceFingerprint(invoice));
    assert.notEqual(invoiceFingerprint({ ...invoice, total: decimalText(total + 1) }), invoiceFingerprint(invoice));
  }), propertyOptions());
});
