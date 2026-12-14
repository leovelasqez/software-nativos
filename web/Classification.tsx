import { useEffect, useState } from 'react';
import './classification.css';
import { api, date } from './api.ts';
import { money } from './format.ts';
import { Heading, Notice } from './components.tsx';
import type { CostCategory, ExpenseCategory } from '../src/classification.ts';

type Summary = {
  expenseCategories: ExpenseCategory[]; costCategories: CostCategory[];
  freeTextCategories: { text: string; lines: number; total: string; category: string | null }[];
  cashExpenses: { id: string; branchName: string; amount: string; reason: string; occurredAt: string; actorName: string; category: string | null }[];
  items: { id: string; name: string; reference: string; kind: string; category: string | null }[];
  pending: { freeTextCategories: number; cashExpenses: number; items: number };
};
type View = 'items' | 'expenses' | 'cash';

/** Fase 1 de la calculadora de proyecciones: agrupar gastos y compras en las filas fijas de la calculadora. */
export function Classification() {
  const [data, setData] = useState<Summary | null>(null); const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const [view, setView] = useState<View>('items'); const [onlyPending, setOnlyPending] = useState(true); const [search, setSearch] = useState('');
  const load = async () => setData(await api<Summary>('/classification?branchId=all'));
  useEffect(() => { void load().catch(e => setError((e as Error).message)); }, []);
  async function save(path: string, body: object, label: string) {
    setError(''); setNotice('');
    try { await api(path, 'PUT', body); await load(); setNotice(`Guardado: ${label}.`); } catch (e) { setError((e as Error).message); }
  }
  if (!data) return <>{error ? <Notice error>{error}</Notice> : <Notice>Cargando clasificación…</Notice>}</>;
  const expenseSelect = (value: string | null, label: string, onChange: (category: string | null) => void) =>
    <select aria-label={label} value={value ?? ''} onChange={e => onChange(e.target.value || null)}>
      <option value="">Sin clasificar</option>
      <optgroup label="Gastos operacionales">{data.expenseCategories.filter(c => c.operational).map(c => <option key={c.key} value={c.key}>{c.label}</option>)}</optgroup>
      <optgroup label="Gastos no operacionales">{data.expenseCategories.filter(c => !c.operational).map(c => <option key={c.key} value={c.key}>{c.label}</option>)}</optgroup>
    </select>;
  const needle = search.trim().toLowerCase();
  const items = data.items.filter(i => (!onlyPending || !i.category) && (!needle || `${i.name} ${i.reference}`.toLowerCase().includes(needle)));
  const texts = data.freeTextCategories.filter(c => (!onlyPending || !c.category) && (!needle || c.text.toLowerCase().includes(needle)));
  const cash = data.cashExpenses.filter(c => (!onlyPending || !c.category) && (!needle || `${c.reason} ${c.branchName}`.toLowerCase().includes(needle)));
  const tabs: { id: View; name: string; pending: number }[] = [
    { id: 'items', name: 'Artículos y tipo de costo', pending: data.pending.items },
    { id: 'expenses', name: 'Categorías de gastos de compras', pending: data.pending.freeTextCategories },
    { id: 'cash', name: 'Gastos de la Caja', pending: data.pending.cashExpenses },
  ];
  return <><Heading eyebrow="PROYECCIONES · FASE 1" title="Clasificar gastos y costos">
    Cada compra y cada gasto debe caer en una fila de la calculadora de proyecciones. Lo nuevo ya llega clasificado; aquí se ordena lo anterior.
  </Heading>
    {error && <Notice error>{error}</Notice>}{notice && <Notice>{notice}</Notice>}
    <section className="panel">
      <div className="classify-tabs" role="group" aria-label="Qué clasificar">{tabs.map(t => <button key={t.id} type="button" aria-pressed={view === t.id} onClick={() => setView(t.id)}>{t.name} · {t.pending} sin clasificar</button>)}</div>
      <div className="panel-toolbar"><label>Buscar<input type="search" value={search} onChange={e => setSearch(e.target.value)} /></label>
        <label className="check"><input type="checkbox" checked={onlyPending} onChange={e => setOnlyPending(e.target.checked)} /> Solo sin clasificar</label></div>
      {view === 'items' && <>
        <p className="small">El tipo de costo decide en qué fila de Costos cae cada compra del artículo (Proveeduría Nativos, Naranja, Leche…).</p>
        <table className="stack"><thead><tr><th>Artículo</th><th>Referencia</th><th>Tipo de costo</th></tr></thead><tbody>
          {items.map(item => <tr key={item.id}><td>{item.name}</td><td>{item.reference}</td><td>
            <select aria-label={`Tipo de costo de ${item.name}`} value={item.category ?? ''} onChange={e => void save(`/classification/items/${encodeURIComponent(item.id)}`, { category: e.target.value || null }, item.name)}>
              <option value="">Sin clasificar</option>{data.costCategories.map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
            </select></td></tr>)}
        </tbody></table>{!items.length && <p className="empty">No hay artículos pendientes.</p>}
      </>}
      {view === 'expenses' && <>
        <p className="small">Categorías escritas a mano en gastos de compras anteriores (o enviadas por un agente). Elige a qué fila corresponden; aplica a todas las compras con ese texto.</p>
        <table className="stack"><thead><tr><th>Categoría escrita</th><th>Gastos</th><th>Total</th><th>Fila de la calculadora</th></tr></thead><tbody>
          {texts.map(c => <tr key={c.text}><td>{c.text}</td><td>{c.lines}</td><td>{money(c.total, 0)}</td><td>
            {expenseSelect(c.category, `Fila para ${c.text}`, category => void save('/classification/expense-aliases', { text: c.text, category }, c.text))}</td></tr>)}
        </tbody></table>{!texts.length && <p className="empty">No hay categorías escritas a mano pendientes.</p>}
      </>}
      {view === 'cash' && <>
        <p className="small">Gastos registrados en la Caja antes de que pidiera categoría. Las salidas de compras pagadas con la caja ya se clasifican por la compra.</p>
        <table className="stack"><thead><tr><th>Fecha</th><th>Sucursal</th><th>Motivo</th><th>Importe</th><th>Categoría</th></tr></thead><tbody>
          {cash.map(m => <tr key={m.id}><td>{date(m.occurredAt)}</td><td>{m.branchName}</td><td>{m.reason} <small>({m.actorName})</small></td><td>{money(m.amount, 0)}</td><td>
            {expenseSelect(m.category, `Categoría del gasto ${m.reason}`, category => void save(`/classification/cash-movements/${encodeURIComponent(m.id)}`, { category }, m.reason))}</td></tr>)}
        </tbody></table>{!cash.length && <p className="empty">No hay gastos de caja pendientes.</p>}
      </>}
    </section></>;
}
