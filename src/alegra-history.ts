// Historial de ventas de Alegra (REQ-011-02/03): solo consulta. Convierte una factura de la
// API de Alegra en un registro compacto, validable y con huella estable para importaciones
// idempotentes. Nunca inventa valores: lo ausente queda null.
import { createHash } from 'node:crypto';

export interface HistoryLine { itemId: string | null; name: string; quantity: string; price: string; discountPercent: string; total: string }
export interface HistoryPayment { id: string | null; date: string | null; method: string | null; amount: string; status: string | null }
export interface HistoryInvoice {
  sourceId: string; number: string; date: string; datetime: string | null; status: 'open' | 'closed' | 'void' | 'draft';
  stationName: string | null; warehouseId: string | null; warehouseName: string | null;
  sellerId: string | null; sellerName: string | null;
  clientId: string | null; clientName: string | null; clientIdentification: string | null;
  subtotal: string; discount: string; tax: string; total: string; totalPaid: string; balance: string;
  paymentForm: string | null; paymentMethod: string | null;
  lines: HistoryLine[]; payments: HistoryPayment[];
}

export const MAX_BATCH_INVOICES = 250;
export const MAX_INVOICE_LINES = 200;
const amountPattern = '^-?(0|[1-9][0-9]{0,13})(\\.[0-9]{1,6})?$';
const datePattern = '^\\d{4}-\\d{2}-\\d{2}$';
const idPattern = '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$';
const text = (max: number) => ({ anyOf: [{ type: 'string', minLength: 1, maxLength: max }, { type: 'null' }] });
const amount = { type: 'string', pattern: amountPattern };
const nullableId = { anyOf: [{ type: 'string', pattern: idPattern }, { type: 'null' }] };

/** JSON Schema of one normalized invoice; the server rejects anything else. */
export const historyInvoiceSchema = {
  type: 'object', additionalProperties: false,
  required: ['sourceId', 'number', 'date', 'datetime', 'status', 'stationName', 'warehouseId', 'warehouseName', 'sellerId', 'sellerName',
    'clientId', 'clientName', 'clientIdentification', 'subtotal', 'discount', 'tax', 'total', 'totalPaid', 'balance', 'paymentForm', 'paymentMethod', 'lines', 'payments'],
  properties: {
    sourceId: { type: 'string', pattern: '^[1-9][0-9]{0,17}$' }, number: { type: 'string', minLength: 1, maxLength: 64 },
    date: { type: 'string', pattern: datePattern },
    datetime: { anyOf: [{ type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}:\\d{2}$' }, { type: 'null' }] },
    status: { enum: ['open', 'closed', 'void', 'draft'] },
    stationName: text(100), warehouseId: nullableId, warehouseName: text(100), sellerId: nullableId, sellerName: text(200),
    clientId: nullableId, clientName: text(300), clientIdentification: text(64),
    subtotal: amount, discount: amount, tax: amount, total: amount, totalPaid: amount, balance: amount,
    paymentForm: text(64), paymentMethod: text(64),
    lines: { type: 'array', maxItems: MAX_INVOICE_LINES, items: { type: 'object', additionalProperties: false,
      required: ['itemId', 'name', 'quantity', 'price', 'discountPercent', 'total'], properties: {
        itemId: nullableId, name: { type: 'string', minLength: 1, maxLength: 300 }, quantity: amount, price: amount, discountPercent: amount, total: amount,
      } } },
    payments: { type: 'array', maxItems: 50, items: { type: 'object', additionalProperties: false,
      required: ['id', 'date', 'method', 'amount', 'status'], properties: {
        id: nullableId, date: { anyOf: [{ type: 'string', pattern: datePattern }, { type: 'null' }] }, method: text(64), amount, status: text(32),
      } } },
  },
} as const;

type Raw = Record<string, unknown>;
const record = (value: unknown): Raw | null => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Raw : null;
function str(value: unknown, max = 300): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}
function id(value: unknown): string | null {
  const v = str(value, 64);
  return v && new RegExp(idPattern).test(v) ? v : null;
}
/** Exact decimal text of an Alegra amount (number or numeric string); missing → "0". */
export function decimalText(value: unknown): string {
  if (value === null || value === undefined || value === '') return '0';
  let source: string;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('invalid_amount');
    source = Math.abs(value) < 1e15 ? value.toFixed(6) : String(value);
  } else if (typeof value === 'string') source = value.trim();
  else throw new Error('invalid_amount');
  const match = /^(-)?(\d+)(?:\.(\d+))?$/.exec(source);
  if (!match) throw new Error('invalid_amount');
  const integer = match[2]!.replace(/^0+(?=\d)/, '');
  const fraction = (match[3] ?? '').slice(0, 6).replace(/0+$/, '');
  const body = fraction ? `${integer}.${fraction}` : integer;
  return match[1] && body !== '0' ? `-${body}` : body;
}
const statuses = new Set(['open', 'closed', 'void', 'draft']);

/** Convert one invoice returned by GET /invoices (Alegra API v1) into a history record. */
export function normalizeAlegraInvoice(raw: unknown): HistoryInvoice {
  const invoice = record(raw);
  if (!invoice) throw new Error('invalid_invoice');
  const sourceId = str(invoice.id, 18);
  if (!sourceId || !/^[1-9][0-9]{0,17}$/.test(sourceId)) throw new Error('invalid_invoice_id');
  const template = record(invoice.numberTemplate);
  const number = str(template?.fullNumber, 64) ?? str(template?.number, 64) ?? sourceId;
  const date = str(invoice.date, 10);
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('invalid_invoice_date');
  const rawDatetime = str(invoice.datetime, 19);
  const datetime = rawDatetime && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(rawDatetime) ? rawDatetime : null;
  const status = str(invoice.status, 16);
  if (!status || !statuses.has(status)) throw new Error('invalid_invoice_status');
  const station = record(invoice.station); const warehouse = record(invoice.warehouse);
  const seller = record(invoice.seller); const client = record(invoice.client);
  const items = Array.isArray(invoice.items) ? invoice.items : [];
  if (items.length > MAX_INVOICE_LINES) throw new Error('too_many_lines');
  const lines = items.map(entry => {
    const line = record(entry);
    if (!line) throw new Error('invalid_line');
    return {
      itemId: id(line.id), name: str(line.name) ?? str(line.description) ?? 'Sin nombre',
      quantity: decimalText(line.quantity), price: decimalText(line.price),
      discountPercent: decimalText(line.discount), total: decimalText(line.total),
    };
  });
  const payments = (Array.isArray(invoice.payments) ? invoice.payments : []).slice(0, 50).map(entry => {
    const payment = record(entry);
    if (!payment) throw new Error('invalid_payment');
    const paid = str(payment.date, 10);
    return { id: id(payment.id), date: paid && /^\d{4}-\d{2}-\d{2}$/.test(paid) ? paid : null,
      method: str(payment.paymentMethod, 64), amount: decimalText(payment.amount), status: str(payment.status, 32) };
  });
  return {
    sourceId, number, date, datetime, status: status as HistoryInvoice['status'],
    stationName: str(station?.name, 100), warehouseId: id(warehouse?.id), warehouseName: str(warehouse?.name, 100),
    sellerId: id(seller?.id), sellerName: str(seller?.name, 200),
    clientId: id(client?.id), clientName: str(client?.name), clientIdentification: str(client?.identification, 64),
    subtotal: decimalText(invoice.subtotal), discount: decimalText(invoice.discount), tax: decimalText(invoice.tax),
    total: decimalText(invoice.total), totalPaid: decimalText(invoice.totalPaid), balance: decimalText(invoice.balance),
    paymentForm: str(invoice.paymentForm, 64), paymentMethod: str(invoice.paymentMethod, 64),
    lines, payments,
  };
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Raw)[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
/** Stable content hash: same invoice content → same fingerprint, whatever the key order. */
export function invoiceFingerprint(invoice: HistoryInvoice) {
  return createHash('sha256').update(canonical(invoice)).digest('hex');
}

// Terminales y bodegas de Alegra de Nativos (compañía 1409782). La factura trae la terminal
// desde que se usa POS; las anteriores solo traen la bodega ("Principal" = id 1 = Bodega Milán).
const stationBranches: Record<string, string> = { MILAN: 'milan', CENTRO: 'centro' };
const warehouseBranches: Record<string, string> = { '1': 'milan', '019d75b6-1888-7607-b96f-a76de2f867d0': 'centro' };
/** Nativos branch of a history invoice, or null when Alegra does not identify it. */
export function historyBranch(invoice: Pick<HistoryInvoice, 'stationName' | 'warehouseId'>): string | null {
  const station = invoice.stationName?.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
  if (station && stationBranches[station]) return stationBranches[station]!;
  return invoice.warehouseId ? warehouseBranches[invoice.warehouseId] ?? null : null;
}
