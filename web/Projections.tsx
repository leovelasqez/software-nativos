import { useEffect, useRef, useState } from 'react';
import './projections.css';
import { api } from './api.ts';
import type { Me } from './api.ts';
import { Heading, Notice, Warning } from './components.tsx';
import type { Metric } from '../src/projections.ts';
import { ProjectionForecast } from './ProjectionForecast.tsx';
import type { ForecastBase } from './ProjectionForecast.tsx';
import { goalText, percent } from './format.ts';
import { matchesSearch } from './pos-ui.ts';

type Field = { key: string; label: string; value: number };
type PnL = Record<'ventas' | 'promedioVentaDia' | 'inventarioInicial' | 'compras' | 'inventarioFinal' | 'costoVendido' | 'utilidadBruta' | 'gastosOp' | 'gastosNoOp' | 'totalGastos' | 'utilidadOperacional' | 'utilidadNeta' | 'inventarioSugerido', number> & { metrics: Metric[]; costShare: Metric[] };
type Projection = {
  month: string; partial: boolean; closed: boolean; canClose: boolean; days: number; asOf: string; employees: number | null; employeesByBranch: Record<string, number | null>;
  closes: Record<string, { closedAt: string; closedBy: string } | null>; inventoryStartFromClose: boolean;
  counts: { sales: number; refunds: number };
  calculator: {
    fields: { ventasMes: number; numEmpleados: number | null; gastos: (Field & { operational: boolean })[]; costos: Field[]; inventario: number; diasObjetivoInventario: number };
    results: Record<'promedioVentaDia' | 'totalGastos' | 'gastosOp' | 'gastosNoOp' | 'totalCostos' | 'pctCostos' | 'inventarioSugerido' | 'utilidadBruta' | 'utilidadOperacional' | 'utilidadNeta' | 'utilidadNetaMenosInv' | 'ratioUtilInvVentas' | 'margenNeto' | 'margenOperacional', number>;
  };
  profitAndLoss: PnL;
  forecast: { input: ForecastBase };
  warnings: { unclassifiedExpenses: number; unclassifiedPurchases: number; negativeItems: string[]; itemsWithoutCost: string[] };
};
type Summary = { month: string; closed: boolean; partial: boolean; ventas: number; costoVendido: number; totalGastos: number; utilidadNeta: number; inventarioFinal: number; margenNeto: number; costoProduccion: number };
type Compare = { month: string; branches: (Summary & { branchId: string; name: string; profitAndLoss: PnL; employees: number | null })[]; total: Summary & { profitAndLoss: PnL; employees: number | null } };
type Margins = { goal: number; items: { productId: string; name: string; category: string; price: number; cost: number | null; margin: number | null; ok: boolean | null; missing: string[] }[] };
type Tab = 'month' | 'forecast' | 'compare' | 'history' | 'products';

const FIRST_MONTH = '2026-12';
const pesos = (value: number) => new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(Math.round(value));

const someNames = (names: string[]) => names.length > 8 ? `${names.slice(0, 8).join(', ')} y ${names.length - 8} más` : names.join(', ');
const monthName = (month: string) => new Intl.DateTimeFormat('es-CO', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month}-01T12:00:00Z`));
const shortMonth = (month: string) => new Intl.DateTimeFormat('es-CO', { month: 'short', year: '2-digit', timeZone: 'UTC' }).format(new Date(`${month}-01T12:00:00Z`));
const dateTime = (iso: string) => new Intl.DateTimeFormat('es-CO', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Bogota' }).format(new Date(iso));
function monthsUntilNow() {
  const now = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota', year: 'numeric', month: '2-digit' }).format(new Date());
  const list: string[] = [];
  for (let m = FIRST_MONTH; m <= now; ) {
    list.unshift(m); const [y, n] = m.split('-').map(Number) as [number, number];
    m = n === 12 ? `${y + 1}-01` : `${y}-${String(n + 1).padStart(2, '0')}`;
  }
  return list;
}

function CopyValue({ value, label }: { value: number | null; label: string }) {
  const [done, setDone] = useState(false);
  if (value === null) return <span className="proj-copy-missing">Falta</span>;
  return <button type="button" className={`proj-copy${done ? ' done' : ''}`} aria-label={`Copiar ${label}`} onClick={async () => { try { await navigator.clipboard.writeText(String(value)); setDone(true); setTimeout(() => setDone(false), 1500); } catch { /* el portapapeles puede estar bloqueado */ } }}>{done ? '✓ Copiado' : 'Copiar'}</button>;
}

/** Una fila de la calculadora: nombre, valor y botón Copiar en una sola línea. */
function FieldRow({ label, value, shown, copy = true, note, manual = false }: { label: string; value: number | null; shown: string; copy?: boolean; note?: string; manual?: boolean }) {
  return <li className="proj-row"><span className="proj-label"><span>{label}{manual && <span className="proj-tag">Escrito a mano</span>}</span>{note && <small>{note}</small>}</span><span className={`proj-value${value === 0 ? ' zero' : ''}`}>{shown}</span>
    <span className="proj-action">{copy && <CopyValue value={value} label={label} />}</span></li>;
}

function StatementRow({ label, value, kind = 'line' }: { label: string; value: string; kind?: 'line' | 'minus' | 'total' | 'note' }) {
  return <li className={`proj-line ${kind}`}><span>{label}</span><strong>{value}</strong></li>;
}

/** Lista de medidores: cada métrica con su barra, la marca de la meta, la cifra y si cumple. */
function MetricRows({ items }: { items: Metric[] }) {
  const scale = Math.max(100, ...items.map(m => m.value), ...items.map(m => m.target * 1.5));
  return <ul className="proj-metrics">
    {items.map(m => <li key={m.key}><span className="proj-label">{m.label}<small>{goalText(m)}</small></span>
      <span className="proj-meter" aria-hidden="true"><span className={`fill ${m.ok ? 'ok' : 'bad'}`} style={{ width: `${Math.max(0, Math.min(100, m.value / scale * 100))}%` }} /><span className="goal" style={{ left: `${m.target / scale * 100}%` }} /></span>
      <strong className="proj-value">{percent(m.value)}</strong><span className={`proj-pill ${m.ok ? 'ok' : 'bad'}`}>{m.ok ? 'Cumple' : 'No cumple'}</span></li>)}
  </ul>;
}

/** Cascada: de las ventas a la utilidad neta. Los totales en verde, lo que se resta en gris. */
function Waterfall({ p }: { p: PnL }) {
  const steps = [
    { label: 'Ventas', short: 'Ventas', from: 0, to: p.ventas, total: true },
    { label: 'Costo de lo vendido', short: 'Costo', from: p.ventas, to: p.ventas - p.costoVendido, total: false },
    { label: 'Gastos operacionales', short: 'Gastos op.', from: p.utilidadBruta, to: p.utilidadOperacional, total: false },
    { label: 'Gastos no operacionales', short: 'No op.', from: p.utilidadOperacional, to: p.utilidadNeta, total: false },
    { label: 'Utilidad neta', short: 'Utilidad', from: 0, to: p.utilidadNeta, total: true },
  ];
  const max = Math.max(1, ...steps.flatMap(s => [s.from, s.to])); const min = Math.min(0, ...steps.flatMap(s => [s.from, s.to]));
  const W = 600, H = 230, top = 28, bottom = 34, band = W / steps.length, bar = Math.min(64, band * 0.56);
  const y = (v: number) => top + (max - v) / (max - min) * (H - top - bottom);
  return <figure className="proj-waterfall"><svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Cascada: ventas ${pesos(p.ventas)}, utilidad neta ${pesos(p.utilidadNeta)}`}>
    <line x1="0" x2={W} y1={y(0)} y2={y(0)} className="axis" />
    {steps.map((s, i) => {
      const x = i * band + (band - bar) / 2; const y1 = Math.min(y(s.from), y(s.to)); const h = Math.max(2, Math.abs(y(s.from) - y(s.to)));
      const value = s.total ? s.to : s.to - s.from; const cls = s.total ? (s.to < 0 ? 'neg' : 'total') : 'minus';
      return <g key={s.label} className={`step ${cls}`}>
        <title>{`${s.label}: ${pesos(value)}`}</title>
        <rect x={x} y={y1} width={bar} height={h} rx="3" />
        {i < steps.length - 1 && !steps[i + 1]!.total && <line className="link" x1={x + bar} x2={x + band} y1={y(s.to)} y2={y(s.to)} />}
        <text className="value" x={x + bar / 2} y={y1 - 6} textAnchor="middle">{s.total || value === 0 ? pesos(value) : `−${pesos(Math.abs(value))}`}</text>
        <text className="label" x={x + bar / 2} y={H - 12} textAnchor="middle">{s.short}</text>
      </g>;
    })}
  </svg></figure>;
}

/** Utilidad neta por mes: una barra por mes, en rojo si hubo pérdida. Solo con dos meses o más. */
function MonthBars({ items }: { items: Summary[] }) {
  const max = Math.max(1, ...items.map(i => i.utilidadNeta)); const min = Math.min(0, ...items.map(i => i.utilidadNeta));
  const W = 600, H = 180, top = 20, bottom = 26, band = W / items.length, bar = Math.min(48, band * 0.6);
  const y = (v: number) => top + (max - v) / (max - min) * (H - top - bottom);
  return <figure className="proj-waterfall"><svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Utilidad neta por mes">
    <line x1="0" x2={W} y1={y(0)} y2={y(0)} className="axis" />
    {items.map((m, i) => { const x = i * band + (band - bar) / 2; const y1 = Math.min(y(0), y(m.utilidadNeta)); const h = Math.max(2, Math.abs(y(0) - y(m.utilidadNeta)));
      return <g key={m.month} className={`step ${m.utilidadNeta < 0 ? 'neg' : 'total'}`}><title>{`${monthName(m.month)}: ${pesos(m.utilidadNeta)}`}</title>
        <rect x={x} y={y1} width={bar} height={h} rx="3" /><text className="label" x={x + bar / 2} y={H - 8} textAnchor="middle">{shortMonth(m.month)}</text></g>; })}
  </svg><figcaption>Utilidad neta por mes</figcaption></figure>;
}

async function download(path: string, name: string) {
  const response = await fetch(`/api${path}`, { credentials: 'same-origin', cache: 'no-store' });
  if (!response.ok) { if (response.status === 401) window.dispatchEvent(new Event('session-expired')); const body = await response.json().catch(() => ({})) as { message?: string }; throw new Error(body.message ?? 'No se pudo exportar.'); }
  const url = URL.createObjectURL(await response.blob()); const link = document.createElement('a'); link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Calculadora de proyecciones (fases 2 y 3): el mes real de cada sucursal, comparaciones y margen por producto (solo dueños). */
export function Projections({ me, goClassification, goCounts }: { me: Me; goClassification: () => void; goCounts: (branchId?: string) => void }) {
  const months = monthsUntilNow();
  const [tab, setTab] = useState<Tab>('month');
  const [branchId, setBranchId] = useState(me.branches[0]?.id ?? 'all'); const [month, setMonth] = useState(months[0]!);
  const [data, setData] = useState<Projection | null>(null); const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const [employees, setEmployees] = useState(''); const [reason, setReason] = useState(''); const [busy, setBusy] = useState(false);
  const [compare, setCompare] = useState<Compare | null>(null); const [history, setHistory] = useState<Summary[] | null>(null); const [margins, setMargins] = useState<Margins | null>(null);
  const [onlyBelow, setOnlyBelow] = useState(false); const [search, setSearch] = useState('');
  const load = async () => {
    setError('');
    const value = await api<Projection>(`/projections?branchId=${encodeURIComponent(branchId)}&month=${month}`);
    setData(value); setEmployees(branchId === 'all' ? '' : String(value.employeesByBranch[branchId] ?? ''));
  };
  // «El mes» y «Proyectar» muestran la misma consulta: al pasar de una a otra no se repite ni se pierde lo escrito.
  const shown = useRef('');
  useEffect(() => {
    setError(''); setNotice('');
    const wanted = tab === 'month' || tab === 'forecast' ? `${branchId}|${month}` : '', reload = wanted !== shown.current;
    shown.current = wanted;
    if (wanted && reload) { setData(null); void load().catch(e => { shown.current = ''; setError((e as Error).message); }); }
    if (tab === 'compare') { setCompare(null); void api<Compare>(`/projections/compare?month=${month}`).then(setCompare).catch(e => setError((e as Error).message)); }
    if (tab === 'history') { setHistory(null); void api<{ items: Summary[] }>(`/projections/history?branchId=${encodeURIComponent(branchId)}`).then(r => setHistory(r.items)).catch(e => setError((e as Error).message)); }
    if (tab === 'products') { setMargins(null); if (branchId !== 'all') void api<Margins>(`/projections/product-margins?branchId=${encodeURIComponent(branchId)}`).then(setMargins).catch(e => setError((e as Error).message)); }
  }, [tab, branchId, month]);
  async function run(action: () => Promise<void>, done: string) {
    setNotice(''); setError(''); setBusy(true);
    try { await action(); setNotice(done); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  const saveEmployees = () => run(async () => { await api('/projections/inputs', 'PUT', { branchId, month, employees: employees.trim() === '' ? null : Number(employees) }); await load(); }, 'Número de empleados guardado.');
  const closeMonth = () => run(async () => { setData(await api<Projection>('/projections/close', 'POST', { branchId, month })); }, `Mes cerrado. ${monthName(month)} queda fijo aunque luego se corrija una compra.`);
  const reopenMonth = () => run(async () => { setData(await api<Projection>('/projections/reopen', 'POST', { branchId, month, reason })); setReason(''); }, 'Mes reabierto. Las cifras vuelven a calcularse con los datos de hoy.');
  const exportXlsx = () => run(() => download(`/projections/export?branchId=${encodeURIComponent(branchId)}&month=${month}`, `nativos-proyecciones-${branchId}-${month}.xlsx`), 'Excel descargado.');

  const f = data?.calculator.fields; const r = data?.calculator.results; const p = data?.profitAndLoss;
  const branchName = branchId === 'all' ? 'Todas las sucursales' : me.branches.find(b => b.id === branchId)?.name ?? branchId;
  const close = branchId === 'all' ? null : data?.closes[branchId] ?? null;
  const tabs: [Tab, string][] = [['month', 'El mes'], ['forecast', 'Proyectar'], ['compare', 'Comparar sucursales'], ['history', 'Mes a mes'], ['products', 'Margen por producto']];
  const showBranch = tab !== 'compare'; const showMonth = tab === 'month' || tab === 'forecast' || tab === 'compare';
  const marginRows = (margins?.items ?? []).filter(i => (!onlyBelow || i.ok === false) && matchesSearch(`${i.name} ${i.category}`, search));
  return <div className="projections"><Heading eyebrow="PROYECCIONES" title="Proyecciones del mes">
    Ventas, gastos, compras e inventario reales de cada sucursal, listos para copiar a la calculadora de la franquicia.
  </Heading>
    <div className="proj-tabs" role="group" aria-label="Vista de proyecciones">{tabs.map(([id, label]) => <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}>{label}</button>)}</div>
    <section className="panel proj-filters">
      {showBranch && <label>Sucursal<select aria-label="Sucursal de la proyección" value={branchId} onChange={e => setBranchId(e.target.value)}>{me.branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}{me.branches.length > 1 && tab !== 'products' && <option value="all">Todas</option>}</select></label>}
      {showMonth && <label>Mes<select aria-label="Mes de análisis" value={month} onChange={e => setMonth(e.target.value)}>{months.map(m => <option key={m} value={m}>{monthName(m)}</option>)}</select></label>}
      {tab === 'month' && branchId !== 'all' && <div className="proj-employees"><label htmlFor="proj-employees">Número de empleados (escrito a mano)</label><div><input id="proj-employees" aria-label="Número de empleados" inputMode="numeric" pattern="[0-9]*" value={employees} disabled={!!close} onChange={e => setEmployees(e.target.value.replace(/[^0-9]/g, ''))} /><button type="button" className="secondary" disabled={busy || !!close} onClick={() => void saveEmployees()}>Guardar</button></div></div>}
      {tab === 'month' && data && <div className="proj-actions">
        <button type="button" className="secondary" disabled={busy} onClick={() => void exportXlsx()}>Exportar Excel</button>
        <button type="button" className="secondary" onClick={() => window.print()}>Imprimir o PDF</button>
        {branchId !== 'all' && data.canClose && !close && <button type="button" className="primary" disabled={busy} onClick={() => void closeMonth()}>Cerrar {monthName(month)}</button>}
      </div>}
    </section>
    {tab === 'products' && branchId === 'all' && <Notice>Elige una sucursal: el costo de cada receta depende del último precio de compra en su bodega.</Notice>}
    {error && <Notice error>{error}</Notice>}{notice && <Notice>{notice}</Notice>}

    {tab === 'month' && <>
      {!data && !error && <Notice>Calculando el mes…</Notice>}
      {data && f && r && p && <>
        {close && <div className="proj-closed" role="status"><div><strong>Mes cerrado</strong><span>Copia fija guardada el {dateTime(close.closedAt)} por {close.closedBy}. No cambia aunque luego se corrija una compra o una venta.</span></div>
          <details><summary>Reabrir el mes</summary><div className="proj-reopen"><label>Motivo<input value={reason} minLength={3} maxLength={500} onChange={e => setReason(e.target.value)} placeholder="Ej.: faltaba registrar el arriendo" /></label>
            <button type="button" className="secondary" disabled={busy || reason.trim().length < 3} onClick={() => void reopenMonth()}>Reabrir</button></div></details></div>}
        {branchId === 'all' && data.closed && <Notice>Las dos sucursales tienen este mes cerrado: las cifras son las copias fijas.</Notice>}
        {data.partial && <Notice>Mes en curso: cifras hasta hoy. El inventario final es el de este momento.</Notice>}
        {!data.partial && !data.closed && data.canClose && branchId !== 'all' && <Notice>Este mes ya terminó pero sigue abierto: las cifras cambian si se corrige algo. Ciérralo cuando lo hayas revisado.</Notice>}
        {(data.warnings.unclassifiedExpenses > 0 || data.warnings.unclassifiedPurchases > 0) && <Warning>Hay {pesos(data.warnings.unclassifiedExpenses)} en gastos y {pesos(data.warnings.unclassifiedPurchases)} en compras sin clasificar. Mientras tanto suman en "Otros gastos" y "Otros costos". <button type="button" className="text-button" onClick={goClassification}>Clasificar gastos y costos</button></Warning>}
        {data.warnings.negativeItems.length > 0 && <Warning>{data.warnings.negativeItems.length === 1 ? '1 artículo tiene existencias negativas y no suma' : `${data.warnings.negativeItems.length} artículos tienen existencias negativas y no suman`} al inventario: {someNames(data.warnings.negativeItems)}. Corrígelos con un conteo. <button type="button" className="text-button" onClick={() => goCounts(branchId === 'all' ? undefined : branchId)}>Ir a Conteos y ajustes</button></Warning>}
        {data.warnings.itemsWithoutCost.length > 0 && <Warning>{data.warnings.itemsWithoutCost.length === 1 ? '1 artículo con existencias no tiene costo y no suma' : `${data.warnings.itemsWithoutCost.length} artículos con existencias no tienen costo y no suman`} al inventario: {someNames(data.warnings.itemsWithoutCost)}. El costo sale de la primera compra que registres.</Warning>}

        <div className="proj-kpis" aria-label="Resumen del mes">
          <section className="proj-kpi"><span className="eyebrow">VENTAS</span><strong>{pesos(p.ventas)}</strong><small>{data.counts.sales} ventas · {pesos(p.promedioVentaDia)} por día{data.partial ? `, repartido en los ${data.days} días del mes` : ''}</small></section>
          <section className="proj-kpi"><span className="eyebrow">COSTO DE LO VENDIDO</span><strong>{pesos(p.costoVendido)}</strong><small>{percent(p.metrics.find(m => m.key === 'costoProduccion')?.value ?? 0)} de las ventas</small></section>
          <section className="proj-kpi"><span className="eyebrow">GASTOS</span><strong>{pesos(p.totalGastos)}</strong><small>{percent(p.ventas > 0 ? p.totalGastos / p.ventas * 100 : 0)} de las ventas</small></section>
          <section className="proj-kpi"><span className="eyebrow">UTILIDAD NETA</span><strong className={p.utilidadNeta < 0 ? 'negative' : ''}>{pesos(p.utilidadNeta)}</strong><small>Margen {percent(p.metrics.find(m => m.key === 'margenNeto')?.value ?? 0)}</small></section>
        </div>

        <section className="panel proj-panel" aria-labelledby="calc-title">
          <div className="proj-head"><h2 id="calc-title">Para la calculadora de la franquicia · {branchName} · {monthName(data.month)}</h2>
            <p className="small">Mismos campos y orden de la calculadora. Copiar pone solo el número, sin puntos ni comas. Todo sale del sistema salvo lo marcado "Escrito a mano".</p></div>
          <h3 className="proj-group">Ventas y equipo</h3>
          <ul className="proj-list">
            <FieldRow label="Ventas del mes" value={f.ventasMes} shown={pesos(f.ventasMes)} />
            <FieldRow label="Número de empleados" value={f.numEmpleados} shown={f.numEmpleados === null ? 'Escríbelo arriba' : String(f.numEmpleados)} manual />
          </ul>
          <h3 className="proj-group">Gastos operacionales <span>{pesos(r.gastosOp)}</span></h3>
          <ul className="proj-list">{f.gastos.filter(g => g.operational).map(g => <FieldRow key={g.key} label={g.label} value={g.value} shown={pesos(g.value)} />)}</ul>
          <h3 className="proj-group">Gastos no operacionales <span>{pesos(r.gastosNoOp)}</span></h3>
          <ul className="proj-list">{f.gastos.filter(g => !g.operational).map(g => <FieldRow key={g.key} label={g.label} value={g.value} shown={pesos(g.value)} />)}</ul>
          <h3 className="proj-group">Costos <span>{pesos(r.totalCostos)}</span></h3>
          <ul className="proj-list">{f.costos.map(c => <FieldRow key={c.key} label={c.label} value={c.value} shown={pesos(c.value)} />)}</ul>
          <h3 className="proj-group">Inventario</h3>
          <ul className="proj-list">
            <FieldRow label="Inventario" value={f.inventario} shown={pesos(f.inventario)} note="Valor al cierre del mes" />
            <FieldRow label="Días objetivo inventario" value={f.diasObjetivoInventario} shown={String(f.diasObjetivoInventario)} copy={false} />
          </ul>
          <h3 className="proj-group">Lo que mostrará la calculadora</h3>
          <dl className="proj-results">
            <div><dt>Total gastos</dt><dd>{pesos(r.totalGastos)}</dd></div>
            <div><dt>Total costos</dt><dd>{pesos(r.totalCostos)}<small>{percent(r.pctCostos)} de las ventas</small></dd></div>
            <div><dt>Utilidad bruta</dt><dd>{pesos(r.utilidadBruta)}<small>La calculadora le suma el inventario</small></dd></div>
            <div><dt>Utilidad operacional</dt><dd>{pesos(r.utilidadOperacional)}</dd></div>
            <div><dt>Utilidad neta</dt><dd>{pesos(r.utilidadNeta)}</dd></div>
            <div><dt>Utilidad neta − inventario</dt><dd>{pesos(r.utilidadNetaMenosInv)}<small>{percent(r.ratioUtilInvVentas)} de las ventas</small></dd></div>
          </dl>
        </section>

        <section className="panel proj-panel" aria-labelledby="pnl-title">
          <div className="proj-head"><h2 id="pnl-title">Tu estado de resultados · {branchName} · {monthName(data.month)}</h2>
            <p className="small">{data.counts.sales} ventas y {data.counts.refunds} devoluciones. Ventas sin propinas y con domicilios. Costo de lo vendido = inventario inicial + compras − inventario final.</p></div>
          <Waterfall p={p} />
          <ul className="proj-statement">
            <StatementRow label="Ventas" value={pesos(p.ventas)} kind="total" />
            <StatementRow label={data.inventoryStartFromClose ? 'Inventario inicial (cierre del mes anterior)' : 'Inventario inicial'} value={pesos(p.inventarioInicial)} />
            <StatementRow label="+ Compras del mes" value={pesos(p.compras)} />
            <StatementRow label="− Inventario final" value={pesos(p.inventarioFinal)} />
            <StatementRow label="= Costo de lo vendido" value={pesos(p.costoVendido)} kind="minus" />
            <StatementRow label="Utilidad bruta" value={pesos(p.utilidadBruta)} kind="total" />
            <StatementRow label="− Gastos operacionales" value={pesos(p.gastosOp)} kind="minus" />
            <StatementRow label="Utilidad operacional" value={pesos(p.utilidadOperacional)} kind="total" />
            <StatementRow label="− Gastos no operacionales" value={pesos(p.gastosNoOp)} kind="minus" />
            <StatementRow label="Utilidad neta" value={pesos(p.utilidadNeta)} kind="total" />
            <StatementRow label={`Inventario sugerido (${f.diasObjetivoInventario} días de venta)`} value={pesos(p.inventarioSugerido)} kind="note" />
          </ul>
          <h3 className="proj-group">Metas sobre las ventas</h3><MetricRows items={p.metrics} />
          <h3 className="proj-group">Participación dentro de las compras</h3><MetricRows items={p.costShare} />
        </section>
      </>}
    </>}

    {tab === 'forecast' && <>
      {!data && !error && <Notice>Calculando la proyección…</Notice>}
      {data && <ProjectionForecast key={`${branchId}-${data.month}`} base={data.forecast.input} partial={data.partial} monthLabel={monthName(data.month)} branchName={branchName} />}
    </>}

    {tab === 'compare' && <section className="panel proj-panel" aria-labelledby="compare-title">
      <div className="proj-head"><h2 id="compare-title">Sucursales lado a lado · {monthName(month)}</h2><p className="small">Cada sucursal con sus propias metas de la franquicia (las mismas para todas).</p></div>
      {!compare ? <p className="proj-empty">Calculando…</p> : <div className="table-wrap"><table className="proj-compare">
        <thead><tr><th>Concepto</th>{compare.branches.map(b => <th key={b.branchId} className="numeric">{b.name}{b.closed ? ' · cerrado' : ''}</th>)}<th className="numeric">Total</th></tr></thead>
        <tbody>{([
          ['Ventas', (x: Compare['total']) => pesos(x.ventas)],
          ['Costo de lo vendido', (x: Compare['total']) => pesos(x.costoVendido)],
          ['Costo de producción', (x: Compare['total']) => percent(x.costoProduccion)],
          ['Gastos operacionales', (x: Compare['total']) => pesos(x.profitAndLoss.gastosOp)],
          ['Gastos no operacionales', (x: Compare['total']) => pesos(x.profitAndLoss.gastosNoOp)],
          ['Utilidad neta', (x: Compare['total']) => pesos(x.utilidadNeta)],
          ['Margen neto', (x: Compare['total']) => percent(x.margenNeto)],
          ['Arriendo', (x: Compare['total']) => percent(x.profitAndLoss.metrics.find(m => m.key === 'arriendo')!.value)],
          ['Nómina', (x: Compare['total']) => percent(x.profitAndLoss.metrics.find(m => m.key === 'nomina')!.value)],
          ['Servicios', (x: Compare['total']) => percent(x.profitAndLoss.metrics.find(m => m.key === 'servicios')!.value)],
          ['Inventario final', (x: Compare['total']) => pesos(x.inventarioFinal)],
          ['Empleados', (x: Compare['total']) => x.employees === null ? '—' : String(x.employees)],
        ] as const).map(([label, get]) => <tr key={label} className={label === 'Utilidad neta' || label === 'Ventas' ? 'strong' : ''}><td>{label}</td>{compare.branches.map(b => <td key={b.branchId} className="numeric">{get(b)}</td>)}<td className="numeric">{get(compare.total)}</td></tr>)}</tbody>
      </table></div>}
    </section>}

    {tab === 'history' && <section className="panel proj-panel" aria-labelledby="history-title">
      <div className="proj-head"><h2 id="history-title">Mes a mes · {branchName}</h2><p className="small">Hasta 12 meses, desde diciembre de 2026. Los meses cerrados muestran su copia fija.</p></div>
      {!history ? <p className="proj-empty">Calculando…</p> : <>
        {history.length > 1 ? <MonthBars items={history} /> : <p className="proj-empty">La gráfica aparece cuando haya dos meses o más.</p>}
        <div className="table-wrap"><table className="proj-compare">
          <thead><tr><th>Mes</th><th className="numeric">Ventas</th><th className="numeric">Costo</th><th className="numeric">Gastos</th><th className="numeric">Utilidad neta</th><th className="numeric">Margen</th><th>Estado</th></tr></thead>
          <tbody>{[...history].reverse().map(m => <tr key={m.month}><td title={monthName(m.month)}>{shortMonth(m.month)}</td><td className="numeric">{pesos(m.ventas)}</td><td className="numeric">{pesos(m.costoVendido)}</td><td className="numeric">{pesos(m.totalGastos)}</td>
            <td className={`numeric${m.utilidadNeta < 0 ? ' negative' : ''}`}>{pesos(m.utilidadNeta)}</td><td className="numeric">{percent(m.margenNeto)}</td><td>{m.closed ? 'Cerrado' : m.partial ? 'En curso' : 'Abierto'}</td></tr>)}</tbody>
        </table></div>
      </>}
    </section>}

    {tab === 'products' && branchId !== 'all' && <section className="panel proj-panel" aria-labelledby="margin-title">
      <div className="proj-head"><h2 id="margin-title">Margen por producto · {branchName}</h2>
        <p className="small">Como la calculadora "Costos Producto": precio contra el costo de la receta activa al último precio de compra. Meta: margen bruto de {margins?.goal ?? 65} % o más.</p></div>
      {!margins ? <p className="proj-empty">Calculando…</p> : <>
        <div className="proj-margin-tools">
          <span className="small">{margins.items.length} productos · {margins.items.filter(i => i.ok === false).length} bajo la meta · {margins.items.filter(i => i.cost === null).length} sin costo completo</span>
          <label className="check"><input type="checkbox" checked={onlyBelow} onChange={e => setOnlyBelow(e.target.checked)} /> Solo bajo la meta</label>
          <input type="search" aria-label="Buscar producto" placeholder="Buscar producto" value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <ul className="proj-metrics proj-margins">{marginRows.map(i => <li key={i.productId}>
          <span className="proj-label">{i.name}<small>{i.cost === null ? `Falta costo: ${i.missing.slice(0, 3).join(', ')}${i.missing.length > 3 ? '…' : ''}` : `Precio ${pesos(i.price)} · costo ${pesos(i.cost)}`}</small></span>
          <span className="proj-meter" aria-hidden="true">{i.margin !== null && <span className={`fill ${i.ok ? 'ok' : 'bad'}`} style={{ width: `${Math.max(0, Math.min(100, i.margin))}%` }} />}<span className="goal" style={{ left: `${margins.goal}%` }} /></span>
          <strong className="proj-value">{i.margin === null ? '—' : percent(i.margin)}</strong>
          {i.ok === null ? <span className="proj-pill none">Sin costo</span> : <span className={`proj-pill ${i.ok ? 'ok' : 'bad'}`}>{i.ok ? 'Cumple' : 'No cumple'}</span>}
        </li>)}{!marginRows.length && <li className="proj-empty">No hay productos con ese filtro.</li>}</ul>
      </>}
    </section>}
  </div>;
}
