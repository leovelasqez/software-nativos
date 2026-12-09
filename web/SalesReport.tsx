import { date } from './api.ts';
import { reportLabel, reportValue } from './report-format.ts';

type ProductLine = {
  id?: string;
  lineId?: string;
  name?: string;
  presentation?: string;
  options?: string[];
  quantity?: string;
  amount?: string;
};

export type SalesReportItem = {
  id: string;
  kind: 'sale' | 'refund';
  occurredAt: string | null;
  receiptNumber?: string;
  sellerName: string;
  customer?: string | { name?: string } | null;
  lines?: ProductLine[];
  payments?: { method: string; applied?: string; received?: string }[];
  total: string;
  discount?: string;
  loyalty?: { redeemedAmount?: string };
  tip?: string;
  tipPaid?: string;
  shipping?: string;
  shippingPaid?: string;
  commissionAmount?: string | null;
  reason?: string;
};

function SaleProducts({ lines, refund }: { lines?: ProductLine[]; refund: boolean }) {
  if (!lines?.length) return <p className="small">{refund ? 'Sin productos devueltos' : 'Sin productos registrados'}</p>;

  return <ul className="sale-report-products" aria-label={refund ? 'Productos devueltos' : 'Productos vendidos'}>
    {lines.map((line, index) => {
      const name = line.name?.trim() || 'Producto sin nombre registrado';
      const presentation = line.presentation?.trim();
      const description = [
        presentation && !name.toLowerCase().endsWith(presentation.toLowerCase()) ? presentation : null,
        ...(line.options ?? []),
      ].filter(Boolean).join(' · ');

      return <li key={line.id ?? line.lineId ?? index}>
        <span className="sale-report-product-name">
          <strong>{name}</strong>
          {description && <small>{description}</small>}
        </span>
        {line.quantity != null && <span className="sale-report-quantity">× {reportValue('quantity', line.quantity)}</span>}
        {line.amount != null && <span className="sale-report-amount">{reportValue('amount', line.amount)}</span>}
      </li>;
    })}
  </ul>;
}

function SaleDetails({ item }: { item: SalesReportItem }) {
  const refund = item.kind === 'refund';
  const adjustments = Object.entries({
    discount: item.discount,
    redeemedAmount: item.loyalty?.redeemedAmount,
    tip: refund ? item.tip : item.tipPaid ?? item.tip,
    shipping: refund ? item.shipping : item.shippingPaid ?? item.shipping,
    commissionAmount: item.commissionAmount,
  }).filter(([, value]) => value && Number(value) !== 0);

  if (!item.receiptNumber && !item.reason && !adjustments.length) return null;

  return <details className="sale-report-details">
    <summary>Detalle del comprobante</summary>
    <dl>
      {item.receiptNumber && <div><dt>{refund ? 'Comprobante original' : 'Número de comprobante'}</dt><dd>{item.receiptNumber}</dd></div>}
      {adjustments.map(([key, value]) => <div key={key}><dt>{reportLabel(key)}</dt><dd>{reportValue(key, value)}</dd></div>)}
      {item.reason && <div><dt>Motivo</dt><dd>{item.reason}</dd></div>}
    </dl>
  </details>;
}

export function SalesReport({ items }: { items: SalesReportItem[] }) {
  return <ul className="sale-report-list" aria-label="Resultados del informe">
    {items.map(item => {
      const refund = item.kind === 'refund';
      const customer = typeof item.customer === 'string' ? item.customer : item.customer?.name;
      // Un medio agregado con $0 no es un pago: no se muestra.
      const allPayments = item.payments ?? [];
      const paid = allPayments.filter(payment => Number((item.kind === 'refund' ? payment.received : payment.applied) ?? '1') !== 0);
      const payments = paid.length ? paid : allPayments.slice(0, 1);

      return <li key={item.id} className="sale-report-entry">
        <p className="sale-report-meta">
          <strong>{reportValue('kind', item.kind)}</strong>
          {item.occurredAt && <time dateTime={item.occurredAt}>{date(item.occurredAt)}</time>}
          <span>{item.sellerName}</span>
          {customer && customer !== 'Consumidor final' && <span>Cliente: {customer}</span>}
        </p>
        <SaleProducts lines={item.lines} refund={refund} />
        <div className="sale-report-payment">
          <span>{refund ? 'Total devuelto' : 'Total cobrado'}</span>
          <strong>{reportValue('total', item.total)}</strong>
          {payments.map(payment => {
            const amount = refund ? payment.received : payment.applied;
            return <small key={payment.method}>
              {reportValue('method', payment.method)}{payments.length > 1 && amount != null && ` · ${reportValue('amount', amount)}`}
            </small>;
          })}
        </div>
        <SaleDetails item={item} />
      </li>;
    })}
  </ul>;
}
