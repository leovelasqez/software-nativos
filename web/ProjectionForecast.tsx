import { useMemo, useState } from 'react';
import { formatCopInput } from './pos-ui.ts';
import { Notice } from './components.tsx';
import { forecastMonth } from '../src/projections.ts';
import type { Forecast, ForecastInput, Metric } from '../src/projections.ts';

// Fase 4 (Leo, 16-12-2026): "si sigue así, cierras el mes con…" y escenarios que no se guardan.
export type ForecastBase = ForecastInput & { costRateSource: 'closed' | 'month'; referenceMonths: string[] };

const pesos = (value: number) => new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(Math.round(value));
const percent = (value: number) => `${value.toFixed(1)} %`;
const signed = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${pesos(Math.abs(value))}`;
const shortMonth = (month: string) => new Intl.DateTimeFormat('es-CO', { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month}-01T12:00:00Z`));
const digits = (text: string) => text.replace(/\D/g, '');
const SCENARIO_EXPENSES = [['arriendo', 'Arriendo más administración'], ['nomina', 'Nómina']] as const;

function Metrics({ items }: { items: Metric[] }) {
  return <ul className="proj-metrics">{items.map(m => <li key={m.key} className={m.ok ? 'ok' : 'bad'}>
    <span className="proj-label">{m.label}<small>Meta {m.comparison === 'lt' ? 'menor a' : 'mayor a'} {m.target} %</small></span>
    <span className="proj-meter" aria-hidden="true"><span className={`fill ${m.ok ? 'ok' : 'bad'}`} style={{ width: `${Math.max(0, Math.min(100, m.value))}%` }} /><span className="goal" style={{ left: `${m.target}%` }} /></span>
    <strong className="proj-value">{percent(m.value)}</strong>
    <span className={`proj-pill ${m.ok ? 'ok' : 'bad'}`}>{m.ok ? 'Cumple' : 'No cumple'}</span>
  </li>)}</ul>;
}

export function ProjectionForecast({ base, partial, monthLabel, branchName }: { base: ForecastBase; partial: boolean; monthLabel: string; branchName: string }) {
  const [salesChange, setSalesChange] = useState(0);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const projection = useMemo(() => forecastMonth(base), [base]);
  const overrides = Object.fromEntries(Object.entries(amounts).filter(([, v]) => digits(v) !== '').map(([k, v]) => [k, Number(digits(v))]));
  const scenario: Forecast = useMemo(() => forecastMonth(base, { salesChange, expenses: overrides }), [base, salesChange, JSON.stringify(overrides)]);
  const changed = salesChange !== 0 || Object.keys(overrides).length > 0;
  const missing = projection.expenses.filter(e => e.missing);
  const reference = base.referenceMonths.length ? base.referenceMonths.map(shortMonth).join(', ') : '';
  const rows: [string, (f: Forecast) => number, 'money' | 'percent'][] = [
    ['Ventas', f => f.ventas, 'money'], ['Costo de lo vendido', f => f.costoVendido, 'money'], ['Gastos operacionales', f => f.gastosOp, 'money'],
    ['Gastos no operacionales', f => f.gastosNoOp, 'money'], ['Utilidad neta', f => f.utilidadNeta, 'money'],
    ['Margen neto', f => f.metrics.find(m => m.key === 'margenNeto')!.value, 'percent'],
  ];
  return <>
    <section className="panel proj-panel" aria-labelledby="forecast-title">
      <div className="proj-head"><h2 id="forecast-title">{partial ? `Si sigue así, cierras ${monthLabel} con…` : `Base del escenario: ${monthLabel} real`} · {branchName}</h2>
        <p className="small">{partial
          ? `Ventas al ritmo de los ${base.completedDays} días terminados (${pesos(base.completedDays > 0 ? base.salesCompleted / base.completedDays : 0)} por día) por los ${base.days} días del mes. Gastos fijos completos y los demás al ritmo de los ${base.elapsedDays} días que van.`
          : 'Este mes ya terminó: la proyección es lo que pasó. Úsalo para ver qué habría cambiado con otro escenario.'}</p></div>
      {partial && (base.costRateSource === 'month' || !base.fixedReference) && <Notice>{base.costRateSource === 'month' ? `Aún no hay meses cerrados con ventas: el costo usa el ${percent(base.costRate)} de lo que va del mes. ` : ''}{!base.fixedReference ? 'Sin meses cerrados, los gastos fijos (arriendo, nómina, servicios, contador, plataformas y crédito) son solo lo registrado hasta hoy. ' : ''}Cuando cierres meses, se usa su promedio.</Notice>}
      {partial && missing.length > 0 && <Notice error>Aún no hay registro este mes de: {missing.map(e => e.label).join(', ')}.{base.fixedReference ? ' Se proyectan con el promedio de los meses cerrados.' : ' Escríbelos en el escenario para verlos en la utilidad.'}</Notice>}
      <div className="proj-kpis" aria-label="Proyección del mes">
        <section className="proj-kpi"><span className="eyebrow">VENTAS</span><strong>{pesos(projection.ventas)}</strong><small>{partial ? `Van ${pesos(base.sales)}` : `${pesos(projection.promedioVentaDia)} por día`}</small></section>
        <section className="proj-kpi"><span className="eyebrow">COSTO DE LO VENDIDO</span><strong>{pesos(projection.costoVendido)}</strong><small>{percent(base.costRate)} {base.costRateSource === 'closed' ? `(promedio ${reference})` : partial ? '(lo que va del mes)' : 'de las ventas'}</small></section>
        <section className="proj-kpi"><span className="eyebrow">GASTOS</span><strong>{pesos(projection.totalGastos)}</strong><small>{percent(projection.ventas > 0 ? projection.totalGastos / projection.ventas * 100 : 0)} de las ventas</small></section>
        <section className="proj-kpi"><span className="eyebrow">UTILIDAD NETA</span><strong className={projection.utilidadNeta < 0 ? 'negative' : ''}>{pesos(projection.utilidadNeta)}</strong><small>Margen {percent(projection.metrics.find(m => m.key === 'margenNeto')!.value)}</small></section>
      </div>
      {partial && <><h3 className="proj-group">Gastos: lo que va y cómo se proyecta</h3>
        <div className="table-wrap"><table className="proj-compare proj-forecast-expenses">
          <thead><tr><th>Gasto</th><th className="proj-how-col">Cómo</th><th className="numeric">Va</th><th className="numeric">Proyectado</th></tr></thead>
          <tbody>{projection.expenses.filter(e => e.toDate > 0 || e.projected > 0 || e.fixed).map(e => <tr key={e.key}><td>{e.label}<small className="proj-how">{e.fixed ? 'Fijo: mes completo' : 'Al ritmo de los días'}</small></td>
            <td className="proj-how-col"><span className={`proj-tag${e.fixed ? '' : ' soft'}`}>{e.fixed ? 'Fijo: mes completo' : 'Al ritmo de los días'}</span></td>
            <td className="numeric">{pesos(e.toDate)}</td><td className="numeric">{pesos(e.projected)}</td></tr>)}</tbody>
        </table></div></>}
      <h3 className="proj-group">Metas con la proyección</h3><Metrics items={projection.metrics} />
    </section>

    <section className="panel proj-panel" aria-labelledby="scenario-title">
      <div className="proj-head"><h2 id="scenario-title">Escenarios: ¿y si…?</h2>
        <p className="small">Mueve las ventas, el arriendo o la nómina y mira el efecto en la utilidad. No se guarda nada.</p></div>
      <div className="proj-scenario">
        <label className="proj-slider"><span>Ventas <strong>{salesChange > 0 ? '+' : ''}{salesChange} %</strong></span>
          <input type="range" min={-50} max={50} step={5} value={salesChange} aria-label="Cambio en ventas (%)" onChange={e => setSalesChange(Number(e.target.value))} />
          <small>{pesos(scenario.ventas)} en el mes</small></label>
        {SCENARIO_EXPENSES.map(([key, label]) => { const e = projection.expenses.find(x => x.key === key)!; return <label key={key}><span>{label} (COP)</span>
          <input inputMode="numeric" aria-label={`${label} del escenario`} placeholder={formatCopInput(String(Math.round(e.projected)))} value={amounts[key] ?? ''}
            onChange={ev => setAmounts(a => ({ ...a, [key]: formatCopInput(digits(ev.target.value)) }))} />
          <small>Proyección: {pesos(e.projected)}</small></label>; })}
        <button type="button" className="secondary" disabled={!changed} onClick={() => { setSalesChange(0); setAmounts({}); }}>Restablecer</button>
      </div>
      <div className="table-wrap"><table className="proj-compare proj-scenario-table" aria-label="Proyección contra escenario">
        <thead><tr><th>Concepto</th><th className="numeric proj-base-col">Proyección</th><th className="numeric">Escenario</th><th className="numeric">Diferencia</th></tr></thead>
        <tbody>{rows.map(([label, get, kind]) => { const a = get(projection), b = get(scenario), d = b - a; return <tr key={label} className={label === 'Utilidad neta' ? 'strong' : ''}><td>{label}</td>
          <td className="numeric proj-base-col">{kind === 'money' ? pesos(a) : percent(a)}</td><td className={`numeric${label === 'Utilidad neta' && b < 0 ? ' negative' : ''}`}>{kind === 'money' ? pesos(b) : percent(b)}</td>
          <td className={`numeric${Math.round(d) === 0 ? '' : d > 0 === (label !== 'Costo de lo vendido' && !label.startsWith('Gastos')) ? ' positive' : ' negative'}`}>{kind === 'money' ? signed(d) : `${d > 0 ? '+' : d < 0 ? '−' : ''}${Math.abs(d).toFixed(1)} pts`}</td></tr>; })}</tbody>
      </table></div>
      {changed && <><h3 className="proj-group">Metas con el escenario</h3><Metrics items={scenario.metrics} /></>}
    </section>
  </>;
}
