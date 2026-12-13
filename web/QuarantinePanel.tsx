import { useEffect, useState } from 'react';
import type { Branch } from './api.ts';
import { api, date } from './api.ts';
import { money } from './format.ts';

type Item = { operationId: string; branchId: string; deviceId: string; actorName: string; kind: string; code: string; message: string;
  amount: string | null; occurredAtMs: number | null; createdAtMs: number; payload: string };

const kinds: Record<string, string> = {
  'shift.open': 'Apertura de turno', 'shift.close': 'Cierre de turno', 'sale.charge': 'Cobro', 'sale.split': 'Cobro',
  'sale.refund': 'Devolución', 'sale.payment_correction': 'Corrección de medio de pago', 'cash.movement': 'Movimiento de caja', 'order.save': 'Pedido', 'order.cancel': 'Anulación de pedido',
};

/** Operaciones de Caja que el servidor apartó para revisión del dueño. Solo visible para el dueño. */
export function QuarantinePanel({ branchId, branches }: { branchId: string; branches: Branch[] }) {
  const [items, setItems] = useState<Item[]>([]); const [refresh, setRefresh] = useState(0); const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void api<{ items: Item[] }>(`/pos/quarantine?${new URLSearchParams({ branchId })}`)
      .then(result => { if (active) setItems(result.items); }).catch(() => { if (active) setItems([]); });
    return () => { active = false; };
  }, [branchId, refresh]);
  if (!items.length) return null;
  async function review(item: Item, form: HTMLFormElement) {
    setError('');
    try { await api(`/pos/quarantine/${encodeURIComponent(item.operationId)}/review`, 'POST', { note: String(new FormData(form).get('note') ?? '') }); setRefresh(n => n + 1); }
    catch (reason) { setError((reason as Error).message); }
  }
  return <section className="panel quarantine-panel" aria-labelledby="quarantine-title">
    <header className="section-heading"><div><h2 id="quarantine-title">Operaciones de Caja para revisar</h2>
      <p className="small">El servidor no pudo aplicarlas y las guardó completas para que no se bloqueara la caja. No se sumaron a ventas, inventario ni puntos.</p></div>
      <span className="badge warning">{items.length}</span></header>
    {error && <p role="alert" className="small">{error}</p>}
    <ul className="quarantine-list">{items.map(item => <li key={item.operationId}>
      <details><summary><strong>{kinds[item.kind] ?? item.kind}</strong>{item.amount !== null && <> · {money(item.amount)}</>} · {branches.find(b => b.id === item.branchId)?.name ?? item.branchId} · {item.actorName}
        {item.occurredAtMs !== null && <> · {date(new Date(item.occurredAtMs).toISOString())}</>}</summary>
        <p>Motivo: {item.message} <small>({item.code})</small></p>
        <pre className="small">{item.payload}</pre>
        <form onSubmit={event => { event.preventDefault(); void review(item, event.currentTarget); }}>
          <label>Qué se hizo con esta operación<input name="note" required minLength={3} maxLength={500} /></label>
          <button className="secondary">Marcar revisada</button>
        </form>
      </details></li>)}</ul>
  </section>;
}
