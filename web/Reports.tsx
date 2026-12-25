import { useEffect, useRef, useState } from 'react';
import { Heading, Notice } from './components.tsx';
import { allPages, api, date } from './api.ts';
import { reportValue } from './report-format.ts';
import { ExpensesView, InventoryView, LoyaltyView, ProductsView, PurchasesView, SellersView, WasteView } from './ReportViews.tsx';
import { reportNames } from '../src/report-labels.ts';
import { methods as paymentLabels } from './pos-ui.ts';
import { SalesOverview, SalesReport } from './SalesReport.tsx';
import type { SalesReportItem, SalesSummary } from './SalesReport.tsx';
import { CashReport, cashTotals } from './CashReport.tsx';
import type { CashReportItem } from './CashReport.tsx';

const kinds = Object.entries(reportNames).map(([id, name]) => ({ id, name }));
type Report = { context: { lastSynchronizedAt: Record<string, string | null> }; items: Record<string, unknown>[]; totals: Record<string, string>; summary?: SalesSummary & Record<string, unknown>; nextCursor: string | null };
type Choice = { id: string; name: string };
const methods = Object.entries(paymentLabels).map(([id, name]) => ({ id, name }));

// Informes → Caja: resumen corto del período. Las sumas por clase salen de la página cargada;
// el neto en efectivo lo calcula el servidor sobre todo el rango.
function CashSummary({ items, net, complete }: { items: CashReportItem[]; net: string; complete: boolean }) {
  const totals = cashTotals(items);
  const cards: [string, string, string?][] = [
    ...(complete ? [
      ['Turnos', String(totals.shifts)],
      ['Gastos y retiros', reportValue('amount', String(totals.expense + totals.withdrawal)), totals.withdrawal ? `Retiros ${reportValue('amount', String(totals.withdrawal))}` : undefined],
      ['Ingresos', reportValue('amount', String(totals.income))],
    ] as [string, string, string?][] : []),
    ['Neto en efectivo', reportValue('amount', net), 'Lo que entró menos lo que salió de la caja, sin contar ventas'],
  ];
  return <dl className="cash-summary">{cards.map(([label, value, note]) => <div key={label}><dt>{label}</dt><dd>{value}</dd>{note && <small>{note}</small>}</div>)}</dl>;
}

// UX-1312-06: los informes abren con el mes en curso (hora de Colombia) en lugar de todo el historial,
// y los filtros secundarios quedan en "Más filtros" para que los resultados se vean sin bajar.
// Cuántos registros tiene el informe completo (no solo la página que se ve).
function recordCount(kind: string, report: Report) {
  const total = (key: string) => typeof report.summary?.[key] === 'number' ? report.summary[key] as number : null;
  const [key, one, many] = ({ sales: ['sales', 'venta', 'ventas'], products: ['listed', 'producto', 'productos'], purchases: ['purchases', 'compra', 'compras'], inventory: ['items', 'artículo', 'artículos'], waste: ['records', 'registro', 'registros'], loyalty: ['movements', 'movimiento', 'movimientos'], sellers: ['', 'vendedor', 'vendedores'], expenses: ['', 'categoría', 'categorías'], cash: ['', 'registro', 'registros'] } as Record<string, [string, string, string]>)[kind] ?? ['', 'registro', 'registros'];
  const count = total(key); const value = count ?? report.items.length;
  return `${value}${count === null && report.nextCursor ? '+' : ''} ${value === 1 ? one : many}`;
}
const bogotaDay = (date = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(date);
const monthStart = () => bogotaDay().slice(0, 8) + '01';
export function Reports({ branchId }: { branchId: string }) {
  const [kind, setKind] = useState('sales'); const [from, setFrom] = useState(monthStart); const [to, setTo] = useState(() => bogotaDay());
  const emptyFilters = { productId: '', customerId: '', supplierId: '' };
  const [selection, setSelection] = useState({ branchId, ...emptyFilters });
  const { productId, customerId, supplierId } = selection.branchId === branchId ? selection : emptyFilters;
  function selectFilter(key: keyof typeof emptyFilters, value: string) { setSelection(previous => ({ ...(previous.branchId === branchId ? previous : emptyFilters), branchId, [key]: value })); }
  const [paymentMethod, setPaymentMethod] = useState(''); const [rangeTick, setRangeTick] = useState(0);
  const [sellerId, setSellerId] = useState(''); const [status, setStatus] = useState('');
  const [sellers, setSellers] = useState<Choice[]>([]);
  useEffect(() => { let active=true; setSellerId(''); setSellers([]); void api<{items:Choice[]}>(`/seller-options?branchId=${branchId}`).then(result=>{if(active)setSellers(result.items);}).catch(()=>{}); return()=>{active=false;}; },[branchId]);
  const [products, setProducts] = useState<Choice[]>([]); const [customers, setCustomers] = useState<Choice[]>([]); const [suppliers, setSuppliers] = useState<Choice[]>([]);
  const [report, setReport] = useState<Report | null>(null); const [error, setError] = useState(''); const [loading,setLoading] = useState(false); const generation=useRef(0);
  // El inventario es una foto de este momento: no se filtra por fechas.
  const dated = kind !== 'inventory';
  const [rangeId, setRangeId] = useState('month'); const [moreOpen, setMoreOpen] = useState(false);
  // Lo que se ve en pantalla, "Ver más" y el Excel usan los mismos filtros: los últimos aplicados.
  const [applied, setApplied] = useState('');
  const query = () => new URLSearchParams({ branchId, limit: '20', ...((kind === 'sales' || kind === 'sellers') && sellerId ? { sellerId } : {}), ...(dated && from ? { from } : {}), ...(dated && to ? { to } : {}), ...((kind === 'sales' || kind === 'waste' || kind === 'products') && productId ? { productId } : {}), ...(kind === 'products' && status ? { status } : {}), ...((kind === 'sales' || kind === 'loyalty') && customerId ? { customerId } : {}), ...(kind === 'purchases' && supplierId ? { supplierId } : {}), ...((kind === 'sales' || kind === 'purchases') && paymentMethod ? { paymentMethod } : {}) });
  async function load() {
    const current=++generation.current; setError(''); setReport(null); setLoading(true);
    const params = query().toString(); setApplied(params);
    try { const result=await api<Report>(`/reports/${kind}?${params}`); if(current===generation.current)setReport(result); }
    catch(e) { if(current===generation.current)setError((e as Error).message); }
    finally { if(current===generation.current)setLoading(false); }
  }
  // Siguiente página: se agrega debajo de lo que ya se ve (mismos filtros).
  const [more, setMore] = useState(false);
  async function loadMore() {
    if (!report?.nextCursor) return;
    const current = generation.current; setMore(true); setError('');
    try { const params = new URLSearchParams(applied); params.set('after', report.nextCursor); const next = await api<Report>(`/reports/${kind}?${params}`);
      if (current === generation.current) setReport(previous => previous && { ...previous, items: [...previous.items, ...next.items], nextCursor: next.nextCursor }); }
    catch (e) { if (current === generation.current) setError((e as Error).message); }
    finally { setMore(false); }
  }
  async function exportXlsx() {
    setError('');
    try { const response = await fetch(`/api/reports/${kind}/export?${applied}`, { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) { const body = await response.json() as { message?: string }; throw new Error(body.message ?? 'No se pudo exportar el informe.'); }
      const url = URL.createObjectURL(await response.blob()); const link = document.createElement('a'); link.href = url; link.download = `nativos-${kind}.xlsx`; link.click(); URL.revokeObjectURL(url);
    } catch (e) { setError((e as Error).message); }
  }
  useEffect(() => { void load(); return()=>{generation.current++;}; }, [branchId, kind]);
  useEffect(() => { if (rangeTick) void load(); }, [rangeTick]);
  useEffect(() => { let active=true; setProducts([]); setCustomers([]); void Promise.all([allPages<Choice>(`/products?branchId=${branchId}`), allPages<Choice>(`/customers?branchId=${branchId}`, null)]).then(([product, customer]) => { if(active){setProducts(product); setCustomers(customer);} }).catch(() => { if(active){setProducts([]); setCustomers([]);} }); return()=>{active=false;}; }, [branchId]);
  useEffect(() => { let active=true; setSuppliers([]); void allPages<Choice>(`/suppliers?branchId=${branchId}`).then(result => {if(active)setSuppliers(result);}).catch(() => {if(active)setSuppliers([]);}); return()=>{active=false;}; }, [branchId]);
  const today = bogotaDay(); const yesterday = bogotaDay(new Date(Date.now() - 86_400_000));
  const ranges = [
    { id: 'today', label: 'Hoy', from: today, to: today },
    { id: 'yesterday', label: 'Ayer', from: yesterday, to: yesterday },
    { id: 'month', label: 'Este mes', from: monthStart(), to: today },
    { id: 'all', label: 'Todo el historial', from: '', to: '' },
  ];
  const dirty = applied !== '' && applied !== query().toString();
  const extraFilters = Boolean(sellerId || productId || customerId || supplierId || paymentMethod || (kind === 'products' && status));
  return <><Heading eyebrow="CONSULTA ONLINE" title="Informes">Ventas, caja, inventario y compras confirmados. Lo que la Caja registra sin internet aparece cuando se sincroniza.</Heading>
    <section className="panel report-filters"><div className="fields report-main-fields">
      <label>Informe<select value={kind} onChange={e => { setKind(e.target.value); setPaymentMethod(''); if (e.target.value === 'products') setMoreOpen(true); }}>{kinds.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}</select></label>
      {dated ? <><label>Desde<input type="date" value={from} max={to || undefined} onChange={e => { setFrom(e.target.value); setRangeId(''); }} /></label>
      <label>Hasta<input type="date" value={to} min={from || undefined} onChange={e => { setTo(e.target.value); setRangeId(''); }} /></label></> : <p className="report-now">Existencias de este momento. Las fechas no aplican a este informe.</p>}
    </div>{(kind === 'sales' || kind === 'products' || kind === 'sellers' || kind === 'waste' || kind === 'loyalty' || kind === 'purchases') && <details className="report-more" open={moreOpen} onToggle={e => setMoreOpen(e.currentTarget.open)}><summary>Más filtros{extraFilters ? ' · con filtros activos' : ''}</summary><div className="fields">
      {(kind === 'sales' || kind === 'sellers') && <label>Vendedor<select aria-label="Vendedor del informe" value={sellerId} onChange={e=>setSellerId(e.target.value)}><option value="">Todos</option><option value="unassigned">Sin vendedor registrado</option>{sellers.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>}
      {(kind === 'sales' || kind === 'waste' || kind === 'products') && <label>Producto<select value={productId} onChange={e => selectFilter('productId', e.target.value)}><option value="">Todos</option>{products.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}</select></label>}
      {kind === 'products' && <label>Ventas<select aria-label="Productos con o sin ventas" value={status} onChange={e => setStatus(e.target.value)}><option value="">Todos</option><option value="sold">Con ventas</option><option value="unsold">Sin ventas</option></select></label>}
      {(kind === 'sales' || kind === 'loyalty') && <label>Cliente<select value={customerId} onChange={e => selectFilter('customerId', e.target.value)}><option value="">Todos</option>{customers.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}</select></label>}
      {kind === 'purchases' && <label>Proveedor<select value={supplierId} onChange={e => selectFilter('supplierId', e.target.value)}><option value="">Todos</option>{suppliers.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}</select></label>}
      {(kind === 'sales' || kind === 'purchases') && <label>Medio<select value={paymentMethod} onChange={e => setPaymentMethod(e.target.value)}><option value="">Todos</option>{(kind === 'purchases' ? [...methods, { id: 'other', name: 'Otro' }] : methods).map(option => <option key={option.id} value={option.id}>{option.name}</option>)}</select></label>}
    </div></details>}<div className="report-toolbar">
      {dated && <div className="report-ranges" role="group" aria-label="Rango rápido">{ranges.map(range => <button key={range.id} type="button" className="report-range" aria-pressed={rangeId === range.id} onClick={() => { setFrom(range.from); setTo(range.to); setRangeId(range.id); setRangeTick(t => t + 1); }}>{range.label}</button>)}</div>}
      <div className="row-actions"><button className={dirty ? 'primary' : 'secondary'} disabled={loading} onClick={() => void load()}>Aplicar filtros</button><button className="secondary" disabled={loading || !report} onClick={() => void exportXlsx()}>Exportar Excel</button></div>
    </div>{dirty && !loading && <p className="report-pending" role="status">Cambiaste los filtros. Lo que ves abajo y el Excel siguen con los anteriores hasta que toques «Aplicar filtros».</p>}</section>
    {error && <Notice error>{error}</Notice>}{loading && <p className="empty" role="status">Consultando informe…</p>}
    {report && <section className="panel report-results"><header className="section-heading"><div><h2>{kinds.find(k=>k.id===kind)?.name}</h2><p className="small">Última sincronización: {Object.values(report.context.lastSynchronizedAt).some(Boolean) ? Object.values(report.context.lastSynchronizedAt).filter((value):value is string=>Boolean(value)).map(date).join(' · ') : 'Sin confirmar'}</p></div><span className="badge">{recordCount(kind, report)}</span></header>
      {kind === 'sales' ? <>
        {report.summary && (report.summary.sales || report.summary.refunds) ? <SalesOverview summary={report.summary} totals={report.totals} /> : null}
        {report.items.length ? <SalesReport items={report.items as SalesReportItem[]} summary={report.summary} /> : <p className="empty">No hay ventas para estos filtros.</p>}
      </> : kind === 'cash' ? <>
        <CashSummary items={report.items as CashReportItem[]} net={report.totals.cash ?? '0'} complete={!report.nextCursor} />
        {report.items.length ? <CashReport items={report.items as CashReportItem[]} /> : <p className="empty">No hay turnos para estos filtros.</p>}
      </> : !report.items.length ? <p className="empty">No hay registros para estos filtros.</p>
        
        : kind === 'products' ? <ProductsView rows={report.items} summary={report.summary} />
        : kind === 'sellers' ? <SellersView rows={report.items} totals={report.totals} />
        : kind === 'inventory' ? <InventoryView rows={report.items} summary={report.summary} />
        : kind === 'purchases' ? <PurchasesView rows={report.items} summary={report.summary} />
        : kind === 'expenses' ? <ExpensesView rows={report.items} totals={report.totals} branchNames={branchId === 'all'} />
        : kind === 'waste' ? <WasteView rows={report.items} summary={report.summary} />
        : <LoyaltyView rows={report.items} summary={report.summary} />}
      {report.nextCursor && <div className="report-more-results"><span className="small">Se ven {report.items.length} {kind === 'sales' ? 'comprobantes' : 'registros'}. Excel incluye todo el período.</span><button type="button" className="secondary" disabled={more} onClick={() => void loadMore()}>{more ? 'Cargando…' : 'Ver más'}</button></div>}
    </section>}</>;
}
