import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode, FormEvent } from 'react';
import { Icon } from './Icon.tsx';
import { useAsyncOperation } from './useAsyncOperation.ts';
import { copFieldValue, formatCopInput, normalizeCop } from './pos-ui.ts';

export function Logo() { return <div className="brand"><span>nativos<span className="brand-dot">.</span></span><small>VIDA Y BIENESTAR</small></div>; }
export function ThemeToggle() {
  const [dark, setDark] = useState(document.documentElement.dataset.theme === 'dark');
  return <button className="theme" type="button" role="switch" aria-checked={dark} aria-label="Modo oscuro" onClick={() => {
    const next = !dark; setDark(next); document.documentElement.dataset.theme = next ? 'dark' : 'light';
    try { localStorage.setItem('nativos-theme', next ? 'dark' : 'light'); } catch { /* usable without storage */ }
  }}><Icon name={dark ? 'sun' : 'moon'}/><span className="theme-label">{dark ? 'Oscuro' : 'Claro'}</span></button>;
}
export function Notice({ children, error = false }: { children: ReactNode; error?: boolean }) {
  return <div className={error ? 'notice error' : 'notice'} role={error ? 'alert' : 'status'}>{children}</div>;
}
/** Advertencia: algo por revisar que no es un error ni impide seguir. */
export function Warning({ children }: { children: ReactNode }) {
  return <div className="notice warning-notice" role="status"><Icon name="warning"/><span>{children}</span></div>;
}
export function Dialog({ title, onClose, children, eyebrow = 'ADMINISTRACIÓN', className = '', focusSelector, canClose = true }: { canClose?: boolean; focusSelector?: string; className?: string; eyebrow?: string; title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  // Un id por diálogo: un diálogo abierto encima de otro (proveedor nuevo dentro de una compra) conserva su propio nombre.
  const titleId = useId();
  useEffect(() => {
    const el = ref.current!;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    el.showModal();
    // React autofocus runs before a closed dialog is shown; focus after showModal.
    el.querySelector<HTMLElement>(focusSelector ?? 'input:not([type="checkbox"]),select,textarea')?.focus({ preventScroll: true });
    return () => { el.close(); queueMicrotask(() => { if (trigger?.isConnected) trigger.focus({preventScroll:true}); }); };
  }, []);
  return <dialog className={className} ref={ref} aria-labelledby={titleId} onCancel={e => { if (!canClose) e.preventDefault(); else onClose(); }} onClose={onClose}>
    <header className="dialog-header"><div><span className="eyebrow">{eyebrow}</span><h2 id={titleId}>{title}</h2></div><button type="button" className="icon-button" aria-label="Cerrar formulario" disabled={!canClose} onClick={onClose}><Icon name="close"/></button></header>{children}</dialog>;
}
export function SaveForm({ children, onSave, label = 'Guardar cambios', footer, disabled = false }: { children: ReactNode; onSave: (data: FormData) => Promise<void>; label?: string; footer?: ReactNode; disabled?: boolean }) {
  const { busy, error, run } = useAsyncOperation('No se pudo guardar.');
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || busy) return;
    const data = new FormData(event.currentTarget);
    for (const input of event.currentTarget.querySelectorAll<HTMLInputElement>('input[data-money]')) if (input.name) data.set(input.name, normalizeCop(input.value));
    void run(() => onSave(data));
  }
  return <form onSubmit={submit} className="form" aria-busy={busy}><fieldset disabled={busy}>{children}</fieldset>
    {error && <Notice error>{error}</Notice>}<div className="form-footer">{footer}<span>Los cambios quedan registrados.</span><button className="primary" disabled={busy || disabled}>{busy ? 'Guardando…' : label}</button></div></form>;
}
/** Al escribir "1,5" en una cantidad queda "1.5": la coma del teclado colombiano también vale como decimal. */
export const commaToPoint = (event: FormEvent<HTMLInputElement>) => { const input = event.currentTarget; if (input.value.includes(',')) input.value = input.value.replace(',', '.'); };
// money: importe en pesos. Acepta "50.000" o "50000" y guarda 50000 (el punto separa miles).
export function DecimalField({ label, name, initial, required = true, money = false }: { label: string; name: string; initial?: string; required?: boolean; money?: boolean }) {
  if (money) return <MoneyField label={label} name={name} initial={initial} required={required} />;
  return <label>{label}<input name={name} defaultValue={initial} inputMode="decimal" pattern="(0|[1-9][0-9]{0,8})(\.[0-9]{1,6})?" required={required} onInput={commaToPoint} title="Número positivo o cero, con hasta seis decimales." autoComplete="off" /></label>;
}
function MoneyField({ label, name, initial, required }: { label: string; name: string; initial?: string; required: boolean }) {
  const [value, setValue] = useState(() => copFieldValue(initial));
  return <label>{label}<input name={name} value={value} onChange={e => setValue(formatCopInput(e.currentTarget.value))} inputMode="decimal" data-money="" pattern="(0|[1-9][0-9]{0,11}|[1-9][0-9]{0,2}(\.[0-9]{3})+)(,[0-9]{1,2})?" required={required} title="Importe en pesos: escribe 50000 y se mostrará 50.000." autoComplete="off" /></label>;
}
/** Motivo del cambio. Con `auto` no se pregunta: se envía ese texto fijo para que la auditoría y el servidor lo sigan recibiendo. */
export function Reason({ auto }: { auto?: string } = {}) {
  if (auto) return <input type="hidden" name="reason" value={auto} />;
  return <label>Motivo del cambio<textarea name="reason" minLength={3} maxLength={500} required placeholder="Describe por qué realizas este cambio" rows={2} /></label>;
}
export function Heading({ eyebrow, title, children, action }: { eyebrow: string; title: string; children: ReactNode; action?: ReactNode }) {
  return <div className="heading"><div><span className="eyebrow">{eyebrow}</span><h1 tabIndex={-1}>{title}</h1><p>{children}</p></div>{action}</div>;
}

export function usePageStart(page: string) {
  const main = useRef<HTMLElement>(null);
  const previous = useRef(page);
  useLayoutEffect(() => {
    if (previous.current === page) return;
    previous.current = page;
    const content = main.current;
    if (!content) return;
    content.scrollTop = 0;
    window.scrollTo(0, 0);
    (content.querySelector('h1') ?? content).focus({ preventScroll: true });
  }, [page]);
  return main;
}

export function AdminTable<Row extends { id: string }>({ label, rows, columns, empty }: {
  label: string; rows: Row[]; empty: string;
  columns: { heading: string; cell: (row: Row) => ReactNode }[];
}) {
  if (!rows.length) return <p className="empty" role="status">{empty}</p>;
  return <div className="table-wrap admin-table-region" role="region" aria-label={label} tabIndex={0}>
    <table className="admin-data-table"><thead><tr>
      {columns.map(column => <th key={column.heading} scope="col">{column.heading}</th>)}
    </tr></thead><tbody>{rows.map(row => <tr key={row.id}>
      {columns.map(column => <td key={column.heading}>
        <span className="admin-cell-label" aria-hidden="true">{column.heading}</span>{column.cell(row)}
      </td>)}
    </tr>)}</tbody></table>
  </div>;
}
