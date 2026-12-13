import { useEffect, useState } from 'react';
import { api } from './api.ts';
import { money, when } from './format.ts';
import { methods } from './pos-ui.ts';
import { Notice } from './components.tsx';
import { ShiftReceiptDialog } from './ShiftReceipt.tsx';
import type { ShiftReport } from '../src/shift-receipt.ts';
import type { SaleV2 } from '../src/orders-domain.ts';

// Turno abierto en otro navegador: la Caja local no tiene sus datos (viven en el IndexedDB del equipo
// del cajero). Los administradores lo consultan desde el servidor, solo lectura y con lo ya sincronizado.
export function RemoteShift({ shiftId, actorName, view, onSale }: { shiftId: string; actorName: string; view: 'shift' | 'sales'; onSale: (sale: SaleV2) => void }) {
  const [sales, setSales] = useState<SaleV2[] | null>(null);
  const [report, setReport] = useState<ShiftReport | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState<'sales' | 'report' | null>(null);
  const [checkedAtMs, setCheckedAtMs] = useState<number | null>(null);
  const path = `/shifts/${encodeURIComponent(shiftId)}`;
  async function loadSales() {
    setLoading('sales'); setError('');
    try { setSales((await api<{ items: SaleV2[] }>(`${path}/sales`)).items); setCheckedAtMs(Date.now()); } catch (e) { setError((e as Error).message); } finally { setLoading(null); }
  }
  async function openReport() {
    setLoading('report'); setError('');
    try { setReport(await api<ShiftReport>(`${path}/report`)); } catch (e) { setError((e as Error).message); } finally { setLoading(null); }
  }
  useEffect(() => { if (view === 'sales') void loadSales(); }, [shiftId, view]);
  const total = sales?.reduce((sum, sale) => sum + Number(sale.total), 0) ?? 0;
  const dialog = report && <ShiftReceiptDialog receipt={report} pending={false} onClose={() => setReport(null)} />;
  if (view === 'shift') return <div className="remote-shift-summary">
    <p>Como administrador puedes revisar los cobros, gastos y retiros que {actorName} ya sincronizó, sin tomar su turno.</p>
    {error && <Notice error>{error}</Notice>}
    <button className="primary" disabled={loading !== null} onClick={() => void openReport()}>{loading === 'report' ? 'Consultando…' : 'Ver movimientos del turno'}</button>
    {dialog}
  </div>;
  return <section className="panel remote-shift" aria-labelledby="remote-shift-title">
    <div className="section-heading"><div><h2 id="remote-shift-title">Turno en curso · {actorName}</h2><p>Cobros sincronizados desde el equipo del cajero. Solo consulta: no permite cobrar, devolver ni cerrar el turno.</p></div></div>
    <div className="remote-shift-toolbar">
      <p role="status">{sales === null ? (loading === 'sales' ? 'Consultando cobros…' : '') : `${sales.length} ${sales.length === 1 ? 'cobro' : 'cobros'} · ${money(String(total))}${checkedAtMs ? ` · Actualizado ${when(checkedAtMs)}` : ''}`}</p>
      <div className="row-actions">
        <button className="secondary" disabled={loading !== null} onClick={() => void loadSales()}>{loading === 'sales' ? 'Actualizando…' : 'Actualizar'}</button>
        <button className="secondary" disabled={loading !== null} onClick={() => void openReport()}>{loading === 'report' ? 'Consultando…' : 'Ver resumen del turno'}</button>
      </div>
    </div>
    {error && <Notice error>{error}</Notice>}
    {sales && !sales.length && <p className="empty">El turno todavía no tiene cobros sincronizados.</p>}
    {sales?.map(sale => <article className="catalog-row remote-shift-sale" key={sale.id}>
      <div>
        <h2>{money(sale.total)}</h2>
        <p>{when(sale.occurredAtMs)} · {[...new Set(sale.payments.map(p => methods[p.method]))].join(' + ')}</p>
        <small>Vendedor: {sale.sellerName ?? 'sin registrar'} · Cliente: {sale.customer?.name ?? 'Consumidor final'}</small>
      </div>
      <button className="secondary" aria-label={`Ver copia del cobro de ${money(sale.total)} (${when(sale.occurredAtMs)})`} onClick={() => onSale(sale)}>Ver copia</button>
    </article>)}
    {dialog}
  </section>;
}
