// Informes de Administración que no son Ventas ni Caja: cada uno con un resumen corto arriba
// y una tabla con solo las columnas que se leen (sin identificadores internos).
import type { ReactNode } from 'react';
import { reportValue } from './report-format.ts';
import { purchaseUnitWord } from '../src/purchase-units.ts';
import type { BaseUnit } from '../src/catalog.ts';

type Row = Record<string, unknown>;
type Summary = Record<string, unknown>;
const str = (value: unknown) => typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value);
const money = (value: unknown) => reportValue('amount', value === null || value === undefined ? value : String(value));
const qty = (value: unknown) => reportValue('quantity', value);
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
const units: Record<string, string> = { g: 'g', ml: 'ml', unit: 'und' };
const unit = (value: unknown) => units[str(value)] ?? str(value);
const zone = 'America/Bogota';
const dateTime = (value: unknown) => {
  const date = new Date(typeof value === 'number' ? value : str(value));
  return Number.isNaN(date.valueOf()) ? '—' : new Intl.DateTimeFormat('es-CO', { timeZone: zone, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(date);
};
const day = (value: unknown) => {
  const text = str(value); if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return text || '—';
  return new Intl.DateTimeFormat('es-CO', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(text + 'T12:00:00Z'));
};

export function Figures({ cards }: { cards: ([string, string, string?] | false)[] }) {
  const shown = cards.filter((card): card is [string, string, string?] => Boolean(card));
  return <dl className="cash-summary">{shown.map(([label, value, note]) => <div key={label}><dt>{label}</dt><dd>{value}</dd>{note && <small>{note}</small>}</div>)}</dl>;
}

function Bars({ title, entries }: { title: string; entries: { key: string; label: string; note?: string; value: string; share: number }[] }) {
  if (!entries.length) return null;
  return <section aria-label={title}>
    <h3>{title}</h3>
    <ul className="sales-bars">{entries.map(entry => <li key={entry.key}>
      <span className="sales-bar-label"><strong>{entry.label}</strong>{entry.note && <small>{entry.note}</small>}</span>
      <span className="sales-bar-value">{entry.value}</span>
      <span className="sales-bar" aria-hidden="true"><span style={{ width: `${Math.max(2, Math.min(100, Math.round(entry.share)))}%` }} /></span>
    </li>)}</ul>
  </section>;
}

type Column = { label: string; numeric?: boolean; render: (row: Row) => ReactNode };
function Table({ rows, columns, label = 'Resultados del informe' }: { rows: Row[]; columns: Column[]; label?: string }) {
  return <div className="table-wrap report-table" role="region" aria-label={label} tabIndex={0}><table>
    <thead><tr>{columns.map(column => <th key={column.label} className={column.numeric ? 'numeric' : undefined}>{column.label}</th>)}</tr></thead>
    <tbody>{rows.map((row, index) => <tr key={str(row.id) || index}>{columns.map((column, position) => <td key={column.label} data-label={position ? column.label : undefined} className={column.numeric ? 'numeric' : undefined}><span className="report-cell">{column.render(row)}</span></td>)}</tr>)}</tbody>
  </table></div>;
}
const Sub = ({ children }: { children: ReactNode }) => <small className="report-cell-note">{children}</small>;

// ——— Ventas por vendedor ———
export function SellersView({ rows, totals }: { rows: Row[]; totals: Record<string, string> }) {
  const pending = Number(totals.commissionPending ?? 0);
  const best = Math.max(1, ...rows.map(row => Number(row.products) || 0));
  return <>
    <Figures cards={[
      ['Vendido en productos', money(totals.products), 'Neto de devoluciones'],
      ['Comisiones', money(totals.commissionKnown), pending ? `${plural(pending, 'línea', 'líneas')} sin comisión configurada` : 'Todas las líneas con comisión'],
      Number(totals.tips) !== 0 && ['Propinas', money(totals.tips)],
      Number(totals.shipping) !== 0 && ['Domicilios', money(totals.shipping)],
    ]} />
    <Table rows={rows} columns={[
      { label: 'Vendedor', render: row => <><strong>{str(row.sellerName) || 'Sin vendedor registrado'}</strong><span className="report-bar" aria-hidden="true"><span style={{ width: `${Math.max(2, Math.round((Number(row.products) || 0) / best * 100))}%` }} /></span></> },
      { label: 'Ventas', numeric: true, render: row => <>{str(row.saleCount)}{Number(row.refundCount) ? <Sub>{plural(Number(row.refundCount), 'devolución', 'devoluciones')}</Sub> : null}</> },
      { label: 'Vendido', numeric: true, render: row => money(row.products) },
      { label: 'Propinas', numeric: true, render: row => money(row.tips) },
      { label: 'Comisión', numeric: true, render: row => <>{money(row.commissionKnown)}{Number(row.commissionPending) ? <Sub><span className="badge warning">{plural(Number(row.commissionPending), 'línea pendiente', 'líneas pendientes')}</span></Sub> : null}</> },
    ]} />
  </>;
}

// ——— Ventas por producto ———
// Cada producto del catálogo con sus unidades del período: lo que se vende arriba, lo que no se vendió al final.
export function ProductsView({ rows, summary }: { rows: Row[]; summary?: Summary }) {
  const s = summary as { products: number; sold: number; unsold: number; units: string; amount: string } | undefined;
  const best = Math.max(1, ...rows.map(row => Number(row.units) || 0));
  return <>
    {s && <Figures cards={[
      ['Productos con ventas', `${s.sold} de ${s.products}`],
      ['Sin ventas', String(s.unsold), 'Ninguna unidad vendida en el período'],
      ['Unidades vendidas', qty(s.units), 'Netas de devoluciones'],
      ['Vendido', money(s.amount)],
    ]} />}
    <Table rows={rows} columns={[
      { label: 'Producto', render: row => <><strong>{str(row.name)}</strong>{row.category || row.reference ? <Sub>{[str(row.category), str(row.reference)].filter(Boolean).join(' · ')}</Sub> : null}{Number(row.units) > 0 ? <span className="report-bar" aria-hidden="true"><span style={{ width: `${Math.max(2, Math.round((Number(row.units) || 0) / best * 100))}%` }} /></span> : null}</> },
      { label: 'Estado', render: row => <span className={`report-status is-${row.status === 'Con ventas' ? 'ok' : 'warn'}`}>{str(row.status)}</span> },
      { label: 'Unidades', numeric: true, render: row => <>{qty(row.units)}{Number(row.refundedUnits) ? <Sub>{qty(row.refundedUnits)} {Number(row.refundedUnits) === 1 ? 'devuelta' : 'devueltas'}</Sub> : null}</> },
      { label: 'Ventas', numeric: true, render: row => str(row.saleCount) },
      { label: 'Vendido', numeric: true, render: row => money(row.amount) },
      { label: 'Última venta', render: row => row.lastSoldAt ? dateTime(row.lastSoldAt) : '—' },
    ]} />
  </>;
}

// ——— Inventario ———
const statusLabel: Record<string, [string, string]> = { negative: ['Negativo', 'bad'], low: ['Bajo mínimo', 'warn'], ok: ['Bien', 'ok'], 'no-minimum': ['Sin mínimo', 'muted'] };
function inventoryStatus(row: Row) {
  const quantity = Number(row.quantity) || 0;
  if (quantity < 0) return 'negative';
  if (row.minimum === null || row.minimum === undefined) return 'no-minimum';
  return quantity < Number(row.minimum) ? 'low' : 'ok';
}
export function InventoryView({ rows, summary }: { rows: Row[]; summary?: Summary }) {
  const warehouses = new Set(rows.map(row => str(row.warehouseId)));
  const s = summary as { items: number; negative: number; low: number; ok: number; noMinimum: number } | undefined;
  return <>
    {s && <Figures cards={[
      ['Artículos', String(s.items)],
      ['Negativos', String(s.negative), s.negative ? 'Revisa con un conteo' : 'Ninguno'],
      ['Bajo mínimo', String(s.low), s.low ? 'Hay que comprar' : 'Ninguno'],
      ['Sin mínimo', String(s.noMinimum), 'No avisan cuando se acaban'],
    ]} />}
    <Table rows={rows} columns={[
      { label: 'Artículo', render: row => <><strong>{str(row.name)}</strong>{row.reference ? <Sub>{str(row.reference)}{warehouses.size > 1 ? ` · ${str(row.warehouse)}` : ''}</Sub> : null}</> },
      { label: 'Existencia', numeric: true, render: row => `${qty(row.quantity)} ${unit(row.unit)}` },
      { label: 'Mínimo', numeric: true, render: row => row.minimum === null || row.minimum === undefined ? '—' : `${qty(row.minimum)} ${unit(row.unit)}` },
      { label: 'Estado', render: row => { const [text, tone] = statusLabel[inventoryStatus(row)]!; return <span className={`report-status is-${tone}`}>{text}</span>; } },
    ]} />
  </>;
}

// ——— Compras ———
// Detalle de cada compra y de cada gasto, plegado para no alargar la tabla (Leo, 17-12-2026).
type DetailLine = { kind?: string; name?: string; quantity?: string; unit?: string; baseUnit?: string; package?: string | null; category?: string; lineTotal?: string };
function boughtText(line: DetailLine) {
  const quantity = Number(line.quantity);
  const word = line.baseUnit ? purchaseUnitWord(str(line.unit), line.baseUnit as BaseUnit, quantity) : unit(line.unit);
  const content = line.package ? ` de ${line.package.replace(/^Paquete de /i, '')}` : '';
  return `${qty(line.quantity)} ${word}${content}`;
}
function PurchaseDetail({ lines }: { lines: DetailLine[] }) {
  if (!lines.length) return null;
  const items = lines.filter(line => line.kind === 'item').length; const expenses = lines.length - items;
  const label = [items && plural(items, 'artículo', 'artículos'), expenses && plural(expenses, 'gasto', 'gastos')].filter(Boolean).join(' · ');
  return <details className="report-detail"><summary>Ver {label}</summary><ul>
    {lines.map((line, index) => <li key={index}><span><strong>{str(line.name)}</strong><small>{line.kind === 'expense' ? `Gasto · ${str(line.category)}` : boughtText(line)}</small></span><span>{money(line.lineTotal)}</span></li>)}
  </ul></details>;
}
const purchaseMethods: Record<string, string> = { caja: 'Efectivo de la caja', 'caja-registrada': 'Efectivo de la caja (salida ya registrada)', cash: 'Efectivo guardado', efectivo: 'Efectivo guardado', card: 'Tarjeta', tarjeta: 'Tarjeta', transfer: 'Transferencia', transferencia: 'Transferencia', other: 'Otro', otro: 'Otro' };
const purchaseMethod = (value: unknown) => purchaseMethods[str(value)] ?? str(value);
export function PurchasesView({ rows, summary }: { rows: Row[]; summary?: Summary }) {
  const s = summary as { purchases: number; paid: string; pending: number; suppliers: number; byMethod: { method: string; amount: string; count: number }[]; bySupplier: { supplier: string; amount: string; count: number }[] } | undefined;
  const paid = Number(s?.paid) || 0;
  return <>
    {s && <Figures cards={[
      ['Total comprado', money(s.paid)],
      ['Compras', String(s.purchases), plural(s.suppliers, 'proveedor', 'proveedores')],
      s.pending > 0 && ['Por pagar', String(s.pending), 'Facturas registradas como pendientes'],
    ]} />}
    {s && s.purchases > 0 && <div className="sales-breakdown">
      <Bars title="Por medio de pago" entries={s.byMethod.map(entry => ({ key: entry.method, label: purchaseMethod(entry.method), note: plural(entry.count, 'compra', 'compras'), value: money(entry.amount), share: paid ? Number(entry.amount) / paid * 100 : 0 }))} />
      <Bars title="Por proveedor" entries={s.bySupplier.map(entry => ({ key: entry.supplier, label: entry.supplier, note: plural(entry.count, 'compra', 'compras'), value: money(entry.amount), share: paid ? Number(entry.amount) / paid * 100 : 0 }))} />
    </div>}
    <Table rows={rows} columns={[
      { label: 'Fecha', render: row => day(row.purchasedOn) },
      { label: 'Proveedor', render: row => <><strong>{str(row.supplier)}</strong>{row.invoiceNumber ? <Sub>Factura {str(row.invoiceNumber)}</Sub> : null}{Array.isArray(row.detail) ? <PurchaseDetail lines={row.detail as DetailLine[]} /> : Number(row.lineCount) ? <Sub>{plural(Number(row.lineCount), 'artículo', 'artículos')}</Sub> : null}</> },
      { label: 'Medio', render: row => <>{purchaseMethod(row.paymentMethod)}{row.paymentStatus === 'pending' && <Sub><span className="badge warning">Por pagar</span></Sub>}</> },
      { label: 'Pagado', numeric: true, render: row => money(row.paidAmount) },
    ]} />
  </>;
}

// ——— Gastos de proveedor ———
type ExpenseEntry = { purchasedOn?: string; supplier?: string; concept?: string; paymentStatus?: string; lineTotal?: string };
function ExpenseEntries({ entries }: { entries: ExpenseEntry[] }) {
  if (!entries.length) return null;
  return <details className="report-detail"><summary>Ver {plural(entries.length, 'gasto', 'gastos')}</summary><ul>
    {entries.map((entry, index) => <li key={index}><span><strong>{str(entry.concept)}</strong><small>{day(entry.purchasedOn)} · {str(entry.supplier)}{entry.paymentStatus === 'pending' ? ' · Por pagar' : ''}</small></span><span>{money(entry.lineTotal)}</span></li>)}
  </ul></details>;
}
export function ExpensesView({ rows, totals, branchNames }: { rows: Row[]; totals: Record<string, string>; branchNames: boolean }) {
  const total = Number(totals.amount) || 0;
  return <>
    <Figures cards={[
      ['Total de gastos', money(totals.amount)],
      ['Pagado', money(totals.paidAmount)],
      Number(totals.pendingAmount) !== 0 && ['Por pagar', money(totals.pendingAmount)],
    ]} />
    <Table rows={rows} columns={[
      { label: 'Categoría', render: row => <><strong>{str(row.category)}</strong>{branchNames && <Sub>{reportValue('branchId', row.branchId)}</Sub>}<span className="report-bar" aria-hidden="true"><span style={{ width: `${Math.max(2, Math.round((Number(row.amount) || 0) / (total || 1) * 100))}%` }} /></span><ExpenseEntries entries={Array.isArray(row.entries) ? row.entries as ExpenseEntry[] : []} /></> },
      { label: '% del total', numeric: true, render: row => total ? `${Math.round((Number(row.amount) || 0) / total * 100)}%` : '—' },
      { label: 'Pagado', numeric: true, render: row => money(row.paidAmount) },
      { label: 'Por pagar', numeric: true, render: row => Number(row.pendingAmount) ? money(row.pendingAmount) : '—' },
      { label: 'Total', numeric: true, render: row => <strong>{money(row.amount)}</strong> },
    ]} />
  </>;
}

// ——— Desperdicio y consumo ———
const wasteKind: Record<string, string> = { waste: 'Desperdicio', internal_consumption: 'Consumo interno' };
export function WasteView({ rows, summary }: { rows: Row[]; summary?: Summary }) {
  const s = summary as { records: number; waste: number; consumption: number; byItem: { item: string; unit: string; quantity: string; count: number }[] } | undefined;
  const top = Math.max(1, ...(s?.byItem ?? []).map(entry => entry.count));
  return <>
    {s && <Figures cards={[
      ['Registros', String(s.records)],
      ['Desperdicio', String(s.waste)],
      ['Consumo interno', String(s.consumption)],
    ]} />}
    {s && s.byItem.length > 0 && <div className="sales-breakdown">
      <Bars title="Artículos que más salen" entries={s.byItem.map(entry => ({ key: entry.item, label: entry.item, note: plural(entry.count, 'registro', 'registros'), value: `${qty(entry.quantity)} ${unit(entry.unit)}`, share: entry.count / top * 100 }))} />
    </div>}
    <Table rows={rows} columns={[
      { label: 'Fecha', render: row => dateTime(row.occurredAt) },
      { label: 'Artículo', render: row => <><strong>{str(row.item)}</strong>{row.reason ? <Sub>{str(row.reason)}</Sub> : null}</> },
      { label: 'Tipo', render: row => <span className={`report-status is-${row.kind === 'waste' ? 'bad' : 'muted'}`}>{wasteKind[str(row.kind)] ?? str(row.kind)}</span> },
      { label: 'Cantidad', numeric: true, render: row => `${qty(String(Math.abs(Number(row.quantity) || 0)))} ${unit(row.unit)}` },
    ]} />
  </>;
}

// ——— Fidelización ———
const loyaltyKind: Record<string, string> = { sale: 'Compra', refund: 'Devolución', adjustment: 'Ajuste manual', enrollment: 'Inscripción' };
const points = (value: unknown) => new Intl.NumberFormat('es-CO').format(Number(value) || 0);
export function LoyaltyView({ rows, summary }: { rows: Row[]; summary?: Summary }) {
  const s = summary as { movements: number; customers: number; earned: string; redeemed: string; net: string } | undefined;
  return <>
    {s && <Figures cards={[
      ['Puntos ganados', points(s.earned), 'Netos de devoluciones'],
      ['Puntos canjeados', points(s.redeemed)],
      ['Clientes', String(s.customers), plural(s.movements, 'movimiento', 'movimientos')],
    ]} />}
    <Table rows={rows} columns={[
      { label: 'Fecha', render: row => dateTime(row.occurredAtMs) },
      { label: 'Cliente', render: row => <><strong>{str(row.customerName) || 'Cliente sin nombre'}</strong>{row.receiptNumber || row.reason ? <Sub>{[row.receiptNumber && `Comprobante ${str(row.receiptNumber)}`, row.kind === 'adjustment' && row.reason && str(row.reason)].filter(Boolean).join(' · ')}</Sub> : null}</> },
      { label: 'Tipo', render: row => loyaltyKind[str(row.kind)] ?? str(row.kind) },
      { label: 'Puntos', numeric: true, render: row => { const delta = Number(row.delta) || 0; return <span className={delta > 0 ? 'report-positive' : delta < 0 ? 'report-negative' : undefined}>{delta > 0 ? '+' : delta < 0 ? '−' : ''}{points(Math.abs(delta))}</span>; } },
      { label: 'Saldo', numeric: true, render: row => row.balanceAfter === undefined ? '—' : points(row.balanceAfter) },
    ]} />
  </>;
}
