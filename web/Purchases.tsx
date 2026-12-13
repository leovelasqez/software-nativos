import { Icon } from './Icon.tsx';
import { useEffect, useRef, useState } from 'react';
import { dashboardDates } from '../src/dashboard.ts';
import { allPages, api, date } from './api.ts';
import { useBranchOperation } from './useBranchOperation.ts';
import { formText, money, unitLabel } from './format.ts';
import type { BranchDetail, Me, Warehouse } from './api.ts';
import type { Item } from '../src/catalog.ts';
import { DecimalField, Dialog, Heading, Notice, Reason, SaveForm } from './components.tsx';
import { PACKAGE_UNIT, baseUnitName, purchaseConversion, purchasePreview, purchaseUnitName, purchaseUnits } from '../src/purchase-units.ts';

type Supplier = { id: string; name: string; document: string | null; contact: string | null };
type Purchase = {
  id: string; supplierId: string; supplierName: string; warehouseId: string; purchasedOn: string; paymentMethod: string; paidAmount: string;
  lines: { itemId: string; quantity: string; unit: string; conversion?: { factor: string; source: string } | null; baseQuantity: string; unitPrice: string; lineTotal: string }[];
  expenseLines?: { concept: string; category: string; lineTotal: string }[];
  voided: { reason: string; voidedAt: string; actorName: string } | null;
  /** Pagada con el efectivo de la caja: la salida quedó en ese turno. */
  cashShiftId?: string; cashMovementId?: string;
};
type CashShift = { id: string; deviceName: string; actorName: string; openedAt: string; expectedCash: string };
type VoidResult = { cashReturned?: { shiftId: string; movementId: string } | null };
// "caja" es el medio en que la compra saca el efectivo del turno abierto (un solo registro).
const CASH_DRAWER = 'caja';
const paymentLabel = (method: string) => method === CASH_DRAWER ? 'EFECTIVO DE LA CAJA' : method.toUpperCase();
type Line = { id: string; itemId: string; quantity: string; unit: string; packageContent: string; unitPrice: string };
// Quita ceros de relleno de los decimales del servidor ("2.500000" → "2.5") para el formulario.
const decimalText = (value: string) => value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value;
type ExpenseDraft = { id: string; concept: string; category: string; lineTotal: string };
const newExpense = (): ExpenseDraft => ({ id: crypto.randomUUID(), concept: '', category: '', lineTotal: '' });
const newLine = (): Line => ({ id: crypto.randomUUID(), itemId: '', quantity: '', unit: '', packageContent: '', unitPrice: '' });
const decimalPattern = '(0|[1-9][0-9]{0,8})(\\.[0-9]{1,6})?';
const amount = (value: number | string) => new Intl.NumberFormat('es-CO', { maximumFractionDigits: 6 }).format(Number(value));

export function Purchases({ me, branchId }: { me: Me; branchId: string }) {
  const [suppliers, setSuppliers] = useState<Supplier[] | null>(null); const [items, setItems] = useState<Item[]>([]); const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [purchases, setPurchases] = useState<Purchase[]>([]); const [error, setError] = useState(''); const [dialog, setDialog] = useState<'supplier' | 'purchase' | null>(null);
  const [voiding, setVoiding] = useState<Purchase | null>(null); const [offerCopy, setOfferCopy] = useState<{ purchase: Purchase; cashReturned: boolean | null } | null>(null); const [copyFrom, setCopyFrom] = useState<Purchase | null>(null);
  const refreshId = useRef(0);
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
      setSuppliers(s); setItems(i); setPurchases(p); setWarehouses(branch.warehouses); setError('');
    } catch (e) { if (generation === refreshId.current) setError((e as Error).message); }
  }
  useEffect(() => { void refresh(); return () => { refreshId.current++; }; }, [branchId]);
  const needsSupplier = suppliers?.length === 0;
  return <><Heading eyebrow="ABASTECIMIENTO" title="Compras y proveedores" action={canWrite && <div className="prerequisite-actions">
    <div className="row-actions">
      <button className={needsSupplier ? 'primary' : 'secondary'} onClick={() => setDialog('supplier')}>{needsSupplier ? 'Crear proveedor' : '+ Proveedor'}</button>
      <button className={needsSupplier ? 'secondary' : 'primary'} disabled={!suppliers?.length} aria-describedby={needsSupplier ? 'purchase-prerequisite' : undefined} onClick={() => { setCopyFrom(null); setDialog('purchase'); }}>+ Registrar compra</button>
    </div>
    {needsSupplier && <small id="purchase-prerequisite">Crea un proveedor antes de registrar una compra.</small>}
  </div>}>Compras y gastos pagados de esta sucursal, con sus entradas de inventario.</Heading>
    {error && <Notice error>{error} <button className="text-button" onClick={() => void refresh()}>Reintentar consulta</button></Notice>}<section className="panel"><header className="section-heading"><h2>Compras registradas</h2><span className="muted">{purchases.length} {purchases.length === 1 ? 'compra' : 'compras'}</span></header>
      {!purchases.length && <p className="empty">Aún no hay compras registradas en esta sucursal.</p>}
      {[...purchases].reverse().map(p => {
        const expenses = p.expenseLines ?? [];
        return <article className={`catalog-row operation-value-row${p.voided ? ' purchase-voided' : ''}`} key={p.id}><div><span className="eyebrow">{paymentLabel(p.paymentMethod)}{p.voided && ' · ANULADA'}</span><h2>{p.supplierName}</h2>
          <p>{new Date(p.purchasedOn + 'T12:00:00-05:00').toLocaleDateString('es-CO', { timeZone: 'America/Bogota', day: 'numeric', month: 'numeric', year: 'numeric' })} · {p.warehouseId ? warehouses.find(w => w.id === p.warehouseId)?.name ?? 'Bodega' : 'Solo gastos, sin inventario'}</p>
          <details>
            <summary>Ver {[p.lines.length > 0 && `${p.lines.length} ${p.lines.length === 1 ? 'artículo' : 'artículos'}`, expenses.length > 0 && `${expenses.length} ${expenses.length === 1 ? 'gasto' : 'gastos'}`].filter(Boolean).join(' · ')}</summary>
            {p.lines.map(l => {
              const item = items.find(i => i.id === l.itemId);
              const bought = item ? purchaseUnitName(l.unit, item.baseUnit) : l.unit;
              return <p key={l.itemId}>{item?.name ?? 'Artículo'}: {amount(l.quantity)} {bought}{l.conversion && ` de ${amount(l.conversion.factor)} ${item ? baseUnitName(item.baseUnit) : ''}`} · entrada {amount(l.baseQuantity)} {item ? baseUnitName(item.baseUnit) : 'base'} · {money(l.lineTotal, 2)}</p>;
            })}
            {expenses.map((expense, index) => <p key={index}>{expense.concept} · {expense.category} · {money(expense.lineTotal, 2)}</p>)}
            {/* UX-1312-08: anular es una corrección poco frecuente; vive en el detalle de la compra y no compite con el total. */}
            {canVoid && !p.voided && <div className="row-actions purchase-detail-actions"><button className="text-button quiet-action" onClick={() => setVoiding(p)}><Icon name="warning"/>Anular compra</button></div>}
          </details>
          {p.voided && <p className="muted">Anulada el {date(p.voided.voidedAt)} por {p.voided.actorName}: {p.voided.reason}</p>}
          {canWrite && p.voided && <div className="row-actions"><button className="secondary" onClick={() => { setCopyFrom(p); setDialog('purchase'); }}>Registrar corregida</button></div>}
        </div><strong className="operation-value">{p.voided ? <s>{money(p.paidAmount, 2)}</s> : money(p.paidAmount, 2)}</strong>
        </article>;
      })}
    </section>{dialog === 'supplier' && <SupplierForm branchId={branchId} close={() => setDialog(null)} saved={async () => { setDialog(null); await refresh(); }} />}{dialog === 'purchase' && suppliers && suppliers.length > 0 && <PurchaseForm key={copyFrom?.id ?? 'new'} branchId={branchId} canPayFromCash={canPayFromCash} suppliers={suppliers} items={items} purchases={purchases} warehouses={warehouses} copyFrom={copyFrom} close={() => setDialog(null)} saved={async () => { setDialog(null); setCopyFrom(null); await refresh(); }} />}
    {voiding && <VoidPurchaseForm branchId={branchId} purchase={voiding} items={items} close={() => setVoiding(null)} saved={async result => { const voided = voiding; setVoiding(null); await refresh(); setOfferCopy({ purchase: voided, cashReturned: voided.cashMovementId ? Boolean(result.cashReturned) : null }); }} />}
    {offerCopy && <Dialog className="operation-dialog" title="Compra anulada" onClose={() => setOfferCopy(null)}><p>La compra de {offerCopy.purchase.supplierName} quedó anulada y sus existencias se descontaron.</p>
      {offerCopy.cashReturned === true && <p>Los {money(offerCopy.purchase.paidAmount, 2)} volvieron al efectivo esperado del turno de caja.</p>}
      {offerCopy.cashReturned === false && <Notice>El turno de caja del que salió el efectivo ya se cerró, así que su cierre no cambia. Si el proveedor devuelve el dinero, regístralo en la Caja como ingreso.</Notice>}
      <p>Si quieres, regístrala de nuevo con los datos correctos; el formulario se abre con los datos de la compra anulada.</p>
      <div className="row-actions"><button className="secondary" onClick={() => setOfferCopy(null)}>Listo</button>{<button className="primary" onClick={() => { setCopyFrom(offerCopy.purchase); setOfferCopy(null); setDialog('purchase'); }}>Registrar corregida</button>}</div></Dialog>}</>;
}
function SupplierForm({ branchId, close, saved }: { branchId: string; close: () => void; saved: () => Promise<void> }) {
  const send = useBranchOperation(branchId);
  return <Dialog className="operation-dialog" title="Nuevo proveedor" onClose={close}><SaveForm label="Guardar proveedor" onSave={async d => { await send('/suppliers', { name: formText(d, 'name'), document: formText(d, 'document'), contact: formText(d, 'contact'), reason: formText(d, 'reason') }); await saved(); }}>
    <label>Nombre<input name="name" minLength={2} maxLength={100} required /></label><label>Documento / NIT (opcional)<input name="document" maxLength={160} /></label><label>Contacto (opcional)<input name="contact" maxLength={160} /></label><Reason />
  </SaveForm></Dialog>;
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
function PurchaseForm({ branchId, canPayFromCash, suppliers, items, purchases, warehouses, copyFrom, close, saved }: { branchId: string; canPayFromCash: boolean; suppliers: Supplier[]; items: Item[]; purchases: Purchase[]; warehouses: Warehouse[]; copyFrom: Purchase | null; close: () => void; saved: () => Promise<void> }) {
  const send = useBranchOperation(branchId); const [lines, setLines] = useState<Line[]>(() => copyFrom?.lines.length ? copyFrom.lines.map(l => ({ id: crypto.randomUUID(), itemId: l.itemId, quantity: decimalText(l.quantity),
    unit: l.unit, packageContent: l.conversion ? decimalText(l.conversion.factor) : '', unitPrice: decimalText(l.unitPrice) })) : copyFrom?.expenseLines?.length ? [] : [newLine()]);
  const [expenses, setExpenses] = useState<ExpenseDraft[]>(() => (copyFrom?.expenseLines ?? []).map(e => ({ id: crypto.randomUUID(), concept: e.concept, category: e.category, lineTotal: decimalText(e.lineTotal) })));
  const categories = [...new Set(purchases.flatMap(p => (p.expenseLines ?? []).map(e => e.category)))].sort();
  const lineCount = lines.length + expenses.length;
  const defaultWarehouse = copyFrom?.warehouseId ?? warehouses.find(w => w.isDefault)?.id ?? warehouses[0]?.id ?? '';
  const previous = lastUnits(purchases);
  const total = lines.reduce((sum, l) => sum + (Number(l.quantity) || 0) * (Number(l.unitPrice) || 0), 0) + expenses.reduce((sum, e) => sum + (Number(e.lineTotal) || 0), 0);
  const [paymentMethod, setPaymentMethod] = useState(copyFrom?.paymentMethod === CASH_DRAWER && !canPayFromCash ? 'efectivo' : copyFrom?.paymentMethod ?? 'efectivo');
  return <Dialog className="operation-dialog" title={copyFrom ? 'Registrar compra corregida' : 'Registrar compra o gasto pagado'} onClose={close}><SaveForm label="Registrar compra" onSave={async d => {
    await send('/purchases', { supplierId: formText(d, 'supplierId'), ...(lines.length ? { warehouseId: formText(d, 'warehouseId') } : {}), ...(expenses.length ? { expenseLines: expenses.map(({ concept, category, lineTotal }) => ({ concept, category, lineTotal })) } : {}), purchasedOn: formText(d, 'purchasedOn'), paymentMethod, ...(paymentMethod === CASH_DRAWER ? { cashShiftId: formText(d, 'cashShiftId') } : {}), paidAmount: formText(d, 'paidAmount'), reason: formText(d, 'reason'), lines: lines.map(l => {
      const base = items.find(i => i.id === l.itemId)?.baseUnit;
      return { itemId: l.itemId, quantity: l.quantity, unit: l.unit, conversion: base ? purchaseConversion(l.unit, base, l.packageContent) : null, unitPrice: l.unitPrice };
    }) }); await saved();
  }}>
    <div className="fields"><label>Proveedor<select name="supplierId" defaultValue={copyFrom?.supplierId ?? ''} required><option value="">Selecciona un proveedor</option>{suppliers.map(s => <option value={s.id} key={s.id}>{s.name}</option>)}</select></label>{lines.length > 0 && <label>Bodega de entrada<select name="warehouseId" defaultValue={defaultWarehouse} required>{warehouses.map(w => <option value={w.id} key={w.id}>{w.name}</option>)}</select></label>}<label>Fecha de compra<input name="purchasedOn" type="date" defaultValue={copyFrom?.purchasedOn ?? dashboardDates(new Date()).today} required /></label><label>Medio de pago<select name="paymentMethod" value={paymentMethod} onChange={e => setPaymentMethod(e.target.value)}>{canPayFromCash && <option value={CASH_DRAWER}>Efectivo de la caja (turno abierto)</option>}<option value="efectivo">Efectivo guardado (no sale de la caja)</option><option value="transferencia">Transferencia</option><option value="tarjeta">Tarjeta</option><option value="otro">Otro</option></select></label></div>
    {paymentMethod === CASH_DRAWER && <CashShiftField branchId={branchId} />}
    {lines.map((line, index) => {
      const item = items.find(i => i.id === line.itemId);
      const set = (next: Partial<Line>) => setLines(lines.map(l => l.id === line.id ? { ...l, ...next } : l));
      const n = index + 1;
      const unitName = item ? purchaseUnitName(line.unit, item.baseUnit) : '';
      const preview = item && purchasePreview(line, item.baseUnit);
      return <section className="recipe-line" key={line.id}>
        <div className="fields">
          <label>Artículo {n}<select value={line.itemId} required onChange={e => {
            const next = items.find(i => i.id === e.target.value);
            const last = next && previous.get(next.id);
            const usable = last && purchaseUnits(next.baseUnit).some(u => u.value === last.unit);
            set({ itemId: e.target.value, ...(usable ? last : { unit: next?.baseUnit ?? '', packageContent: '' }) });
          }}><option value="">Selecciona un artículo</option>{items.map(i => <option value={i.id} key={i.id}>{i.name} ({unitLabel(i.baseUnit)})</option>)}</select></label>
          <label>Compra en {n}<select value={line.unit} disabled={!item} required onChange={e => set({ unit: e.target.value })}>{item ? purchaseUnits(item.baseUnit).map(u => <option value={u.value} key={u.value}>{u.label}</option>) : <option value="">Elige el artículo</option>}</select></label>
          {item && line.unit === PACKAGE_UNIT && <label>Contenido por paquete {n} ({baseUnitName(item.baseUnit)})<input value={line.packageContent} inputMode="decimal" pattern={decimalPattern} required onChange={e => set({ packageContent: e.target.value })} /></label>}
          <label>Cantidad {n}{unitName && ` (${unitName})`}<input value={line.quantity} inputMode="decimal" pattern={decimalPattern} required onChange={e => set({ quantity: e.target.value })} /></label>
          <label>Precio por {unitName || 'unidad'} {n} (COP)<input value={line.unitPrice} inputMode="decimal" pattern={decimalPattern} required onChange={e => set({ unitPrice: e.target.value })} /></label>
        </div>
        <div className="row-actions">{lineCount > 1 && <button type="button" className="secondary" onClick={() => setLines(lines.filter(l => l.id !== line.id))}>Quitar</button>}</div>
        {item && <p className="muted" data-testid={`purchase-entry-${n}`}>{preview
          ? <>Entran {amount(preview.baseQuantity)} {baseUnitName(item.baseUnit)} al inventario{Number(line.unitPrice) > 0 && <> · el costo del artículo pasa a {money(String(preview.basePrice), 2)} por {baseUnitName(item.baseUnit)}</>}.</>
          : <>El inventario se lleva en {baseUnitName(item.baseUnit)}; el sistema convierte la cantidad al guardar y el costo del artículo pasa a ser el precio de esta compra por {baseUnitName(item.baseUnit)}.</>}</p>}
      </section>;
    })}
    {expenses.map((expense, index) => {
      const n = index + 1;
      const set = (next: Partial<ExpenseDraft>) => setExpenses(expenses.map(e => e.id === expense.id ? { ...e, ...next } : e));
      return <section className="recipe-line" key={expense.id}>
        <div className="fields">
          <label>Gasto {n}: concepto<input value={expense.concept} minLength={2} maxLength={120} required placeholder="Ej.: pipeta de gas" onChange={e => set({ concept: e.target.value })} /></label>
          <label>Categoría {n}<input value={expense.category} minLength={2} maxLength={60} required list="expense-categories" placeholder="Ej.: Servicios" onChange={e => set({ category: e.target.value })} /></label>
          <label>Valor {n} (COP)<input value={expense.lineTotal} inputMode="decimal" pattern={decimalPattern} required onChange={e => set({ lineTotal: e.target.value })} /></label>
        </div>
        <div className="row-actions">{lineCount > 1 && <button type="button" className="secondary" onClick={() => setExpenses(expenses.filter(e => e.id !== expense.id))}>Quitar</button>}</div>
      </section>;
    })}
    <datalist id="expense-categories">{categories.map(c => <option value={c} key={c} />)}</datalist>
    <p className="muted">Los gastos (gas, transporte, reparaciones…) no suman inventario; quedan en los informes por categoría.</p>
    <div className="row-actions"><button type="button" className="secondary" onClick={() => setLines([...lines, newLine()])}>+ Agregar artículo</button><button type="button" className="secondary" onClick={() => setExpenses([...expenses, newExpense()])}>+ Agregar gasto</button></div><DecimalField key={`paid-${total}`} money label="Importe pagado (debe coincidir con artículos y gastos)" name="paidAmount" initial={Number.isFinite(total) ? String(total) : ''} /><p className="muted">Suma de líneas actual: {money(String(total), 2)}. El importe se valida en el servidor.</p><Reason />
  </SaveForm></Dialog>;
}
