import { useState } from 'react';
import { api, date } from './api.ts';
import { reportValue } from './report-format.ts';
import { Dialog, Notice } from './components.tsx';
import { ShiftReceiptDialog } from './ShiftReceipt.tsx';
import type { ShiftReport } from '../src/shift-receipt.ts';

export type CashReportItem = {
  id: string;
  kind: 'shift' | 'movement';
  branchId: string;
  actorName?: string;
  openingCash?: string; expected?: string | null; counted?: string | null; difference?: string | null;
  openedAt?: string; closedAt?: string | null;
  shiftId?: string; class?: string; paymentMethod?: string; amount?: string; cashDelta?: string; reason?: string; occurredAt?: string;
};

const branchName = (id: string) => reportValue('branchId', id);

// Informes → Caja: cada turno abre el mismo comprobante de cierre que ve el cajero en la Caja.
export function CashReport({ items }: { items: CashReportItem[] }) {
  const [state, setState] = useState<{ shiftId: string; report: ShiftReport | null; error: string } | null>(null);
  async function open(shiftId: string) {
    setState({ shiftId, report: null, error: '' });
    try { const report = await api<ShiftReport>(`/shifts/${encodeURIComponent(shiftId)}/report`); setState(current => current?.shiftId === shiftId ? { shiftId, report, error: '' } : current); }
    catch (e) { setState(current => current?.shiftId === shiftId ? { shiftId, report: null, error: (e as Error).message } : current); }
  }
  return <>
    <ul className="sale-report-list cash-report-list" aria-label="Resultados del informe">
      {items.map(item => item.kind === 'shift'
        ? <li key={item.id} className="sale-report-entry cash-report-entry">
          <p className="sale-report-meta">
            <strong>Turno {item.closedAt ? 'cerrado' : 'abierto'}</strong>
            <span>{branchName(item.branchId)}{item.actorName ? ` · ${item.actorName}` : ''}</span>
            <span>{item.openedAt ? date(item.openedAt) : '—'} — {item.closedAt ? date(item.closedAt) : 'en curso'}</span>
          </p>
          <dl className="cash-report-figures">
            <div><dt>Base</dt><dd>{reportValue('openingCash', item.openingCash)}</dd></div>
            {item.closedAt && <>
              <div><dt>Esperado</dt><dd>{reportValue('expected', item.expected)}</dd></div>
              <div><dt>Contado</dt><dd>{reportValue('counted', item.counted)}</dd></div>
              <div><dt>Diferencia</dt><dd>{reportValue('difference', item.difference)}</dd></div>
            </>}
          </dl>
          <button type="button" className="primary cash-report-open" onClick={() => void open(item.id)}>{item.closedAt ? 'Ver cierre completo' : 'Ver turno en curso'}</button>
        </li>
        : <li key={item.id} className="sale-report-entry cash-report-entry">
          <p className="sale-report-meta">
            <strong>{reportValue('class', item.class)} · {reportValue('amount', item.amount)}</strong>
            {item.occurredAt && <time dateTime={item.occurredAt}>{date(item.occurredAt)}</time>}
            <span>{branchName(item.branchId)}{item.actorName ? ` · ${item.actorName}` : ''} · {reportValue('paymentMethod', item.paymentMethod)}</span>
            {item.reason && <span>Motivo: {item.reason}</span>}
          </p>
          {item.shiftId && <button type="button" className="secondary cash-report-open" onClick={() => void open(item.shiftId!)}>Ver turno</button>}
        </li>)}
    </ul>
    {state?.report && <ShiftReceiptDialog receipt={state.report} pending={false} onClose={() => setState(null)} />}
    {state && !state.report && <Dialog title="Cierre del turno" onClose={() => setState(null)}>
      {state.error ? <Notice error>{state.error}</Notice> : <p className="empty" role="status">Consultando turno…</p>}
    </Dialog>}
  </>;
}
