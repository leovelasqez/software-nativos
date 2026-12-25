import { Icon } from './Icon.tsx';
import { ItemPicker } from './ItemPicker.tsx';
import './purchases.css';
import { useEffect, useRef, useState } from 'react';
import { dashboardDates } from '../src/dashboard.ts';
import { PURCHASE_RANGES, inPurchaseRange, purchaseRangeBounds, purchaseRangeText } from '../src/purchase-range.ts';
import type { PurchaseRange } from '../src/purchase-range.ts';
import { allPages, api, date } from './api.ts';
import { useBranchOperation } from './useBranchOperation.ts';
import { formText, money, unitLabel } from './format.ts';
import type { BranchDetail, Me, Warehouse } from './api.ts';
import type { Item } from '../src/catalog.ts';
import { copFieldValue, formatCopInput, normalizeCop } from './pos-ui.ts';
import { DecimalField, Dialog, Heading, Notice, Reason, SaveForm } from './components.tsx';
import { EXPENSE_CATEGORIES, expenseCategoryFor } from '../src/classification.ts';
import { PACKAGE_UNIT, baseUnitName, purchaseConversion, purchasePreview, purchaseUnitName, purchaseUnitWord, purchaseUnits, quantityHasText } from '../src/purchase-units.ts';

type Supplier = { id: string; name: string; document: string | null; contact: string | null };
type Purchase = {
  id: string; supplierId: string; supplierName: string; warehouseId: string; purchasedOn: string; paymentMethod: string; paidAmount: string;
  lines: { itemId: string; quantity: string; unit: string; conversion?: { factor: string; source: string } | null; baseQuantity: string; unitPrice: string; lineTotal: string }[];
  expenseLines?: { concept: string; category: string; lineTotal: string }[];
  voided: { reason: string; voidedAt: string; actorName: string } | null;
  createdAt?: string; invoiceNumber?: string | null; notes?: string | null;
  /** Pagada con el efectivo de la caja: la salida quedó en ese turno. */
  cashShiftId?: string; cashMovementId?: string;
  /** Pagada con efectivo que ya había salido de la caja (corrección de un gasto o de una compra anulada). */
  recordedCashMovementId?: string;
  /** Anulada y su salida de caja quedó libre: la corregida puede tomarla sin sacar el efectivo otra vez. */
  reusableCashMovementId?: string | null;
};
/** Una salida de caja ya registrada que la compra toma como pago (Leo, 19-12-2026). */
export type RecordedCash = { movementId: string; amount: string; reason: string; occurredAt: string };
type CashShift = { id: string; deviceName: string; actorName: string; openedAt: string; expectedCash: string };
type VoidResult = { cashReturned?: { shiftId: string; movementId: string } | null };
// "caja" es el medio en que la compra saca el efectivo del turno abierto (un solo registro).
const CASH_DRAWER = 'caja';
const CASH_RECORDED = 'caja-registrada';
// Se escribe el valor total pagado por el artículo (lo de la factura); el sistema calcula el precio por unidad.
type Line = { id: string; itemId: string; quantity: string; unit: string; packageContent: string; lineTotal: string };
// Quita ceros de relleno de los decimales del servidor ("2.500000" → "2.5") para el formulario.
const decimalText = (value: string) => value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value;
type ExpenseDraft = { id: string; concept: string; category: string; lineTotal: string };
const newExpense = (): ExpenseDraft => ({ id: crypto.randomUUID(), concept: '', category: '', lineTotal: '' });
/** Primero se elige qué se registra: compra (entra al inventario) o gasto (no suma inventario). "mixta" solo para corregir una compra vieja que traía ambos. */
type PurchaseKind = 'compra' | 'gasto' | 'mixta';
const copyKind = (p: Purchase): PurchaseKind => p.lines.length && p.expenseLines?.length ? 'mixta' : p.lines.length ? 'compra' : 'gasto';
const newLine = (): Line => ({ id: crypto.randomUUID(), itemId: '', quantity: '', unit: '', packageContent: '', lineTotal: '' });
const decimalPattern = '(0|[1-9][0-9]{0,8})(\\.[0-9]{1,6})?';
const amount = (value: number | string) => new Intl.NumberFormat('es-CO', { maximumFractionDigits: 6 }).format(Number(value));

const paymentNames: Record<string, string> = { [CASH_DRAWER]: 'Efectivo de la caja', [CASH_RECORDED]: 'Efectivo de la caja (salida ya registrada)', efectivo: 'Efectivo guardado', transferencia: 'Transferencia', tarjeta: 'Tarjeta', otro: 'Otro' };
const paymentLabel = (method: string) => paymentNames[method] ?? method;
/** Nombre sin tildes ni mayúsculas, para avisar de proveedores repetidos. */
const foldName = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().replace(/\s+/g, ' ').toLowerCase();
const shortDate = (day: string) => new Date(day + 'T12:00:00-05:00').toLocaleDateString('es-CO', { timeZone: 'America/Bogota', day: 'numeric', month: 'short', year: 'numeric' });
const linesTotal = (rows: { lineTotal: string }[]) => rows.reduce((sum, row) => sum + Number(row.lineTotal), 0);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** La salida de caja de una compra anulada que la corregida puede tomar como pago. */
const reusableCash = (p: Purchase): RecordedCash | undefined => p.reusableCashMovementId
  ? { movementId: p.reusableCashMovementId, amount: p.paidAmount, reason: `Compra anulada a ${p.supplierName}`, occurredAt: `${p.purchasedOn}T12:00:00-05:00` } : undefined;
export function Purchases({ me, branchId }: { me: Me; branchId: string }) {
  const [suppliers, setSuppliers] = useState<Supplier[] | null>(null); const [items, setItems] = useState<Item[]>([]); const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [purchases, setPurchases] = useState<Purchase[] | null>(null); const [error, setError] = useState(''); const [dialog, setDialog] = useState<'supplier' | 'purchase' | null>(null);
  const [voiding, setVoiding] = useState<Purchase | null>(null); const [offerCopy, setOfferCopy] = useState<{ purchase: Purchase; cashReturned: boolean | null } | null>(null); const [copyFrom, setCopyFrom] = useState<Purchase | null>(null);
  const [range, setRange] = useState<PurchaseRange>('month'); const [customFrom, setCustomFrom] = useState(''); const [customTo, setCustomTo] = useState(''); const [supplierFilter, setSupplierFilter] = useState(''); const [search, setSearch] = useState('');
  const refreshId = useRef(0); const listRef = useRef<HTMLElement>(null);
  const canWrite = me.user.actions.includes('purchase.write');
  // Anular compras queda para Gerente y Dueño (Leo, 13-12-2026); el cajero solo registra.
  const canVoid = canWrite && me.user.role !== 'cashier';
  const canPayFromCash = canWrite && me.user.actions.includes('cash.movement');
  async function refresh() {
    const generation = ++refreshId.current;
    try {
      const [s, i, p, branch] = await Promise.all([
        allPages<Supplier>(`/suppliers?branchId=${branchId}`), allPages<Item>(`/items?branchId=${branchId}`), allPages<Purchase>(`/purchases?branchId=${branchId}`), api<BranchDetail>(`/branches/${branchId}`),
      ]);
      if (generation !== refreshId.current) return;
      setSuppliers([...s].sort((a, b) => a.name.localeCompare(b.name, 'es'))); setItems([...i].sort((a, b) => a.name.localeCompare(b.name, 'es'))); setPurchases(p); setWarehouses(branch.warehouses); setError('');
    } catch (e) { if (generation === refreshId.current) setError((e as Error).message); }
  }
  useEffect(() => { void refresh(); return () => { refreshId.current++; }; }, [branchId]);
  const needsSupplier = suppliers?.length === 0;
  const itemName = (id: string) => items.find(i => i.id === id)?.name ?? 'Artículo';
  // La API entrega las compras por id (aleatorio): se ordenan por fecha de compra y, el mismo día, por hora de registro.
  const sorted = [...(purchases ?? [])].sort((a, b) => b.purchasedOn.localeCompare(a.purchasedOn) || (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
  const bounds = purchaseRangeBounds(range, dashboardDates(new Date()).today, { from: customFrom, to: customTo });
  const inRange = (p: Purchase) => inPurchaseRange(p.purchasedOn, bounds);
  const rangeText = purchaseRangeText(range);
  const needle = foldName(search);
  const matches = (p: Purchase) => !needle || [p.supplierName, p.invoiceNumber ?? '', p.notes ?? '', ...p.lines.map(l => itemName(l.itemId)), ...(p.expenseLines ?? []).flatMap(e => [e.concept, e.category])].some(text => foldName(text).includes(needle));
  const visible = sorted.filter(p => inRange(p) && (!supplierFilter || p.supplierId === supplierFilter) && matches(p));
  const filtered = range !== 'all' || supplierFilter !== '' || needle !== '';
  const valid = visible.filter(p => !p.voided);
  const totals = { paid: valid.reduce((sum, p) => sum + Number(p.paidAmount), 0), items: valid.reduce((sum, p) => sum + linesTotal(p.lines), 0), expenses: valid.reduce((sum, p) => sum + linesTotal(p.expenseLines ?? []), 0) };
  const byPayment = [...valid.reduce((map, p) => map.set(p.paymentMethod, (map.get(p.paymentMethod) ?? 0) + Number(p.paidAmount)), new Map<string, number>())].sort((a, b) => b[1] - a[1]);
  const voidedCount = visible.length - valid.length;
  const supplierStats = (suppliers ?? []).map(s => {
    const own = sorted.filter(p => p.supplierId === s.id && !p.voided);
    return { ...s, count: own.length, total: own.reduce((sum, p) => sum + Number(p.paidAmount), 0), last: own[0]?.purchasedOn ?? null };
  });
  const showSupplier = (id: string) => { setSupplierFilter(id); setRange('all'); setSearch(''); listRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  const clearFilters = () => { setRange('all'); setSupplierFilter(''); setSearch(''); };
  const openPurchase = () => { setCopyFrom(null); setDialog('purchase'); };
  return <><Heading eyebrow="ABASTECIMIENTO" title="Compras y proveedores" action={canWrite && <div className="prerequisite-actions">
    <div className="row-actions">
      <button className={needsSupplier ? 'primary' : 'secondary'} onClick={() => setDialog('supplier')}>{needsSupplier ? 'Crear proveedor' : '+ Proveedor'}</button>
      <button className={needsSupplier ? 'secondary' : 'primary'} disabled={!suppliers?.length} aria-describedby={needsSupplier ? 'purchase-prerequisite' : undefined} onClick={openPurchase}>+ Registrar compra o gasto</button>
    </div>
    {needsSupplier && <small id="purchase-prerequisite">Crea un proveedor antes de registrar una compra.</small>}
  </div>}>Lo que se compra y se paga en esta sucursal: mercancía que entra al inventario y gastos (gas, transporte, reparaciones…).</Heading>
    {error && <Notice error>{error} <button className="text-button" onClick={() => void refresh()}>Reintentar consulta</button></Notice>}
    {purchases && purchases.length > 0 && <div className="summary-grid purchase-summary" aria-live="polite">
      <section className="stat-card"><span className="eyebrow">{rangeText ? `PAGADO ${rangeText.toUpperCase()}` : 'PAGADO EN TOTAL'}{supplierFilter || needle ? ' · CON FILTRO' : ''}</span><strong>{money(String(totals.paid), 0)}</strong>
        <p>{plural(valid.length, 'compra', 'compras')}{voidedCount > 0 && ` · ${plural(voidedCount, 'anulada', 'anuladas')} (no suman)`}</p>
        {byPayment.length > 0 && <dl className="purchase-by-payment">{byPayment.map(([method, value]) => <div key={method}><dt>{paymentLabel(method)}</dt><dd>{money(String(value), 0)}</dd></div>)}</dl>}</section>
      <section className="stat-card"><span className="eyebrow">MERCANCÍA AL INVENTARIO</span><strong>{money(String(totals.items), 0)}</strong><p>Artículos que entraron a la bodega.</p></section>
      <section className="stat-card"><span className="eyebrow">GASTOS</span><strong>{money(String(totals.expenses), 0)}</strong><p>No suman inventario; salen por categoría en Informes.</p></section>
    </div>}
    <section className="panel purchase-list" ref={listRef}><header className="section-heading"><h2>Compras registradas</h2><span className="muted">{filtered && purchases?.length && visible.length !== purchases.length ? `${visible.length} de ${plural(purchases.length, 'compra', 'compras')}` : plural(purchases?.length ?? 0, 'compra', 'compras')}{voidedCount > 0 && `, con ${plural(voidedCount, 'anulada', 'anuladas')}`}</span></header>
      {purchases && purchases.length > 0 && <div className="purchase-filters">
        <div className="purchase-range"><span id="purchase-range-label">Periodo</span><div className="report-ranges" role="group" aria-labelledby="purchase-range-label">{PURCHASE_RANGES.map(r => <button key={r.id} type="button" className="report-range" aria-pressed={range === r.id} onClick={() => { if (r.id === 'custom' && !customFrom && !customTo) { const day = dashboardDates(new Date()).today; setCustomFrom(day); setCustomTo(day); } setRange(r.id); }}>{r.label}</button>)}</div>
          {range === 'custom' && <div className="purchase-custom-range"><label>Desde<input type="date" value={customFrom} onChange={e => setCustomFrom(e.target.value)} /></label><label>Hasta<input type="date" value={customTo} onChange={e => setCustomTo(e.target.value)} /></label></div>}</div>
        <label>Proveedor<select value={supplierFilter} onChange={e => setSupplierFilter(e.target.value)}><option value="">Todos los proveedores</option>{(suppliers ?? []).map(s => <option value={s.id} key={s.id}>{s.name}</option>)}</select></label>
        <label>Buscar<input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Artículo, gasto, categoría o factura" /></label>
      </div>}
      {!purchases && !error && <p className="empty" role="status">Consultando compras…</p>}
      {purchases?.length === 0 && <div className="empty purchase-empty"><p>Aún no hay compras registradas en esta sucursal.</p>
        {canWrite && <p className="muted">{needsSupplier ? 'Empieza con «Crear proveedor»: la tienda, el distribuidor o quien te vende.' : 'Registra aquí la mercancía que compras —entra sola al inventario con su costo— y los gastos que pagas, como el gas o el transporte.'}</p>}
        {canWrite && suppliers && !needsSupplier && <button className="primary" onClick={openPurchase}>Registrar la primera compra</button>}</div>}
      {purchases && purchases.length > 0 && !visible.length && <div className="empty purchase-empty"><p>No hay compras con estos filtros{rangeText ? ` ${rangeText}` : ''}.</p><button className="secondary" onClick={clearFilters}>Ver todas las compras</button></div>}
      {visible.map(p => {
        const expenses = p.expenseLines ?? [];
        const warehouse = p.warehouseId ? warehouses.find(w => w.id === p.warehouseId)?.name ?? 'Bodega' : null;
        const detail = [p.lines.length > 0 && plural(p.lines.length, 'artículo', 'artículos'), expenses.length > 0 && plural(expenses.length, 'gasto', 'gastos')].filter(Boolean).join(' · ');
        // Una tarjeta por compra: proveedor y valor en la misma línea; el detalle es una lista que no se aprieta en el celular.
        return <article className={`purchase-row${p.voided ? ' purchase-voided' : ''}`} key={p.id}>
          <div className="purchase-row-head"><h2>{p.supplierName}</h2><strong className="operation-value">{p.voided ? <s>{money(p.paidAmount, 0)}</s> : money(p.paidAmount, 0)}</strong></div>
          <p className="purchase-meta">{p.voided && <span className="badge danger">Anulada</span>}<span>{shortDate(p.purchasedOn)}</span><span>{paymentLabel(p.paymentMethod)}</span><span>{warehouse ? `Entró a ${warehouse}` : 'Solo gastos, sin inventario'}</span>{p.invoiceNumber && <span>Factura {p.invoiceNumber}</span>}</p>
          {p.voided && <p className="purchase-void-note">Anulada el {date(p.voided.voidedAt)} por {p.voided.actorName}: {p.voided.reason}</p>}
          <details>
            <summary>Ver {detail}</summary>
            <ul className="purchase-lines">
              {p.lines.map(l => {
                const item = items.find(i => i.id === l.itemId);
                const quantity = Number(l.quantity);
                if (!item) return <li key={l.itemId}><div><strong>Artículo</strong><small>{amount(l.quantity)} {l.unit}</small></div><span>{money(l.lineTotal, 0)}</span></li>;
                const base = baseUnitName(item.baseUnit);
                const bought = `${amount(l.quantity)} ${purchaseUnitWord(l.unit, item.baseUnit, quantity)}${l.conversion ? ` de ${amount(l.conversion.factor)} ${base}` : ''}`;
                const same = l.unit === item.baseUnit;
                return <li key={l.itemId}><div><strong>{item.name}</strong><small>{bought}{!same && ` · entran ${amount(l.baseQuantity)} ${base}`} · {money(l.unitPrice, 2)} por {same ? base : purchaseUnitWord(l.unit, item.baseUnit, 1)}</small></div><span>{money(l.lineTotal, 0)}</span></li>;
              })}
              {expenses.map((expense, index) => <li key={`gasto-${index}`}><div><strong>{expense.concept}</strong><small><span className="badge">Gasto · {expense.category}</span></small></div><span>{money(expense.lineTotal, 0)}</span></li>)}
            </ul>
            {p.notes && <p>Nota: {p.notes}</p>}
            {p.createdAt && <p className="muted">Registrada el {date(p.createdAt)}</p>}
            {/* UX-1312-08: anular es una corrección poco frecuente; vive en el detalle de la compra y no compite con el total. */}
            {canVoid && !p.voided && <div className="row-actions purchase-detail-actions"><button className="text-button quiet-action" onClick={() => setVoiding(p)}><Icon name="warning"/>Anular compra</button></div>}
          </details>
          {canWrite && p.voided && <div className="row-actions"><button className="secondary" onClick={() => { setCopyFrom(p); setDialog('purchase'); }}>Registrar corregida</button></div>}
        </article>;
      })}
    </section>
    {suppliers && suppliers.length > 0 && <details className="panel purchase-suppliers"><summary><h2>Proveedores</h2><span className="muted">{plural(suppliers.length, 'proveedor', 'proveedores')}</span></summary>
      <ul className="purchase-supplier-list">{supplierStats.map(s => <li key={s.id}><div><strong>{s.name}</strong><small>{[s.document && `NIT ${s.document}`, s.contact].filter(Boolean).join(' · ') || 'Sin documento ni contacto'}</small></div>
        <div className="purchase-supplier-stats"><span>{s.count ? `${plural(s.count, 'compra', 'compras')} · ${money(String(s.total), 0)}` : 'Sin compras'}</span>{s.last && <small>Última: {shortDate(s.last)}</small>}</div>
        {s.count > 0 ? <button className="text-button" aria-label={`Ver compras de ${s.name}`} onClick={() => showSupplier(s.id)}>Ver compras</button> : <span />}</li>)}</ul></details>}
    {dialog === 'supplier' && <SupplierForm branchId={branchId} suppliers={suppliers ?? []} close={() => setDialog(null)} saved={async () => { setDialog(null); await refresh(); }} />}{dialog === 'purchase' && suppliers && suppliers.length > 0 && <PurchaseForm key={copyFrom?.id ?? 'new'} branchId={branchId} canPayFromCash={canPayFromCash} suppliers={suppliers} items={items} purchases={purchases ?? []} warehouses={warehouses} copyFrom={copyFrom} recordedCash={copyFrom ? reusableCash(copyFrom) : undefined} close={() => setDialog(null)} supplierCreated={refresh} saved={async () => { setDialog(null); setCopyFrom(null); await refresh(); }} />}
    {voiding && <VoidPurchaseForm branchId={branchId} purchase={voiding} items={items} close={() => setVoiding(null)} saved={async result => { const voided = voiding; setVoiding(null); await refresh(); setOfferCopy({ purchase: voided, cashReturned: voided.cashMovementId ? Boolean(result.cashReturned) : null }); }} />}
    {offerCopy && <Dialog className="operation-dialog" title="Compra anulada" onClose={() => setOfferCopy(null)}><p>La compra de {offerCopy.purchase.supplierName} quedó anulada y sus existencias se descontaron.</p>
      {offerCopy.cashReturned === true && <p>Los {money(offerCopy.purchase.paidAmount, 2)} volvieron al efectivo esperado del turno de caja.</p>}
      {offerCopy.cashReturned === false && <Notice>El turno de caja del que salió el efectivo ya se cerró, así que su cierre no cambia. Si la registras corregida, toma esa misma salida de caja sin sacar el dinero otra vez. Si el proveedor devuelve el dinero, regístralo en la Caja como ingreso.</Notice>}
      <p>Si quieres, regístrala de nuevo con los datos correctos; el formulario se abre con los datos de la compra anulada.</p>
      <div className="row-actions"><button className="secondary" onClick={() => setOfferCopy(null)}>Listo</button>{<button className="primary" onClick={() => { setCopyFrom(purchases?.find(p => p.id === offerCopy.purchase.id) ?? offerCopy.purchase); setOfferCopy(null); setDialog('purchase'); }}>Registrar corregida</button>}</div></Dialog>}</>;
}
function SupplierForm({ branchId, suppliers, close, saved }: { branchId: string; suppliers: Supplier[]; close: () => void; saved: (supplier: Supplier) => Promise<void> }) {
  const send = useBranchOperation(branchId); const [name, setName] = useState('');
  // Proveedores repetidos parten sus compras en dos listas: se avisa, sin impedirlo (puede haber dos con el mismo nombre).
  const twin = name.trim().length >= 2 ? suppliers.find(s => foldName(s.name) === foldName(name)) : undefined;
  return <Dialog className="operation-dialog" title="Nuevo proveedor" onClose={close}><SaveForm label="Guardar proveedor" onSave={async d => { await saved(await send('/suppliers', { name: formText(d, 'name'), document: formText(d, 'document'), contact: formText(d, 'contact'), reason: formText(d, 'reason') }) as Supplier); }}>
    <label>Nombre<input name="name" minLength={2} maxLength={100} required value={name} onChange={e => setName(e.target.value)} /></label>
    {twin && <Notice>Ya existe el proveedor «{twin.name}»{twin.document ? ` (NIT ${twin.document})` : ''}. Si es el mismo, cierra esta ventana y elígelo de la lista.</Notice>}<label>Documento / NIT (opcional)<input name="document" maxLength={160} /></label><label>Contacto (opcional)<input name="contact" maxLength={160} /></label><Reason auto="Alta de proveedor" />
  </SaveForm></Dialog>;
}
/** Precio por unidad base de la última compra no anulada de cada artículo, para avisar de valores fuera de lugar. */
function lastBasePrices(purchases: Purchase[]) {
  const prices = new Map<string, number>();
  const newest = [...purchases].sort((a, b) => b.purchasedOn.localeCompare(a.purchasedOn) || (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
  for (const p of newest) if (!p.voided) for (const l of p.lines) if (!prices.has(l.itemId) && Number(l.baseQuantity) > 0 && Number(l.lineTotal) > 0) prices.set(l.itemId, Number(l.lineTotal) / Number(l.baseQuantity));
  return prices;
}
/** Última unidad en que se compró cada artículo, para proponerla en la siguiente compra. */
function lastUnits(purchases: Purchase[]) {
  const units = new Map<string, Pick<Line, 'unit' | 'packageContent'>>();
  for (const p of purchases) for (const l of p.lines) units.set(l.itemId, { unit: l.unit, packageContent: l.conversion?.factor ?? '' });
  return units;
}
function VoidPurchaseForm({ branchId, purchase, items, close, saved }: { branchId: string; purchase: Purchase; items: Item[]; close: () => void; saved: (result: VoidResult) => Promise<void> }) {
  const send = useBranchOperation(branchId);
  return <Dialog className="operation-dialog" title="Anular compra" onClose={close}><SaveForm label="Anular compra" onSave={async d => { await saved(await send(`/purchases/${purchase.id}/void`, { reason: formText(d, 'reason') }) as VoidResult); }}>
    <p><strong>{purchase.supplierName}</strong> · {money(purchase.paidAmount, 2)}</p>
    <p>La compra queda en el historial marcada como anulada y deja de sumar en los informes. Se descuentan de la bodega las entradas que registró:</p>
    {purchase.lines.map(l => { const item = items.find(i => i.id === l.itemId); return <p key={l.itemId}>{item?.name ?? 'Artículo'}: −{amount(l.baseQuantity)} {item ? unitLabel(item.baseUnit) : ''}</p>; })}
    {!purchase.lines.length && <p className="muted">Esta compra no tiene entradas de inventario.</p>}
    {purchase.cashMovementId && <p>Se pagó con el efectivo de la caja: si ese turno sigue abierto, el dinero vuelve a su efectivo esperado. Si ya se cerró, el cierre no cambia.</p>}
    <p className="muted">No se puede deshacer. Si la compra era real pero con datos errados, después podrás registrarla de nuevo con los datos correctos.</p><Reason />
  </SaveForm></Dialog>;
}
function CashShiftField({ branchId }: { branchId: string }) {
  const [shifts, setShifts] = useState<CashShift[] | null>(null); const [error, setError] = useState('');
  useEffect(() => { let live = true; api<{ items: CashShift[] }>(`/purchases/cash-shifts?branchId=${branchId}`).then(r => { if (live) setShifts(r.items); }, e => { if (live) setError((e as Error).message); }); return () => { live = false; }; }, [branchId]);
  if (error) return <Notice error>{error}</Notice>;
  if (!shifts) return <p className="muted">Buscando el turno de caja abierto…</p>;
  const describe = (s: CashShift) => `${s.deviceName} · ${s.actorName} · abierto ${date(s.openedAt)} · efectivo esperado ${money(s.expectedCash)}`;
  if (!shifts.length) return <Notice error>No hay un turno de caja abierto en esta sucursal. Abre el turno en la Caja o elige otro medio de pago.</Notice>;
  return <>{shifts.length === 1
    ? <><p className="muted">El efectivo sale del turno de {describe(shifts[0]!)}. La salida aparece en la Caja como «Compra» y se descuenta del efectivo esperado; no la registres otra vez como gasto.</p><input type="hidden" name="cashShiftId" value={shifts[0]!.id} /></>
    : <label>Turno de caja<select name="cashShiftId" required defaultValue=""><option value="">Selecciona el turno</option>{shifts.map(s => <option value={s.id} key={s.id}>{describe(s)}</option>)}</select></label>}</>;
}
function PurchaseForm(props: { branchId: string; canPayFromCash: boolean; suppliers: Supplier[]; items: Item[]; purchases: Purchase[]; warehouses: Warehouse[]; copyFrom: Purchase | null; recordedCash?: RecordedCash; close: () => void; saved: () => Promise<void>; supplierCreated: () => Promise<void> }) {
  const [kind, setKind] = useState<PurchaseKind | null>(props.copyFrom ? copyKind(props.copyFrom) : null);
  if (!kind) return <Dialog className="operation-dialog" title="¿Qué vas a registrar?" onClose={props.close} focusSelector=".purchase-kind button">
    <div className="purchase-kind">
      <button type="button" aria-label="Compra" aria-describedby="purchase-kind-compra" onClick={() => setKind('compra')}><Icon name="package" /><strong>Compra</strong><span id="purchase-kind-compra">Mercancía o insumos que entran al inventario (leche, café, vasos…).</span></button>
      <button type="button" aria-label="Gasto" aria-describedby="purchase-kind-gasto" onClick={() => setKind('gasto')}><Icon name="receipt" /><strong>Gasto</strong><span id="purchase-kind-gasto">Gas, transporte, reparaciones, servicios… No suma inventario y sale en Informes por categoría.</span></button>
    </div>
  </Dialog>;
  return <PurchaseDetailsForm {...props} kind={kind} changeKind={props.copyFrom ? null : () => setKind(null)} />;
}
function PurchaseDetailsForm({ branchId, canPayFromCash, suppliers, items, purchases, warehouses, copyFrom, recordedCash, close, saved, supplierCreated, kind, changeKind }: { branchId: string; canPayFromCash: boolean; suppliers: Supplier[]; items: Item[]; purchases: Purchase[]; warehouses: Warehouse[]; copyFrom: Purchase | null; recordedCash?: RecordedCash; close: () => void; saved: () => Promise<void>; supplierCreated: () => Promise<void>; kind: PurchaseKind; changeKind: (() => void) | null }) {
  const withItems = kind !== 'gasto'; const withExpenses = kind !== 'compra';
  const [supplierId, setSupplierId] = useState(copyFrom?.supplierId ?? ''); const [addingSupplier, setAddingSupplier] = useState(false);
  const send = useBranchOperation(branchId); const [lines, setLines] = useState<Line[]>(() => copyFrom?.lines.length ? copyFrom.lines.map(l => ({ id: crypto.randomUUID(), itemId: l.itemId, quantity: decimalText(l.quantity),
    unit: l.unit, packageContent: l.conversion ? decimalText(l.conversion.factor) : '', lineTotal: copFieldValue(l.lineTotal) })) : withItems ? [{ ...newLine(), ...(recordedCash ? { lineTotal: copFieldValue(recordedCash.amount) } : {}) }] : []);
  const [expenses, setExpenses] = useState<ExpenseDraft[]>(() => copyFrom?.expenseLines?.length ? copyFrom.expenseLines.map(e => ({ id: crypto.randomUUID(), concept: e.concept, category: expenseCategoryFor(e.category)?.label ?? '', lineTotal: copFieldValue(e.lineTotal) })) : kind === 'gasto' ? [{ ...newExpense(), ...(recordedCash ? { concept: recordedCash.reason.slice(0, 120), lineTotal: copFieldValue(recordedCash.amount) } : {}) }] : []);
  const lineCount = lines.length + expenses.length;
  const defaultWarehouse = copyFrom?.warehouseId ?? warehouses.find(w => w.isDefault)?.id ?? warehouses[0]?.id ?? '';
  const previous = lastUnits(purchases);
  const lineSubtotal = (l: Line) => Number(normalizeCop(l.lineTotal)) || 0;
  const lastPrices = lastBasePrices(purchases);
  const itemsTotal = lines.reduce((sum, l) => sum + lineSubtotal(l), 0); const expensesTotal = expenses.reduce((sum, e) => sum + (Number(normalizeCop(e.lineTotal)) || 0), 0);
  const total = itemsTotal + expensesTotal;
  const onlyExpenses = lines.length === 0 && expenses.length > 0;
  const [paymentMethod, setPaymentMethod] = useState(recordedCash ? CASH_RECORDED : (copyFrom?.paymentMethod === CASH_DRAWER && !canPayFromCash) || copyFrom?.paymentMethod === CASH_RECORDED ? 'efectivo' : copyFrom?.paymentMethod ?? 'efectivo');
  const recordedDay = recordedCash && new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date(recordedCash.occurredAt));
  // Con una salida de caja ya registrada, lo que se reparte debe sumar exactamente esa salida.
  const pending = recordedCash ? Number(recordedCash.amount) - total : 0;
  const title = recordedCash && !copyFrom ? (kind === 'gasto' ? 'Corregir gasto de la caja' : 'Pasar a compra') : kind === 'gasto' ? (copyFrom ? 'Registrar gasto corregido' : 'Registrar gasto pagado') : copyFrom ? 'Registrar compra corregida' : 'Registrar compra';
  const paidLabel = kind === 'compra' ? 'Importe pagado (debe coincidir con los artículos)' : kind === 'gasto' ? 'Importe pagado (debe coincidir con los gastos)' : 'Importe pagado (debe coincidir con artículos y gastos)';
  return <Dialog className="operation-dialog" title={title} onClose={close}><SaveForm label={onlyExpenses ? 'Registrar gasto' : 'Registrar compra'} onSave={async d => {
    await send('/purchases', { supplierId: formText(d, 'supplierId'), ...(lines.length ? { warehouseId: formText(d, 'warehouseId') } : {}), ...(expenses.length ? { expenseLines: expenses.map(({ concept, category, lineTotal }) => ({ concept, category, lineTotal: normalizeCop(lineTotal) })) } : {}), purchasedOn: formText(d, 'purchasedOn'), paymentMethod, ...(paymentMethod === CASH_DRAWER ? { cashShiftId: formText(d, 'cashShiftId') } : {}), ...(paymentMethod === CASH_RECORDED && recordedCash ? { cashMovementId: recordedCash.movementId } : {}), paidAmount: formText(d, 'paidAmount'), reason: formText(d, 'reason'), lines: lines.map(l => {
      const base = items.find(i => i.id === l.itemId)?.baseUnit;
      return { itemId: l.itemId, quantity: l.quantity, unit: l.unit, conversion: base ? purchaseConversion(l.unit, base, l.packageContent) : null, lineTotal: normalizeCop(l.lineTotal) };
    }) }); await saved();
  }}>
    {changeKind && <p className="purchase-kind-current">{kind === 'gasto' ? <>Gasto: <span className="muted">no suma inventario.</span></> : <>Compra: <span className="muted">entra al inventario.</span></>} <button type="button" className="text-button" onClick={changeKind}>{kind === 'gasto' ? 'Es una compra' : 'Es un gasto'}</button></p>}
    <div className="fields"><div className="purchase-supplier-field"><label>{kind === 'gasto' ? 'Proveedor (a quién se pagó)' : 'Proveedor'}<select name="supplierId" value={supplierId} onChange={e => setSupplierId(e.target.value)} required><option value="">Selecciona un proveedor</option>{suppliers.map(s => <option value={s.id} key={s.id}>{s.name}</option>)}</select></label><button type="button" className="text-button" onClick={() => setAddingSupplier(true)}>+ Nuevo proveedor</button></div><label>{kind === 'gasto' ? 'Fecha del gasto' : 'Fecha de compra'}<input name="purchasedOn" type="date" defaultValue={copyFrom?.purchasedOn ?? recordedDay ?? dashboardDates(new Date()).today} required /></label>{recordedCash ? <div className="purchase-payment purchase-recorded-cash"><span>Medio de pago</span><strong>Efectivo que ya salió de la caja</strong></div> : <label className="purchase-payment">Medio de pago<select name="paymentMethod" value={paymentMethod} onChange={e => setPaymentMethod(e.target.value)}>{canPayFromCash && <option value={CASH_DRAWER}>Efectivo de la caja (turno abierto)</option>}<option value="efectivo">Efectivo guardado (no sale de la caja)</option><option value="transferencia">Transferencia</option><option value="tarjeta">Tarjeta</option><option value="otro">Otro</option></select></label>}
      {/* Una bodega por sucursal: solo se pregunta cuando hay más de una. */}
      {lines.length > 0 && (warehouses.length > 1 ? <label>Bodega de entrada<select name="warehouseId" defaultValue={defaultWarehouse} required>{warehouses.map(w => <option value={w.id} key={w.id}>{w.name}</option>)}</select></label> : <input type="hidden" name="warehouseId" value={defaultWarehouse} />)}</div>
    {paymentMethod === CASH_DRAWER && <CashShiftField branchId={branchId} />}
    {recordedCash && <Notice>Corrige la salida de caja «{recordedCash.reason}» del {date(recordedCash.occurredAt)} por {money(recordedCash.amount, 0)}. El dinero ya salió de la caja: no se descuenta otra vez y esa salida deja de contar como gasto. Reparte el valor entre los artículos que se compraron.</Notice>}
    {lines.map((line, index) => {
      const item = items.find(i => i.id === line.itemId);
      const set = (next: Partial<Line>) => setLines(lines.map(l => l.id === line.id ? { ...l, ...next } : l));
      const n = index + 1;
      const unitName = item ? purchaseUnitName(line.unit, item.baseUnit) : '';
      const preview = item && purchasePreview({ ...line, lineTotal: normalizeCop(line.lineTotal) }, item.baseUnit);
      const last = item && lastPrices.get(item.id);
      return <section className="recipe-line" key={line.id}>
        <div className="fields">
          <ItemPicker label={<>Artículo<span className="visually-hidden"> {n}</span></>} name={`Artículo ${n}`} items={items} value={line.itemId} onChange={itemId => {
            const next = items.find(i => i.id === itemId);
            const last = next && previous.get(next.id);
            const usable = last && purchaseUnits(next.baseUnit).some(u => u.value === last.unit);
            set({ itemId, ...(usable ? last : { unit: next?.baseUnit ?? '', packageContent: '' }) });
          }} />
          <label><span>Unidad de compra<span className="visually-hidden"> {n}</span></span><select value={line.unit} disabled={!item} required onChange={e => set({ unit: e.target.value })}>{item ? purchaseUnits(item.baseUnit).map(u => <option value={u.value} key={u.value}>{u.label}</option>) : <option value="">Elige el artículo</option>}</select></label>
          {item && line.unit === PACKAGE_UNIT && <label><span>Contenido por paquete<span className="visually-hidden"> {n}</span> ({baseUnitName(item.baseUnit)})</span><input value={line.packageContent} inputMode="decimal" pattern={decimalPattern} required onChange={e => set({ packageContent: e.target.value })} /></label>}
          <label><span>Cantidad<span className="visually-hidden"> {n}</span>{unitName && ` (${unitName})`}</span><input value={line.quantity} inputMode="decimal" pattern={decimalPattern} required aria-invalid={quantityHasText(line.quantity) || undefined} onChange={e => set({ quantity: e.target.value.replace(',', '.') })} /></label>
          <label><span>Valor pagado<span className="visually-hidden"> {n}</span> (COP)</span><input value={line.lineTotal} inputMode="decimal" pattern="(0|[1-9][0-9]{0,11}|[1-9][0-9]{0,2}(\.[0-9]{3})+)(,[0-9]{1,2})?" required placeholder="Lo que dice la factura" title="Valor total en pesos: escribe 14000 y se mostrará 14.000." autoComplete="off" onChange={e => set({ lineTotal: formatCopInput(e.target.value) })} /></label>
        </div>
        {quantityHasText(line.quantity) && <p className="field-error" role="alert">Escribe solo el número. La unidad (libra, kg, litro, paquete…) se elige en «Unidad de compra».</p>}
        {preview && last && (preview.basePrice > last * 3 || preview.basePrice < last / 3) && <p className="field-error" role="alert">Revisa este artículo: sale a {money(String(preview.basePrice), 2)} por {baseUnitName(item!.baseUnit)} y la compra anterior fue a {money(String(last), 2)}. ¿La cantidad y la unidad están bien?</p>}
        <div className="row-actions purchase-line-footer"><span className="muted">Subtotal: {money(String(lineSubtotal(line)), 2)}</span>{lineCount > 1 && <button type="button" className="secondary" onClick={() => setLines(lines.filter(l => l.id !== line.id))}>Quitar</button>}</div>
        {item && <p className="muted" data-testid={`purchase-entry-${n}`}>{preview
          ? <>Entran {amount(preview.baseQuantity)} {baseUnitName(item.baseUnit)} al inventario{line.unit !== item.baseUnit && <> · {money(preview.unitPrice, 2)} por {unitName}</>} · el costo del artículo pasa a {money(String(preview.basePrice), 2)} por {baseUnitName(item.baseUnit)}.</>
          : <>Escribe cuánto llegó y el valor total que pagaste por este artículo. El sistema calcula el precio por {baseUnitName(item.baseUnit)}.</>}</p>}
      </section>;
    })}
    {expenses.map((expense, index) => {
      const n = index + 1;
      const set = (next: Partial<ExpenseDraft>) => setExpenses(expenses.map(e => e.id === expense.id ? { ...e, ...next } : e));
      return <section className="recipe-line" key={expense.id}>
        <div className="fields">
          <label><span>Concepto<span className="visually-hidden"> del gasto {n}</span></span><input value={expense.concept} minLength={2} maxLength={120} required placeholder="Ej.: pipeta de gas" onChange={e => set({ concept: e.target.value })} /></label>
          <label><span>Categoría<span className="visually-hidden"> {n}</span></span><select value={expense.category} required onChange={e => set({ category: e.target.value })}><option value="">Elige la categoría</option><optgroup label="Gastos operacionales">{EXPENSE_CATEGORIES.filter(c => c.operational).map(c => <option value={c.label} key={c.key}>{c.label}</option>)}</optgroup><optgroup label="Gastos no operacionales">{EXPENSE_CATEGORIES.filter(c => !c.operational).map(c => <option value={c.label} key={c.key}>{c.label}</option>)}</optgroup></select></label>
          <label><span>Valor<span className="visually-hidden"> {n}</span> (COP)</span><input value={expense.lineTotal} inputMode="decimal" pattern="(0|[1-9][0-9]{0,11}|[1-9][0-9]{0,2}(\.[0-9]{3})+)(,[0-9]{1,2})?" required title="Valor total en pesos: escribe 14000 y se mostrará 14.000." autoComplete="off" onChange={e => set({ lineTotal: formatCopInput(e.target.value) })} /></label>
        </div>
        <div className="row-actions">{lineCount > 1 && <button type="button" className="secondary" onClick={() => setExpenses(expenses.filter(e => e.id !== expense.id))}>Quitar</button>}</div>
      </section>;
    })}
    <div className="row-actions">{withItems && <button type="button" className="secondary" onClick={() => setLines([...lines, newLine()])}>+ Agregar artículo</button>}{withExpenses && <button type="button" className="secondary" onClick={() => setExpenses([...expenses, newExpense()])}>+ Agregar gasto</button>}</div>
    <dl className="purchase-total">{kind === 'mixta' && lines.length > 0 && <div><dt>Artículos</dt><dd>{money(String(itemsTotal), 2)}</dd></div>}{kind === 'mixta' && expenses.length > 0 && <div><dt>Gastos</dt><dd>{money(String(expensesTotal), 2)}</dd></div>}<div><dt>Total</dt><dd>{money(String(total), 2)}</dd></div></dl>
    {recordedCash && Math.abs(pending) >= 0.005 && <p className="field-error" role="alert">{pending > 0 ? `Faltan ${money(String(pending), 2)} por repartir` : `Te pasaste por ${money(String(-pending), 2)}`}: el total debe ser igual a la salida de caja ({money(recordedCash.amount, 0)}).</p>}
    <DecimalField key={`paid-${total}`} money label={paidLabel} name="paidAmount" initial={Number.isFinite(total) ? String(total) : ''} /><Reason auto="Registro de compra" />
  </SaveForm>{addingSupplier && <SupplierForm branchId={branchId} suppliers={suppliers} close={() => setAddingSupplier(false)} saved={async supplier => { await supplierCreated(); setSupplierId(supplier.id); setAddingSupplier(false); }} />}</Dialog>;
}

/** "Pasar a compra" desde Clasificar: carga proveedores, artículos y bodegas de la sucursal de la salida de caja. */
export function RecordedCashPurchase({ branchId, recordedCash, close, saved }: { branchId: string; recordedCash: RecordedCash; close: () => void; saved: () => void }) {
  const [data, setData] = useState<{ suppliers: Supplier[]; items: Item[]; purchases: Purchase[]; warehouses: Warehouse[] } | null>(null); const [error, setError] = useState('');
  async function load() {
    try {
      const [s, i, p, branch] = await Promise.all([
        allPages<Supplier>(`/suppliers?branchId=${branchId}`), allPages<Item>(`/items?branchId=${branchId}`), allPages<Purchase>(`/purchases?branchId=${branchId}`), api<BranchDetail>(`/branches/${branchId}`),
      ]);
      setData({ suppliers: [...s].sort((a, b) => a.name.localeCompare(b.name, 'es')), items: [...i].sort((a, b) => a.name.localeCompare(b.name, 'es')), purchases: p, warehouses: branch.warehouses });
    } catch (e) { setError((e as Error).message); }
  }
  useEffect(() => { void load(); }, [branchId]);
  if (error || !data) return <Dialog className="operation-dialog" title="Pasar a compra" onClose={close}>{error ? <Notice error>{error}</Notice> : <p className="muted">Cargando proveedores y artículos…</p>}</Dialog>;
  if (!data.suppliers.length) return <SupplierForm branchId={branchId} suppliers={[]} close={close} saved={async () => { await load(); }} />;
  return <PurchaseForm branchId={branchId} canPayFromCash={false} suppliers={data.suppliers} items={data.items} purchases={data.purchases} warehouses={data.warehouses} copyFrom={null} recordedCash={recordedCash}
    close={close} supplierCreated={load} saved={async () => saved()} />;
}
