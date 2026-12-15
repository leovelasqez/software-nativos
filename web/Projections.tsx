import { useEffect, useState } from 'react';
import './projections.css';
import { api } from './api.ts';
import type { Me } from './api.ts';
import { Heading, Notice } from './components.tsx';
import type { Metric } from '../src/projections.ts';

type Field = { key: string; label: string; value: number };
type Projection = {
  month: string; partial: boolean; days: number; asOf: string; employees: number | null; employeesByBranch: Record<string, number | null>;
  counts: { sales: number; refunds: number };
  calculator: {
    fields: { ventasMes: number; numEmpleados: number | null; gastos: (Field & { operational: boolean })[]; costos: Field[]; inventario: number; diasObjetivoInventario: number };
    results: Record<'promedioVentaDia' | 'totalGastos' | 'gastosOp' | 'gastosNoOp' | 'totalCostos' | 'pctCostos' | 'inventarioSugerido' | 'utilidadBruta' | 'utilidadOperacional' | 'utilidadNeta' | 'utilidadNetaMenosInv' | 'ratioUtilInvVentas' | 'margenNeto' | 'margenOperacional', number>;
  };
  profitAndLoss: Record<'ventas' | 'promedioVentaDia' | 'inventarioInicial' | 'compras' | 'inventarioFinal' | 'costoVendido' | 'utilidadBruta' | 'gastosOp' | 'gastosNoOp' | 'totalGastos' | 'utilidadOperacional' | 'utilidadNeta' | 'inventarioSugerido', number> & { metrics: Metric[]; costShare: Metric[] };
  warnings: { unclassifiedExpenses: number; unclassifiedPurchases: number; negativeItems: string[]; itemsWithoutCost: string[] };
};

const FIRST_MONTH = '2026-12';
const pesos = (value: number) => new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(Math.round(value));
const percent = (value: number) => `${value.toFixed(1)} %`;
const monthName = (month: string) => new Intl.DateTimeFormat('es-CO', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month}-01T12:00:00Z`));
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
function FieldRow({ label, value, shown, copy = true, note }: { label: string; value: number | null; shown: string; copy?: boolean; note?: string }) {
  return <li className="proj-row"><span className="proj-label">{label}{note && <small>{note}</small>}</span><span className={`proj-value${value === 0 ? ' zero' : ''}`}>{shown}</span>
    <span className="proj-action">{copy && <CopyValue value={value} label={label} />}</span></li>;
}

function StatementRow({ label, value, kind = 'line' }: { label: string; value: string; kind?: 'line' | 'minus' | 'total' | 'note' }) {
  return <li className={`proj-line ${kind}`}><span>{label}</span><strong>{value}</strong></li>;
}

function MetricRows({ items }: { items: Metric[] }) {
  return <ul className="proj-metrics">
    {items.map(m => <li key={m.key}><span className="proj-label">{m.label}<small>Meta: {m.comparison === 'lt' ? 'menor a' : 'mayor a'} {m.target} %</small></span>
      <strong className="proj-value">{percent(m.value)}</strong><span className={`proj-pill ${m.ok ? 'ok' : 'bad'}`}>{m.ok ? 'Cumple' : 'No cumple'}</span></li>)}
  </ul>;
}

/** Fase 2 de la calculadora de proyecciones: el mes real de cada sucursal (solo dueños). */
export function Projections({ me }: { me: Me }) {
  const months = monthsUntilNow();
  const [branchId, setBranchId] = useState(me.branches[0]?.id ?? 'all'); const [month, setMonth] = useState(months[0]!);
  const [data, setData] = useState<Projection | null>(null); const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const [employees, setEmployees] = useState('');
  const load = async () => {
    setError('');
    const value = await api<Projection>(`/projections?branchId=${encodeURIComponent(branchId)}&month=${month}`);
    setData(value); setEmployees(branchId === 'all' ? '' : String(value.employeesByBranch[branchId] ?? ''));
  };
  useEffect(() => { setData(null); void load().catch(e => setError((e as Error).message)); }, [branchId, month]);
  async function saveEmployees() {
    setNotice(''); setError('');
    try { await api('/projections/inputs', 'PUT', { branchId, month, employees: employees.trim() === '' ? null : Number(employees) }); await load(); setNotice('Número de empleados guardado.'); }
    catch (e) { setError((e as Error).message); }
  }
  const f = data?.calculator.fields; const r = data?.calculator.results; const p = data?.profitAndLoss;
  const branchName = branchId === 'all' ? 'Todas las sucursales' : me.branches.find(b => b.id === branchId)?.name ?? branchId;
  const totalGastos = r ? r.totalGastos : 0;
  return <div className="projections"><Heading eyebrow="PROYECCIONES" title="Proyecciones del mes">
    Ventas, gastos, compras e inventario reales de cada sucursal, listos para copiar a la calculadora de la franquicia.
  </Heading>
    <section className="panel proj-filters">
      <label>Sucursal<select aria-label="Sucursal de la proyección" value={branchId} onChange={e => setBranchId(e.target.value)}>{me.branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}{me.branches.length > 1 && <option value="all">Todas</option>}</select></label>
      <label>Mes<select aria-label="Mes de análisis" value={month} onChange={e => setMonth(e.target.value)}>{months.map(m => <option key={m} value={m}>{monthName(m)}</option>)}</select></label>
      {branchId !== 'all' && <div className="proj-employees"><label htmlFor="proj-employees">Número de empleados</label><div><input id="proj-employees" aria-label="Número de empleados" inputMode="numeric" pattern="[0-9]*" value={employees} onChange={e => setEmployees(e.target.value.replace(/[^0-9]/g, ''))} /><button type="button" className="secondary" onClick={() => void saveEmployees()}>Guardar</button></div></div>}
    </section>
    {error && <Notice error>{error}</Notice>}{notice && <Notice>{notice}</Notice>}
    {!data && !error && <Notice>Calculando el mes…</Notice>}
    {data && f && r && p && <>
      {data.partial && <Notice>Mes en curso: cifras hasta hoy. El inventario final es el de este momento.</Notice>}
      {(data.warnings.unclassifiedExpenses > 0 || data.warnings.unclassifiedPurchases > 0) && <Notice error>Hay {pesos(data.warnings.unclassifiedExpenses)} en gastos y {pesos(data.warnings.unclassifiedPurchases)} en compras sin clasificar. Mientras tanto suman en "Otros gastos" y "Otros costos". Clasifícalos en Clasificar gastos y costos.</Notice>}
      {data.warnings.negativeItems.length > 0 && <Notice error>{data.warnings.negativeItems.length} artículos tienen existencias negativas y no suman al inventario: {data.warnings.negativeItems.slice(0, 8).join(', ')}{data.warnings.negativeItems.length > 8 ? '…' : ''}. Corrígelos con un conteo.</Notice>}
      {data.warnings.itemsWithoutCost.length > 0 && <Notice error>{data.warnings.itemsWithoutCost.length} artículos con existencias no tienen costo y no suman al inventario: {data.warnings.itemsWithoutCost.slice(0, 8).join(', ')}{data.warnings.itemsWithoutCost.length > 8 ? '…' : ''}.</Notice>}

      <div className="proj-kpis" aria-label="Resumen del mes">
        <section className="proj-kpi"><span className="eyebrow">VENTAS</span><strong>{pesos(p.ventas)}</strong><small>{pesos(p.promedioVentaDia)} por día · {data.counts.sales} ventas</small></section>
        <section className="proj-kpi"><span className="eyebrow">COSTO DE LO VENDIDO</span><strong>{pesos(p.costoVendido)}</strong><small>{percent(p.metrics.find(m => m.key === 'costoProduccion')?.value ?? 0)} de las ventas</small></section>
        <section className="proj-kpi"><span className="eyebrow">GASTOS</span><strong>{pesos(p.totalGastos)}</strong><small>{percent(p.ventas > 0 ? p.totalGastos / p.ventas * 100 : 0)} de las ventas</small></section>
        <section className="proj-kpi"><span className="eyebrow">UTILIDAD NETA</span><strong className={p.utilidadNeta < 0 ? 'negative' : ''}>{pesos(p.utilidadNeta)}</strong><small>Margen {percent(p.metrics.find(m => m.key === 'margenNeto')?.value ?? 0)}</small></section>
      </div>

      <section className="panel proj-panel" aria-labelledby="calc-title">
        <div className="proj-head"><h2 id="calc-title">Para la calculadora de la franquicia · {branchName} · {monthName(data.month)}</h2>
          <p className="small">Mismos campos y orden de la calculadora. Copiar pone solo el número, sin puntos ni comas.</p></div>
        <h3 className="proj-group">Ventas y equipo</h3>
        <ul className="proj-list">
          <FieldRow label="Ventas del mes" value={f.ventasMes} shown={pesos(f.ventasMes)} />
          <FieldRow label="Número de empleados" value={f.numEmpleados} shown={f.numEmpleados === null ? 'Escríbelo arriba' : String(f.numEmpleados)} />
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
          <div><dt>Total gastos</dt><dd>{pesos(totalGastos)}</dd></div>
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
        <ul className="proj-statement">
          <StatementRow label="Ventas" value={pesos(p.ventas)} kind="total" />
          <StatementRow label="Inventario inicial" value={pesos(p.inventarioInicial)} />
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
  </div>;
}
