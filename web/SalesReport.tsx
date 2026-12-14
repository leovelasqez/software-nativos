import { reportLabel, reportValue } from './report-format.ts';
import { productLabel } from '../src/sales-summary.ts';
import type { SalesSummary } from '../src/sales-summary.ts';

export type { SalesSummary };

type ProductLine = {
  id?: string;
  lineId?: string;
  name?: string;
  presentation?: string;
  options?: string[];
  quantity?: string;
  amount?: string;
};

type Payment = { method: string; applied?: string; received?: string };

export type SalesReportItem = {
  id: string;
  kind: 'sale' | 'refund';
  occurredAt: string | null;
  receiptNumber?: string;
  sellerName: string;
  customer?: string | { name?: string } | null;
  lines?: ProductLine[];
  payments?: Payment[];
  total: string;
  discount?: string;
  loyalty?: { redeemedAmount?: string };
  tip?: string;
  tipPaid?: string;
  shipping?: string;
  shippingPaid?: string;
  commissionAmount?: string | null;
  reason?: string;
  paymentCorrections?: { previousPayments: Payment[]; payments: Payment[]; reason: string; occurredAtMs: number; actorName: string }[];
};

const zone = 'America/Bogota';
const dayKey = (value: string) => new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date(value));
const dayTitle = (key: string) => {
  const text = new Intl.DateTimeFormat('es-CO', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(key + 'T12:00:00Z'));
  return text.charAt(0).toUpperCase() + text.slice(1);
};
const shortDay = (key: string) => new Intl.DateTimeFormat('es-CO', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(key + 'T12:00:00Z'));
const time = (value: string) => new Intl.DateTimeFormat('es-CO', { timeZone: zone, hour: 'numeric', minute: '2-digit' }).format(new Date(value));
const money = (value: string | number | undefined | null) => reportValue('amount', value === undefined || value === null ? value : String(value));
const method = (value: string) => reportValue('method', value);
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

const lineName = (line: ProductLine) => productLabel(line);
const quantity = (line: ProductLine) => line.quantity && Number(line.quantity) !== 1 ? ` ×${reportValue('quantity', line.quantity)}` : '';

// Medios con que realmente se pagó (o se devolvió) el comprobante; un medio con $0 no cuenta.
function paidWith(item: SalesReportItem) {
  const refund = item.kind === 'refund';
  const all = item.payments ?? [];
  const paid = all.filter(payment => Number((refund ? payment.received : payment.applied) ?? '1') !== 0);
  return paid.length ? paid : all.slice(0, 1);
}

// ——— Resumen del período ———

export function SalesOverview({ summary, totals }: { summary: SalesSummary; totals: Record<string, string> }) {
  const collected = Number(summary.collected) || 0;
  const best = Math.max(1, ...summary.topProducts.map(product => Number(product.amount) || 0));
  const extras = (['discounts', 'redemption', 'tips', 'shipping'] as const).filter(key => totals[key] && Number(totals[key]) !== 0);
  const cards: [string, string, string?][] = [
    ['Total vendido', money(summary.net), summary.refunds ? `Cobrado ${money(summary.collected)} menos devoluciones` : 'Lo que se cobró en el período'],
    ['Ventas', String(summary.sales), summary.byDay.length > 1 ? `En ${plural(summary.byDay.length, 'día', 'días')}` : undefined],
    ['Ticket promedio', money(summary.averageTicket)],
    ...(summary.refunds ? [['Devoluciones', money(summary.refunded), plural(summary.refunds, 'devolución', 'devoluciones')]] as [string, string, string][] : []),
  ];
  return <>
    <dl className="cash-summary sales-summary">{cards.map(([label, value, note]) => <div key={label}><dt>{label}</dt><dd>{value}</dd>{note && <small>{note}</small>}</div>)}</dl>
    {extras.length > 0 && <p className="sales-summary-extras">{extras.map(key => <span key={key}>{reportLabel(key)} <strong>{money(totals[key])}</strong></span>)}</p>}
    <div className="sales-breakdown">
      <section aria-labelledby="sales-by-method">
        <h3 id="sales-by-method">Por medio de pago</h3>
        {summary.corrected > 0 && <p className="small">{plural(summary.corrected, 'venta tiene', 'ventas tienen')} el medio corregido; se cuenta con el medio final.</p>}
        <ul className="sales-bars">{summary.byMethod.map(entry => {
          const share = collected ? Math.max(0, Math.round((Number(entry.amount) / collected) * 100)) : 0;
          return <li key={entry.method}>
            <span className="sales-bar-label"><strong>{method(entry.method)}</strong><small>{plural(entry.count, 'venta', 'ventas')} · {share}%</small></span>
            <span className="sales-bar-value">{money(entry.amount)}</span>
            <span className="sales-bar" aria-hidden="true"><span style={{ width: `${Math.min(100, share)}%` }} /></span>
          </li>;
        })}</ul>
      </section>
      {summary.topProducts.length > 0 && <section aria-labelledby="sales-top-products">
        <h3 id="sales-top-products">Lo más vendido</h3>
        <ol className="sales-bars sales-top">{summary.topProducts.map(product => <li key={product.name}>
          <span className="sales-bar-label"><strong>{product.name}</strong><small>{reportValue('quantity', product.quantity)} {Number(product.quantity) === 1 ? 'unidad' : 'unidades'}</small></span>
          <span className="sales-bar-value">{money(product.amount)}</span>
          <span className="sales-bar" aria-hidden="true"><span style={{ width: `${Math.max(2, Math.round((Number(product.amount) / best) * 100))}%` }} /></span>
        </li>)}</ol>
      </section>}
      {summary.byDay.length > 1 && <section aria-labelledby="sales-by-day">
        <h3 id="sales-by-day">Por día</h3>
        <ul className="sales-days">{summary.byDay.map(entry => <li key={entry.day}>
          <span>{shortDay(entry.day)}</span><small>{plural(entry.sales, 'venta', 'ventas')}</small><strong>{money(entry.net)}</strong>
        </li>)}</ul>
      </section>}
    </div>
  </>;
}

// ——— Comprobantes ———

function SaleDetails({ item }: { item: SalesReportItem }) {
  const refund = item.kind === 'refund';
  const adjustments = Object.entries({
    discount: item.discount,
    redeemedAmount: item.loyalty?.redeemedAmount,
    tip: refund ? item.tip : item.tipPaid ?? item.tip,
    shipping: refund ? item.shipping : item.shippingPaid ?? item.shipping,
    commissionAmount: item.commissionAmount,
  }).filter(([, value]) => value && Number(value) !== 0);
  const customer = typeof item.customer === 'string' ? item.customer : item.customer?.name;
  const payments = paidWith(item);
  return <div className="sale-row-details">
    {item.lines?.length ? <table className="sale-row-lines">
      <thead><tr><th>{refund ? 'Producto devuelto' : 'Producto'}</th><th className="numeric">Cant.</th><th className="numeric">Importe</th></tr></thead>
      <tbody>{item.lines.map((line, index) => <tr key={line.id ?? line.lineId ?? index}>
        <td>{lineName(line)}{line.options?.length ? <small>{line.options.join(' · ')}</small> : null}</td>
        <td className="numeric">{line.quantity != null ? reportValue('quantity', line.quantity) : ''}</td>
        <td className="numeric">{line.amount != null ? money(line.amount) : ''}</td>
      </tr>)}</tbody>
    </table> : <p className="small">{refund ? 'Sin productos devueltos' : 'Sin productos registrados'}</p>}
    <dl>
      {item.receiptNumber && <div><dt>{refund ? 'Comprobante original' : 'Comprobante'}</dt><dd>{item.receiptNumber}</dd></div>}
      <div><dt>Vendedor</dt><dd>{item.sellerName}</dd></div>
      {customer && customer !== 'Consumidor final' && <div><dt>Cliente</dt><dd>{customer}</dd></div>}
      {payments.length > 1 && payments.map(payment => <div key={payment.method}><dt>{method(payment.method)}</dt><dd>{money(refund ? payment.received : payment.applied)}</dd></div>)}
      {adjustments.map(([key, value]) => <div key={key}><dt>{reportLabel(key)}</dt><dd>{money(value)}</dd></div>)}
      {item.reason && <div><dt>Motivo</dt><dd>{item.reason}</dd></div>}
    </dl>
    {item.paymentCorrections?.map((correction, index) => <p key={index} className="sale-row-correction">
      Medio corregido: {correction.previousPayments.map(p => method(p.method)).join(' + ')} → {correction.payments.map(p => method(p.method)).join(' + ')}
      {' · '}{correction.actorName}{correction.reason ? ` · «${correction.reason}»` : ''}
    </p>)}
  </div>;
}

function SaleRow({ item }: { item: SalesReportItem }) {
  const refund = item.kind === 'refund';
  const lines = item.lines ?? [];
  const products = lines.length ? lines.map(line => lineName(line) + quantity(line)).join(', ') : refund ? 'Devolución sin productos' : 'Sin productos registrados';
  const payments = paidWith(item);
  return <li className={`sale-row${refund ? ' is-refund' : ''}`}>
    <details>
      <summary aria-label={`${refund ? 'Devolución' : 'Venta'} ${item.occurredAt ? time(item.occurredAt) : ''} · ${products} · ${money(item.total)}`}>
        {item.occurredAt ? <time dateTime={item.occurredAt}>{time(item.occurredAt)}</time> : <span />}
        <span className="sale-row-products">
          {refund && <span className="sale-row-tag">Devolución</span>}
          <span>{products}</span>
        </span>
        <span className="sale-row-methods">{payments.map(payment => <span key={payment.method} className={`sale-method is-${payment.method}`}>{method(payment.method)}</span>)}{item.paymentCorrections?.length ? <span className="sale-row-corrected" title="Medio de pago corregido">Corregido</span> : null}</span>
        <strong className="sale-row-total">{refund ? '−' : ''}{money(item.total)}</strong>
      </summary>
      <SaleDetails item={item} />
    </details>
  </li>;
}

// Comprobantes agrupados por día; el encabezado del día usa el resumen del período cuando existe.
export function SalesReport({ items, summary }: { items: SalesReportItem[]; summary?: SalesSummary }) {
  const days = new Map<string, SalesReportItem[]>();
  for (const item of items) {
    const key = item.occurredAt ? dayKey(item.occurredAt) : 'sin-fecha';
    days.set(key, [...(days.get(key) ?? []), item]);
  }
  const totals = new Map(summary?.byDay.map(entry => [entry.day, entry]) ?? []);
  return <div className="sales-list" aria-label="Resultados del informe" role="region">
    {[...days].map(([key, entries]) => {
      const total = totals.get(key);
      return <section key={key} className="sales-day" aria-label={key === 'sin-fecha' ? 'Sin fecha' : dayTitle(key)}>
        <header className="sales-day-heading">
          <h3>{key === 'sin-fecha' ? 'Sin fecha registrada' : dayTitle(key)}</h3>
          {total && <p>{plural(total.sales, 'venta', 'ventas')} · <strong>{money(total.net)}</strong></p>}
        </header>
        <ul>{entries.map(item => <SaleRow key={item.id} item={item} />)}</ul>
      </section>;
    })}
  </div>;
}
