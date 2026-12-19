import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import './classification.css';
import { api, date } from './api.ts';
import { money } from './format.ts';
import { Heading, Notice } from './components.tsx';
import type { CostCategory, ExpenseCategory } from '../src/classification.ts';
import type { RecordedCash } from './Purchases.tsx';
const RecordedCashPurchase = lazy(() => import('./Purchases.tsx').then(m => ({ default: m.RecordedCashPurchase })));

type Summary = {
  expenseCategories: ExpenseCategory[]; costCategories: CostCategory[];
  freeTextCategories: { text: string; lines: number; total: string; category: string | null }[];
  cashExpenses: { id: string; branchId: string; branchName: string; amount: string; reason: string; occurredAt: string; actorName: string; category: string | null }[];
  items: { id: string; name: string; reference: string; kind: string; archived?: boolean; category: string | null }[];
};
type View = 'items' | 'expenses' | 'cash';
/** Una fila para clasificar, sin importar de qué pestaña venga. */
type Row = { key: string; title: string; meta: string[]; convert?: RecordedCash & { branchId: string }; amount?: string; tag?: string; category: string | null; search: string; path: string; body: (category: string | null) => object };

const kinds: Record<string, string> = { raw: 'Materia prima', consumable: 'Consumible', finished: 'Producto terminado' };
const plain = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
const views: { id: View; name: string; noun: [string, string]; picked: [string, string]; help: string; empty: string }[] = [
  { id: 'items', name: 'Tipo de costo de artículos', noun: ['artículo', 'artículos'], picked: ['seleccionado', 'seleccionados'], help: 'El tipo de costo decide en qué fila de Costos cae cada compra del artículo (Proveeduría Nativos, Naranja, Leche…).', empty: 'No quedan artículos sin tipo de costo.' },
  { id: 'expenses', name: 'Gastos de compras', noun: ['categoría', 'categorías'], picked: ['seleccionada', 'seleccionadas'], help: 'Categorías escritas a mano en gastos de compras anteriores (o enviadas por un agente). Lo que elijas aplica a todas las compras con ese texto.', empty: 'No quedan categorías escritas a mano sin fila.' },
  { id: 'cash', name: 'Gastos de la Caja', noun: ['gasto', 'gastos'], picked: ['seleccionado', 'seleccionados'], help: 'Gastos registrados en la Caja antes de que pidiera categoría. Si un gasto en realidad fue una compra de insumos, usa «Pasar a compra»: entra al inventario sin sacar el dinero otra vez.', empty: 'No quedan gastos de la Caja sin categoría.' },
];

/** Fase 1 de la calculadora de proyecciones: agrupar gastos y compras en las filas fijas de la calculadora. */
export function Classification() {
  const [data, setData] = useState<Summary | null>(null); const [loadError, setLoadError] = useState('');
  const [view, setView] = useState<View>('items'); const [onlyPending, setOnlyPending] = useState(true); const [search, setSearch] = useState('');
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null); const [busy, setBusy] = useState(false);
  // Lo clasificado en esta visita sigue a la vista (marcado) hasta cambiar de pestaña o filtro, para que la lista no salte.
  const [kept, setKept] = useState<Set<string>>(new Set()); const [selected, setSelected] = useState<Set<string>>(new Set()); const [bulk, setBulk] = useState('');
  const selectAll = useRef<HTMLInputElement>(null); const [converting, setConverting] = useState<Row | null>(null);
  useEffect(() => { void api<Summary>('/classification?branchId=all').then(setData).catch(e => setLoadError((e as Error).message)); }, []);
  useEffect(() => { setKept(new Set()); setSelected(new Set()); setBulk(''); }, [view, onlyPending, search]);
  useEffect(() => { setStatus(null); }, [view]);

  const rowsByView = useMemo<Record<View, Row[]>>(() => data ? {
    items: data.items.map(i => ({ key: i.id, title: i.name, meta: [i.reference, kinds[i.kind] ?? i.kind], tag: i.archived ? 'Archivado' : undefined, category: i.category, search: `${i.name} ${i.reference}`,
      path: `/classification/items/${encodeURIComponent(i.id)}`, body: category => ({ category }) })),
    expenses: data.freeTextCategories.map(c => ({ key: c.text, title: c.text, meta: [`${c.lines} ${c.lines === 1 ? 'gasto' : 'gastos'}`], amount: money(c.total, 0), category: c.category, search: c.text,
      path: '/classification/expense-aliases', body: category => ({ text: c.text, category }) })),
    cash: data.cashExpenses.map(m => ({ key: m.id, title: m.reason, convert: { branchId: m.branchId, movementId: m.id, amount: m.amount, reason: m.reason, occurredAt: m.occurredAt }, meta: [date(m.occurredAt), m.branchName, m.actorName], amount: money(m.amount, 0), category: m.category, search: `${m.reason} ${m.branchName} ${m.actorName}`,
      path: `/classification/cash-movements/${encodeURIComponent(m.id)}`, body: category => ({ category }) })),
  } : { items: [], expenses: [], cash: [] }, [data]);

  if (!data) return <>{loadError ? <Notice error>{loadError}</Notice> : <Notice>Cargando clasificación…</Notice>}</>;
  const current = views.find(v => v.id === view)!;
  const all = rowsByView[view]; const needle = plain(search.trim());
  const rows = all.filter(r => (!onlyPending || !r.category || kept.has(r.key)) && (!needle || plain(r.search).includes(needle)));
  const pending = (v: View) => rowsByView[v].filter(r => !r.category).length;
  const labelOf = (key: string | null) => key === null ? 'Sin clasificar' : (view === 'items' ? data.costCategories : data.expenseCategories).find(c => c.key === key)?.label ?? key;
  const chosen = rows.filter(r => selected.has(r.key));
  const allChosen = rows.length > 0 && chosen.length === rows.length;
  if (selectAll.current) selectAll.current.indeterminate = chosen.length > 0 && !allChosen;

  const options = view === 'items'
    ? data.costCategories.map(c => <option key={c.key} value={c.key}>{c.label}</option>)
    : <><optgroup label="Gastos operacionales">{data.expenseCategories.filter(c => c.operational).map(c => <option key={c.key} value={c.key}>{c.label}</option>)}</optgroup>
      <optgroup label="Gastos no operacionales">{data.expenseCategories.filter(c => !c.operational).map(c => <option key={c.key} value={c.key}>{c.label}</option>)}</optgroup></>;
  const selectLabel = (r: Row) => view === 'items' ? `Tipo de costo de ${r.title}` : view === 'expenses' ? `Fila para ${r.title}` : `Categoría del gasto ${r.title}`;

  async function apply(targets: Row[], category: string | null) {
    if (!targets.length || busy) return;
    setBusy(true); setStatus(null); const done = new Map<string, string | null>();
    try {
      for (const [i, row] of targets.entries()) {
        if (targets.length > 1) setStatus({ text: `Guardando ${i + 1} de ${targets.length}…` });
        await api(row.path, 'PUT', row.body(category)); done.set(row.key, category);
      }
      setStatus({ text: `Guardado: ${targets.length === 1 ? targets[0]!.title : `${targets.length} ${current.noun[1]}`} → ${labelOf(category)}.` });
      setSelected(new Set()); setBulk('');
    } catch (e) {
      setStatus({ error: true, text: `${done.size ? `Se guardaron ${done.size} de ${targets.length}. ` : ''}${(e as Error).message}` });
    } finally {
      setBusy(false);
      if (done.size) {
        setKept(old => new Set([...old, ...done.keys()]));
        setData(old => old && ({
          ...old,
          items: view === 'items' ? old.items.map(i => done.has(i.id) ? { ...i, category: done.get(i.id)! } : i) : old.items,
          freeTextCategories: view === 'expenses' ? old.freeTextCategories.map(c => done.has(c.text) ? { ...c, category: done.get(c.text)! } : c) : old.freeTextCategories,
          cashExpenses: view === 'cash' ? old.cashExpenses.map(m => done.has(m.id) ? { ...m, category: done.get(m.id)! } : m) : old.cashExpenses,
        }));
      }
    }
  }
  const toggle = (key: string, on: boolean) => setSelected(old => { const next = new Set(old); if (on) next.add(key); else next.delete(key); return next; });

  return <><Heading eyebrow="PROYECCIONES" title="Clasificar gastos y costos">
    Elige en qué fila de la calculadora de proyecciones cae cada artículo y cada gasto anterior. Lo que se registra desde ahora ya llega clasificado.
  </Heading>
    <section className="panel classify">
      <div className="classify-tabs" role="group" aria-label="Qué clasificar">{views.map(v => { const count = pending(v.id); return <button key={v.id} type="button" aria-pressed={view === v.id} onClick={() => setView(v.id)}>
        <span>{v.name}</span><span className="visually-hidden"> · </span><span className={count ? 'classify-count' : 'classify-count is-done'}>{count ? `${count} sin clasificar` : 'Al día'}</span>
      </button>; })}</div>
      <p className="classify-help">{current.help}</p>
      <div className="classify-toolbar">
        <label className="classify-search">Buscar<input type="search" placeholder={view === 'items' ? 'Nombre o referencia' : view === 'cash' ? 'Motivo, sucursal o persona' : 'Categoría escrita'} value={search} onChange={e => setSearch(e.target.value)} /></label>
        <label className="check"><input type="checkbox" checked={onlyPending} onChange={e => setOnlyPending(e.target.checked)} /> Solo sin clasificar</label>
        <span className="classify-shown">{rows.length === all.length ? `${all.length} ${current.noun[all.length === 1 ? 0 : 1]}` : `${rows.length} de ${all.length} ${current.noun[1]}`}</span>
      </div>
      {rows.length > 0 && <div className="classify-bulk">
        <label className="check"><input ref={selectAll} type="checkbox" checked={allChosen} disabled={busy} onChange={e => setSelected(e.target.checked ? new Set(rows.map(r => r.key)) : new Set())} />
          {chosen.length ? `${chosen.length} ${current.noun[chosen.length === 1 ? 0 : 1]} ${current.picked[chosen.length === 1 ? 0 : 1]}` : 'Seleccionar todos los mostrados'}</label>
        {chosen.length > 0 && <div className="classify-bulk-apply">
          <select aria-label={view === 'items' ? 'Tipo de costo para los seleccionados' : 'Fila para los seleccionados'} value={bulk} disabled={busy} onChange={e => setBulk(e.target.value)}>
            <option value="">Elegir…</option>{options}</select>
          <button type="button" className="primary" disabled={!bulk || busy} onClick={() => void apply(chosen, bulk)}>Aplicar a {chosen.length}</button>
        </div>}
        {status && <p className={status.error ? 'classify-status is-error' : 'classify-status'} role={status.error ? 'alert' : 'status'}>{status.text}</p>}
      </div>}
      {!rows.length && status && <p className={status.error ? 'classify-status is-error' : 'classify-status'} role={status.error ? 'alert' : 'status'}>{status.text}</p>}
      {rows.length > 0 && <ul className="classify-list">{rows.map(r => <li key={r.key} className={selected.has(r.key) ? 'classify-row is-selected' : 'classify-row'}>
        <input type="checkbox" aria-label={`Seleccionar ${r.title}`} checked={selected.has(r.key)} disabled={busy} onChange={e => toggle(r.key, e.target.checked)} />
        <div className="classify-main"><strong>{r.title}{r.tag && <span className="classify-tag">{r.tag}</span>}</strong><small>{r.meta.join(' · ')}</small>
          {r.convert && <button type="button" className="text-button classify-convert" aria-label={`Pasar a compra: ${r.title}`} disabled={busy} onClick={() => setConverting(r)}>¿Fue una compra? Pasar a compra</button>}</div>
        <span className="classify-amount">{r.amount}</span>
        <div className="classify-choice">
          <select aria-label={selectLabel(r)} value={r.category ?? ''} disabled={busy} className={r.category ? undefined : 'is-pending'} onChange={e => void apply([r], e.target.value || null)}>
            <option value="">Sin clasificar</option>{options}
          </select>
          {kept.has(r.key) && r.category && <span className="classify-saved" aria-hidden="true">✓</span>}
        </div>
      </li>)}</ul>}
      {!rows.length && <p className="empty">{needle ? 'Nada coincide con la búsqueda.' : onlyPending ? current.empty : 'No hay nada para clasificar aquí.'}</p>}
    </section>
    {converting?.convert && <Suspense fallback={null}><RecordedCashPurchase branchId={converting.convert.branchId} recordedCash={converting.convert} close={() => setConverting(null)} saved={() => {
      const done = converting; setConverting(null);
      setData(old => old && ({ ...old, cashExpenses: old.cashExpenses.filter(m => m.id !== done.key) }));
      setStatus({ text: `Pasado a compra: ${done.title}. Ya no cuenta como gasto de la Caja.` });
    }} /></Suspense>}</>;
}
