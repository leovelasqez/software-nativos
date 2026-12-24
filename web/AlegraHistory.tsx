import { useEffect, useRef, useState } from 'react';
import { Dialog, Heading, Notice } from './components.tsx';
import { api, date } from './api.ts';
import { money } from './format.ts';

type Month = { month: string; documents: number; voided: number; open: number; total: string; discount: string; balance: string };
type Batch = { id: string; createdAt: string; fileName: string; cutoff: string; received: number; inserted: number; duplicates: number; conflicts: number };
type Summary = { months: Month[]; coverage: { first: string | null; last: string | null; documents: number; total: string }; batches: Batch[] };
type Sale = { sourceId: string; number: string; issuedAt: string; status: string; branchId: string | null; stationName: string | null; sellerName: string | null; clientName: string | null; total: string; balance: string; paymentForm: string | null; lineCount: number };
type Detail = Sale & { warehouseName: string | null; clientIdentification: string | null; subtotal: string; discount: string; tax: string; totalPaid: string; paymentMethod: string | null;
  lines: { position: number; name: string; quantity: string; price: string; discountPercent: string; total: string }[];
  payments: { position: number; date: string | null; method: string | null; amount: string; status: string | null }[] };
type Product = { name: string; quantity: string; total: string; documents: number };
const statusNames: Record<string, string> = { closed: 'Pagada', open: 'Por cobrar', void: 'Anulada', draft: 'Borrador' };
const forms: Record<string, string> = { CASH: 'Efectivo', DEBIT_TRANSFER: 'Transferencia', CREDIT: 'Crédito', CREDIT_CARD: 'Tarjeta crédito', DEBIT_CARD: 'Tarjeta débito' };
const payMethods: Record<string, string> = { cash: 'Efectivo', transfer: 'Transferencia', deposit: 'Consignación', check: 'Cheque', 'credit-card': 'Tarjeta crédito', 'debit-card': 'Tarjeta débito' };
const number = (value: string) => Number(value).toLocaleString('es-CO');
const monthName = (value: string) => new Intl.DateTimeFormat('es-CO', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(value + '-01T12:00:00Z'));
const dayOf = (value: string) => new Intl.DateTimeFormat('es-CO', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'America/Bogota' }).format(new Date(value));
const BATCH = 200;

function Import({ onDone }: { onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null); const [cutoff, setCutoff] = useState('');
  const [progress, setProgress] = useState(''); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  async function run() {
    if (!file || !cutoff || busy) return;
    setBusy(true); setError(''); setProgress('Leyendo archivo…');
    try {
      const invoices = (await file.text()).split('\n').filter(line => line.trim()).map((line, index) => {
        try { return JSON.parse(line) as { date: string }; } catch { throw new Error(`La línea ${index + 1} del archivo no es válida.`); }
      });
      const totals = { inserted: 0, duplicates: 0, conflicts: 0 };
      for (let start = 0; start < invoices.length; start += BATCH) {
        const result = await api<typeof totals>('/alegra-history/batches', 'POST', { operationId: crypto.randomUUID(), fileName: file.name, cutoff, invoices: invoices.slice(start, start + BATCH) });
        totals.inserted += result.inserted; totals.duplicates += result.duplicates; totals.conflicts += result.conflicts;
        setProgress(`${Math.min(start + BATCH, invoices.length)} de ${invoices.length} facturas procesadas · ${totals.inserted} nuevas · ${totals.duplicates} ya cargadas · ${totals.conflicts} con diferencias`);
      }
      onDone();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  return <div className="alegra-import-body"><p className="small">Archivo de facturas extraído de Alegra (invoices.ndjson). Repetir la carga no duplica facturas; las que cambiaron en Alegra se reportan sin sobrescribir.</p>
    <div className="fields"><label>Archivo<input type="file" accept=".ndjson,.jsonl,application/x-ndjson" onChange={e => setFile(e.target.files?.[0] ?? null)} disabled={busy} /></label>
      <label>Fecha de corte<input type="date" value={cutoff} onChange={e => setCutoff(e.target.value)} disabled={busy} /></label>
      <div className="row-actions"><button className="primary" disabled={!file || !cutoff || busy} onClick={() => void run()}>{busy ? 'Cargando…' : 'Cargar facturas'}</button></div></div>
    {progress && <p className="small" role="status">{progress}</p>}{error && <Notice error>{error}</Notice>}</div>;
}

export function AlegraHistory({ branchId, admin }: { branchId: string; admin: boolean }) {
  const [scope, setScope] = useState(admin ? 'all' : branchId);
  const [from, setFrom] = useState(''); const [to, setTo] = useState(''); const [product, setProduct] = useState(''); const [seller, setSeller] = useState(''); const [search, setSearch] = useState(''); const [status, setStatus] = useState('');
  const [summary, setSummary] = useState<Summary | null>(null); const [sales, setSales] = useState<Sale[]>([]); const [next, setNext] = useState<string | null>(null);
  const [products, setProducts] = useState<Product[]>([]); const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState(''); const [loading, setLoading] = useState(false); const generation = useRef(0);
  const params = (extra: Record<string, string> = {}) => new URLSearchParams(Object.fromEntries(Object.entries({ branchId: scope, from, to, ...extra }).filter(([, v]) => v))).toString();
  const saleParams = () => params({ product, seller, q: search, status });
  async function load() {
    const current = ++generation.current; setLoading(true); setError('');
    try {
      const [s, list, top] = await Promise.all([api<Summary>(`/alegra-history/summary?${params()}`), api<{ items: Sale[]; nextCursor: string | null }>(`/alegra-history/sales?${saleParams()}&limit=50`), api<{ items: Product[] }>(`/alegra-history/products?${params({ seller })}`)]);
      if (current !== generation.current) return;
      setSummary(s); setSales(list.items); setNext(list.nextCursor); setProducts(top.items);
    } catch (e) { if (current === generation.current) setError((e as Error).message); }
    finally { if (current === generation.current) setLoading(false); }
  }
  async function more() {
    if (!next) return;
    try { const list = await api<{ items: Sale[]; nextCursor: string | null }>(`/alegra-history/sales?${saleParams()}&limit=50&after=${encodeURIComponent(next)}`); setSales(old => [...old, ...list.items]); setNext(list.nextCursor); }
    catch (e) { setError((e as Error).message); }
  }
  async function open(sale: Sale) { try { setDetail(await api<Detail>(`/alegra-history/sales/${sale.sourceId}`)); } catch (e) { setError((e as Error).message); } }
  useEffect(() => { void load(); return () => { generation.current++; }; }, [scope]);
  const scopes = admin ? [{ id: 'all', name: 'Todas las sedes' }, { id: 'milan', name: 'Milán' }, { id: 'centro', name: 'Centro' }, { id: 'unassigned', name: 'Sin sede identificada' }] : [{ id: branchId, name: 'Sucursal actual' }];
  return <><Heading eyebrow="SOLO CONSULTA" title="Historial Alegra">Ventas registradas en Alegra antes de usar Nativos. No afectan inventario, caja, turnos, puntos ni comisiones.</Heading>
    <section className="panel report-filters alegra-filters"><div className="fields">
      <label>Sede<select value={scope} onChange={e => setScope(e.target.value)}>{scopes.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
      <label>Desde<input type="date" value={from} onChange={e => setFrom(e.target.value)} /></label>
      <label>Hasta<input type="date" value={to} onChange={e => setTo(e.target.value)} /></label>
      <label>Producto<input value={product} maxLength={100} onChange={e => setProduct(e.target.value)} placeholder="Contiene…" /></label>
      <label>Vendedor<input value={seller} maxLength={200} onChange={e => setSeller(e.target.value)} placeholder="Nombre exacto" /></label>
      <label>Factura o cliente<input value={search} maxLength={100} onChange={e => setSearch(e.target.value)} /></label>
      <label>Estado<select value={status} onChange={e => setStatus(e.target.value)}><option value="">Todos</option>{Object.entries(statusNames).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
      <div className="row-actions"><button className="secondary" disabled={loading} onClick={() => void load()}>Aplicar filtros</button></div>
    </div></section>
    {error && <Notice error>{error}</Notice>}{loading && <p className="empty" role="status">Consultando historial…</p>}
    {summary && <section className="panel"><header className="section-heading"><div><h2>Resumen por mes</h2><p className="small">{summary.coverage.documents ? `${summary.coverage.documents.toLocaleString('es-CO')} facturas del ${dayOf(summary.coverage.first!)} al ${dayOf(summary.coverage.last!)} · Total sin anuladas ${money(summary.coverage.total, 0)}` : 'Aún no hay historial cargado para estos filtros.'}</p></div></header>
      {summary.months.length > 0 && <div className="table-wrap" role="region" aria-label="Resumen mensual" tabIndex={0}><table><thead><tr><th>Mes</th><th className="numeric">Facturas</th><th className="numeric">Anuladas</th><th className="numeric">Por cobrar</th><th className="numeric">Descuentos</th><th className="numeric">Total vendido</th></tr></thead>
        <tbody>{summary.months.map(m => <tr key={m.month}><td>{monthName(m.month)}</td><td className="numeric">{m.documents.toLocaleString('es-CO')}</td><td className="numeric">{m.voided}</td><td className="numeric">{m.open ? `${m.open} · ${money(m.balance, 0)}` : '0'}</td><td className="numeric">{money(m.discount, 0)}</td><td className="numeric">{money(m.total, 0)}</td></tr>)}</tbody></table></div>}
      {admin && summary.batches.length > 0 && <details className="panel-details"><summary>Cargas realizadas</summary><ul>{summary.batches.map(b => <li key={b.id}>{date(b.createdAt)} · {b.fileName} · corte {b.cutoff} · {b.inserted} nuevas, {b.duplicates} repetidas, {b.conflicts} con diferencias</li>)}</ul></details>}
    </section>}
    {/* UX-1312-12: la carga del archivo es ocasional; va al final y plegada cuando ya hay historial. */}
    {admin && <details className="panel alegra-import" open={summary ? !summary.coverage.documents || undefined : undefined}><summary>Cargar historial desde un archivo de Alegra</summary><Import onDone={() => void load()} /></details>}
    {products.length > 0 && <section className="panel"><header className="section-heading"><div><h2>Productos más vendidos</h2><p className="small">Período y vendedor filtrados, sin facturas anuladas.</p></div></header>
      <div className="table-wrap" role="region" aria-label="Productos vendidos" tabIndex={0}><table><thead><tr><th>Producto</th><th className="numeric">Cantidad</th><th className="numeric">Facturas</th><th className="numeric">Total</th></tr></thead>
        <tbody>{products.slice(0, 30).map(p => <tr key={p.name}><td>{p.name}</td><td className="numeric">{Number(p.quantity).toLocaleString('es-CO')}</td><td className="numeric">{p.documents.toLocaleString('es-CO')}</td><td className="numeric">{money(p.total, 0)}</td></tr>)}</tbody></table></div></section>}
    {sales.length > 0 && <section className="panel report-results"><header className="section-heading"><div><h2>Facturas</h2></div><span className="badge">{sales.length}{next ? '+' : ''} registros</span></header>
      <div className="table-wrap" role="region" aria-label="Facturas de Alegra" tabIndex={0}><table><thead><tr><th>Fecha</th><th>Factura</th><th>Sede</th><th>Vendedor</th><th>Cliente</th><th>Estado</th><th className="numeric">Total</th><th>Detalle</th></tr></thead>
        <tbody>{sales.map(s => <tr key={s.sourceId}><td>{date(s.issuedAt)}</td><td>{s.number}</td><td>{s.stationName ?? s.branchId ?? 'Sin sede'}</td><td>{s.sellerName ?? '—'}</td><td>{s.clientName ?? '—'}</td><td>{statusNames[s.status] ?? s.status}</td><td className="numeric">{money(s.total, 0)}</td><td><button className="secondary alegra-open" aria-label={`Ver factura ${s.number}`} onClick={() => void open(s)}>Ver</button></td></tr>)}</tbody></table></div>
      {next && <div className="row-actions"><button className="secondary" onClick={() => void more()}>Cargar más</button></div>}</section>}
    {detail && <Dialog eyebrow="HISTORIAL ALEGRA" title={`Factura ${detail.number}`} onClose={() => setDetail(null)}>
      <p className="alegra-facts">{date(detail.issuedAt)} · {detail.stationName ?? detail.warehouseName ?? 'Sin sede'} · {statusNames[detail.status] ?? detail.status}<br />
        {detail.sellerName && <>Vendedor: {detail.sellerName}<br /></>}Cliente: {detail.clientName ?? '—'}{detail.clientIdentification ? ` (${detail.clientIdentification})` : ''}<br />Forma de pago: {forms[detail.paymentForm ?? ''] ?? detail.paymentForm ?? '—'}</p>
      <ul className="alegra-lines" aria-label="Productos de la factura">{detail.lines.map(l => <li key={l.position}><div><strong>{l.name}</strong><small>{number(l.quantity)} × {money(l.price, 0)}{Number(l.discountPercent) ? ` · Descuento ${number(l.discountPercent)} %` : ''}</small></div><span>{money(l.total, 0)}</span></li>)}</ul>
      <dl className="alegra-totals">{([['Subtotal', detail.subtotal], ['Descuento', detail.discount], ['Total', detail.total], ['Pagado', detail.totalPaid], ['Saldo', detail.balance]] as const).map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{money(value, 0)}</dd></div>)}</dl>
      {detail.payments.length > 0 && <><h3>Pagos</h3><ul className="alegra-lines">{detail.payments.map(p => <li key={p.position}><div>{payMethods[p.method ?? ''] ?? p.method ?? 'Pago'}{p.date && <small>{dayOf(`${p.date}T12:00:00-05:00`)}</small>}</div><span>{money(p.amount, 0)}</span></li>)}</ul></>}
    </Dialog>}
  </>;
}
