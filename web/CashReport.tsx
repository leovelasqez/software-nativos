import { useState } from 'react';
import { api } from './api.ts';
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

const zone = 'America/Bogota';
const dayFormat = new Intl.DateTimeFormat('es-CO', { timeZone: zone, weekday: 'short', day: 'numeric', month: 'short' });
const timeFormat = new Intl.DateTimeFormat('es-CO', { timeZone: zone, hour: 'numeric', minute: '2-digit' });
const dayKey = (value: string) => new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date(value));
const day = (value: string) => dayFormat.format(new Date(value));
const time = (value: string) => timeFormat.format(new Date(value));
const money = (value: number | string | null | undefined) => reportValue('amount', value === null || value === undefined ? value : String(value));
const number = (value: string | null | undefined) => Number(value ?? 0) || 0;

const classNames: Record<string, string> = { expense: 'Gasto', withdrawal: 'Retiro', income: 'Ingreso', correction: 'Corrección' };

// Signo con el que el movimiento afecta el turno: en efectivo manda cashDelta; en otros medios, la clase.
function signedAmount(item: CashReportItem) {
  const amount = Math.abs(number(item.amount));
  if (item.paymentMethod === 'cash' && item.cashDelta !== undefined) return Math.sign(number(item.cashDelta)) * amount;
  if (item.class === 'income') return amount;
  if (item.class === 'expense' || item.class === 'withdrawal') return -amount;
  return 0;
}

type Group = { id: string; shift?: CashReportItem; movements: CashReportItem[]; latest: string };

// Agrupa los movimientos dentro de su turno; el más reciente primero.
function groupByShift(items: CashReportItem[]): Group[] {
  const groups = new Map<string, Group>();
  const group = (id: string) => { let found = groups.get(id); if (!found) { found = { id, movements: [], latest: '' }; groups.set(id, found); } return found; };
  for (const item of items) {
    if (item.kind === 'shift') group(item.id).shift = item;
    else group(item.shiftId ?? `sin-turno-${item.id}`).movements.push(item);
  }
  for (const entry of groups.values()) {
    entry.movements.sort((a, b) => String(b.occurredAt).localeCompare(String(a.occurredAt)) || b.id.localeCompare(a.id));
    entry.latest = [entry.shift?.closedAt, entry.shift?.openedAt, entry.movements[0]?.occurredAt].filter((v): v is string => Boolean(v)).sort().at(-1) ?? '';
  }
  return [...groups.values()].sort((a, b) => b.latest.localeCompare(a.latest));
}

export function cashTotals(items: CashReportItem[]) {
  const totals = { expense: 0, withdrawal: 0, income: 0, net: 0, shifts: 0 };
  for (const item of items) {
    if (item.kind === 'shift') { totals.shifts++; continue; }
    const signed = signedAmount(item);
    if (item.class === 'expense' || item.class === 'withdrawal' || item.class === 'income') totals[item.class] += Math.abs(number(item.amount));
    if (item.paymentMethod === 'cash') totals.net += signed;
  }
  return totals;
}

function Difference({ value }: { value: string | null | undefined }) {
  const amount = number(value);
  const [label, tone] = amount === 0 ? ['Cuadró', 'ok'] : amount < 0 ? ['Faltante', 'bad'] : ['Sobrante', 'warn'];
  return <div className={`cash-figure cash-difference is-${tone}`}><dt>Diferencia</dt><dd>{money(value ?? '0')}<small>{label}</small></dd></div>;
}

function ShiftHeading({ group, onOpen }: { group: Group; onOpen: () => void }) {
  const shift = group.shift;
  const first = group.movements.at(-1)?.occurredAt;
  const opened = shift?.openedAt ?? first;
  const closed = shift?.closedAt;
  const cashier = shift?.actorName ?? group.movements[0]?.actorName;
  // Sin la fila del turno (queda en la página siguiente) no se sabe si ya cerró: solo se dice desde cuándo hay movimientos.
  const span = !opened ? 'Fecha sin registrar' : !shift ? `${day(opened)} · movimientos desde las ${time(opened)}`
    : `${day(opened)} · ${time(opened)} – ${closed ? (dayKey(closed) === dayKey(opened) ? time(closed) : `${day(closed)} ${time(closed)}`) : 'en curso'}`;
  return <header className="cash-shift-heading">
    <div>
      <h3>{shift ? (closed ? 'Turno cerrado' : 'Turno abierto') : 'Turno'}{shift && !closed && <span className="badge warning">En curso</span>}</h3>
      <p>{span}{cashier ? ` · ${cashier}` : ''}</p>
    </div>
    <button type="button" className="secondary cash-report-open" onClick={onOpen}>{!shift ? 'Ver turno' : closed ? 'Ver cierre completo' : 'Ver turno en curso'}</button>
  </header>;
}

function Movement({ item, cashier }: { item: CashReportItem; cashier?: string }) {
  const signed = signedAmount(item);
  const cash = item.paymentMethod === 'cash';
  const method = reportValue('paymentMethod', item.paymentMethod);
  return <li className={`cash-movement is-${item.class ?? 'other'}`}>
    {item.occurredAt ? <time dateTime={item.occurredAt}>{time(item.occurredAt)}</time> : <span />}
    <span className="cash-movement-kind">{classNames[item.class ?? ''] ?? reportValue('class', item.class)}</span>
    <span className="cash-movement-reason">
      <strong>{item.reason?.trim() || 'Sin motivo'}</strong>
      {(!cash || (item.actorName && item.actorName !== cashier)) && <small>{[!cash && `${method} · no sale de la caja`, item.actorName && item.actorName !== cashier && item.actorName].filter(Boolean).join(' · ')}</small>}
    </span>
    <span className={`cash-movement-amount ${signed < 0 ? 'is-out' : signed > 0 ? 'is-in' : ''}`}>{signed > 0 ? '+' : signed < 0 ? '−' : ''}{money(Math.abs(number(item.amount)))}</span>
  </li>;
}

// Informes → Caja: cada turno con sus cifras de cierre y, debajo, sus gastos, retiros e ingresos.
export function CashReport({ items }: { items: CashReportItem[] }) {
  const [state, setState] = useState<{ shiftId: string; report: ShiftReport | null; error: string } | null>(null);
  async function open(shiftId: string) {
    setState({ shiftId, report: null, error: '' });
    try { const report = await api<ShiftReport>(`/shifts/${encodeURIComponent(shiftId)}/report`); setState(current => current?.shiftId === shiftId ? { shiftId, report, error: '' } : current); }
    catch (e) { setState(current => current?.shiftId === shiftId ? { shiftId, report: null, error: (e as Error).message } : current); }
  }
  return <>
    <ul className="cash-report-list" aria-label="Resultados del informe">
      {groupByShift(items).map(group => {
        const shift = group.shift;
        const totals = cashTotals(group.movements);
        const out = totals.expense + totals.withdrawal;
        return <li key={group.id} className="cash-shift">
          <ShiftHeading group={group} onOpen={() => void open(group.id)} />
          {shift && <dl className="cash-report-figures">
            <div className="cash-figure"><dt>Base</dt><dd>{money(shift.openingCash)}</dd></div>
            {shift.closedAt ? <>
              <div className="cash-figure"><dt>Esperado</dt><dd>{money(shift.expected)}</dd></div>
              <div className="cash-figure"><dt>Contado</dt><dd>{money(shift.counted)}</dd></div>
              <Difference value={shift.difference} />
            </> : <div className="cash-figure is-muted"><dt>Cierre</dt><dd>Pendiente</dd></div>}
          </dl>}
          {group.movements.length > 0 && <section className="cash-movements" aria-label="Gastos, retiros e ingresos del turno">
            <p className="cash-movements-summary">
              <strong>{group.movements.length} {group.movements.length === 1 ? 'movimiento' : 'movimientos'}</strong>
              {out > 0 && <span>Gastos y retiros {money(out)}</span>}
              {totals.income > 0 && <span>Ingresos {money(totals.income)}</span>}
            </p>
            <ul>{group.movements.map(item => <Movement key={item.id} item={item} cashier={shift?.actorName} />)}</ul>
          </section>}
          {!group.movements.length && <p className="cash-movements-empty">Sin gastos, retiros ni ingresos en este turno.</p>}
        </li>;
      })}
    </ul>
    {state?.report && <ShiftReceiptDialog receipt={state.report} pending={false} onClose={() => setState(null)} />}
    {state && !state.report && <Dialog title="Cierre del turno" onClose={() => setState(null)}>
      {state.error ? <Notice error>{state.error}</Notice> : <p className="empty" role="status">Consultando turno…</p>}
    </Dialog>}
  </>;
}
