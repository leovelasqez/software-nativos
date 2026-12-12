import { useEffect, useState } from 'react';
import { api } from './api.ts';
import { money, when } from './format.ts';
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
  const [loading, setLoading] = useState(false);
  const path = `/shifts/${encodeURIComponent(shiftId)}`;
  async function loadSales() {
    setLoading(true); setError('');
    try { setSales((await api<{ items: SaleV2[] }>(`${path}/sales`)).items); } catch (e) { setError((e as Error).message); } finally { setLoading(false); }
  }
  async function openReport() {
    setLoading(true); setError('');
    try { setReport(await api<ShiftReport>(`${path}/report`)); } catch (e) { setError((e as Error).message); } finally { setLoading(false); }
  }
  useEffect(() => { if (view === 'sales') void loadSales(); }, [shiftId, view]);
  return <section className={view === 'sales' ? 'panel remote-shift' : 'remote-shift'} aria-label={`Turno en curso de ${actorName}`}>
    <h2>Turno en curso · {actorName}</h2>
    <p>Consulta de administrador desde el servidor. Muestra solo lo que el equipo del cajero ya sincronizó; no permite cobrar ni cerrar el turno.</p>
    {error && <Notice error>{error}</Notice>}
    {view === 'shift' && <div className="row-actions"><button className="primary" disabled={loading} onClick={() => void openReport()}>{loading ? 'Consultando…' : 'Ver movimientos del turno'}</button></div>}
    {view === 'sales' && <>
      <div className="row-actions"><button className="secondary" disabled={loading} onClick={() => void loadSales()}>{loading ? 'Consultando…' : 'Actualizar'}</button><button className="secondary" disabled={loading} onClick={() => void openReport()}>Ver resumen del turno</button></div>
      {sales && !sales.length && <p className="empty">El turno todavía no tiene cobros sincronizados.</p>}
      {sales?.map(sale => <article className="catalog-row" key={sale.id}><div><h2>{money(sale.total)}</h2><p>{when(sale.occurredAtMs)} · {sale.actorName}</p></div><button className="secondary" onClick={() => onSale(sale)}>Ver copia</button></article>)}
    </>}
    {report && <ShiftReceiptDialog receipt={report} pending={false} onClose={() => setReport(null)} />}
  </section>;
}
