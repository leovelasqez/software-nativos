import { useEffect, useState } from 'react';
import './classification.css';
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
  if (value === null) return <span className="small">Falta</span>;
  return <button type="button" className="text-button" aria-label={`Copiar ${label}`} onClick={async () => { try { await navigator.clipboard.writeText(String(value)); setDone(true); setTimeout(() => setDone(false), 1500); } catch { /* el portapapeles puede estar bloqueado */ } }}>{done ? 'Copiado' : 'Copiar'}</button>;
}

function MetricRows({ items }: { items: Metric[] }) {
  return <table className="stack"><thead><tr><th>Métrica</th><th>Valor</th><th>Meta</th><th>Estado</th></tr></thead><tbody>
    {items.map(m => <tr key={m.key}><td>{m.label}</td><td>{percent(m.value)}</td><td>{m.comparison === 'lt' ? 'menor a' : 'mayor a'} {m.target} %</td><td><span className={`status ${m.ok ? '' : 'inactive'}`}>{m.ok ? 'Cumple' : 'No cumple'}</span></td></tr>)}
  </tbody></table>;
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
  return <><Heading eyebrow="PROYECCIONES" title="Proyecciones del mes">
    Ventas, gastos, compras e inventario reales de cada sucursal. Arriba, los campos para copiar a la calculadora de la franquicia; abajo, tu estado de resultados con el costo de lo vendido.
  </Heading>
    <section className="panel"><div className="panel-toolbar">
      <label>Sucursal<select aria-label="Sucursal de la proyección" value={branchId} onChange={e => setBranchId(e.target.value)}>{me.branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}{me.branches.length > 1 && <option value="all">Todas</option>}</select></label>
      <label>Mes<select aria-label="Mes de análisis" value={month} onChange={e => setMonth(e.target.value)}>{months.map(m => <option key={m} value={m}>{monthName(m)}</option>)}</select></label>
      {branchId !== 'all' && <label>Número de empleados<span className="inline-field"><input aria-label="Número de empleados" inputMode="numeric" pattern="[0-9]*" value={employees} onChange={e => setEmployees(e.target.value.replace(/[^0-9]/g, ''))} /><button type="button" className="secondary" onClick={() => void saveEmployees()}>Guardar</button></span></label>}
    </div></section>
    {error && <Notice error>{error}</Notice>}{notice && <Notice>{notice}</Notice>}
    {!data && !error && <Notice>Calculando el mes…</Notice>}
    {data && f && r && p && <>
      {data.partial && <Notice>Mes en curso: cifras hasta hoy. El inventario final es el de este momento.</Notice>}
      {(data.warnings.unclassifiedExpenses > 0 || data.warnings.unclassifiedPurchases > 0) && <Notice error>Hay {pesos(data.warnings.unclassifiedExpenses)} en gastos y {pesos(data.warnings.unclassifiedPurchases)} en compras sin clasificar. Mientras tanto suman en "Otros gastos" y "Otros costos". Clasifícalos en Clasificar gastos y costos.</Notice>}
      {data.warnings.negativeItems.length > 0 && <Notice error>{data.warnings.negativeItems.length} artículos tienen existencias negativas y no suman al inventario: {data.warnings.negativeItems.slice(0, 8).join(', ')}{data.warnings.negativeItems.length > 8 ? '…' : ''}. Corrígelos con un conteo.</Notice>}
      {data.warnings.itemsWithoutCost.length > 0 && <Notice error>{data.warnings.itemsWithoutCost.length} artículos con existencias no tienen costo y no suman al inventario: {data.warnings.itemsWithoutCost.slice(0, 8).join(', ')}{data.warnings.itemsWithoutCost.length > 8 ? '…' : ''}.</Notice>}

      <section className="panel" aria-labelledby="calc-title"><h2 id="calc-title">Para la calculadora de la franquicia · {branchName} · {monthName(data.month)}</h2>
        <p className="small">Mismos campos y orden de la calculadora. Los valores ya van sin puntos ni comas al copiarlos. Costos = compras del mes por tipo; Inventario = valor al cierre.</p>
        <table className="stack"><thead><tr><th>Campo</th><th>Valor</th><th></th></tr></thead><tbody>
          <tr><td>Mes de análisis</td><td>{monthName(data.month)}</td><td></td></tr>
          <tr><td>Ventas del mes</td><td>{pesos(f.ventasMes)}</td><td><CopyValue value={f.ventasMes} label="Ventas del mes" /></td></tr>
          <tr><td>Número de empleados</td><td>{f.numEmpleados ?? 'Falta escribirlo arriba'}</td><td><CopyValue value={f.numEmpleados} label="Número de empleados" /></td></tr>
          {f.gastos.map(g => <tr key={g.key}><td>{g.label}{g.operational ? '' : ' (no operacional)'}</td><td>{pesos(g.value)}</td><td><CopyValue value={g.value} label={g.label} /></td></tr>)}
          {f.costos.map(c => <tr key={c.key}><td>Costo: {c.label}</td><td>{pesos(c.value)}</td><td><CopyValue value={c.value} label={c.label} /></td></tr>)}
          <tr><td>Inventario</td><td>{pesos(f.inventario)}</td><td><CopyValue value={f.inventario} label="Inventario" /></td></tr>
          <tr><td>Días objetivo inventario</td><td>{f.diasObjetivoInventario}</td><td></td></tr>
        </tbody></table>
        <h3>Lo que mostrará la calculadora</h3>
        <dl className="purchase-total">
          <div><dt>Total gastos</dt><dd>{pesos(r.totalGastos)}</dd></div>
          <div><dt>Total costos</dt><dd>{pesos(r.totalCostos)} ({percent(r.pctCostos)})</dd></div>
          <div><dt>Utilidad bruta (suma el inventario)</dt><dd>{pesos(r.utilidadBruta)}</dd></div>
          <div><dt>Utilidad operacional</dt><dd>{pesos(r.utilidadOperacional)}</dd></div>
          <div><dt>Utilidad neta</dt><dd>{pesos(r.utilidadNeta)}</dd></div>
          <div><dt>Utilidad neta − inventario</dt><dd>{pesos(r.utilidadNetaMenosInv)} ({percent(r.ratioUtilInvVentas)})</dd></div>
        </dl>
      </section>

      <section className="panel" aria-labelledby="pnl-title"><h2 id="pnl-title">Tu estado de resultados · {branchName} · {monthName(data.month)}</h2>
        <p className="small">{data.counts.sales} ventas y {data.counts.refunds} devoluciones. Ventas sin propinas y con domicilios. Costo de lo vendido = inventario inicial + compras − inventario final.</p>
        <table className="stack"><thead><tr><th>Concepto</th><th>Valor</th></tr></thead><tbody>
          <tr><td>Ventas</td><td>{pesos(p.ventas)}</td></tr>
          <tr><td>Promedio de ventas por día ({data.days} días)</td><td>{pesos(p.promedioVentaDia)}</td></tr>
          <tr><td>Inventario inicial</td><td>{pesos(p.inventarioInicial)}</td></tr>
          <tr><td>+ Compras del mes</td><td>{pesos(p.compras)}</td></tr>
          <tr><td>− Inventario final</td><td>{pesos(p.inventarioFinal)}</td></tr>
          <tr><td><strong>= Costo de lo vendido</strong></td><td><strong>{pesos(p.costoVendido)}</strong></td></tr>
          <tr><td><strong>Utilidad bruta</strong></td><td><strong>{pesos(p.utilidadBruta)}</strong></td></tr>
          <tr><td>− Gastos operacionales</td><td>{pesos(p.gastosOp)}</td></tr>
          <tr><td><strong>Utilidad operacional</strong></td><td><strong>{pesos(p.utilidadOperacional)}</strong></td></tr>
          <tr><td>− Gastos no operacionales</td><td>{pesos(p.gastosNoOp)}</td></tr>
          <tr><td><strong>Utilidad neta</strong></td><td><strong>{pesos(p.utilidadNeta)}</strong></td></tr>
          <tr><td>Inventario sugerido (7 días de venta)</td><td>{pesos(p.inventarioSugerido)}</td></tr>
        </tbody></table>
        <h3>Métricas sobre ventas</h3><MetricRows items={p.metrics} />
        <h3>Participación dentro de las compras</h3><MetricRows items={p.costShare} />
      </section>
    </>}
  </>;
}
