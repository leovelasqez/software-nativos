import { money, when, adminAvailable } from './format.ts';
import { ShiftReceiptDialog } from './ShiftReceipt.tsx';
import { RemoteShift } from './RemoteShift.tsx';
import type { ShiftReceipt, ShiftPreview } from '../src/shift-receipt.ts';
import {browserCall} from './offline/engine.ts';
import type { OrderPreview } from './offline/engine.ts';
import './offline/register.ts';
import './theme.css';
import { Icon } from './Icon.tsx';
import { OrderTabs } from './OrderTabs.tsx';
import { PreBillDialog } from './PreBill.tsx';
import { ComandaDialog } from './Comanda.tsx';
import { unsentUnits, type ComandaRecord } from '../src/comanda.ts';
import { orderTabLabel } from './order-navigation.ts';
import type { LoyaltyCache } from '../src/loyalty.ts';
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api } from './api.ts';
import { DecimalField, Logo, ThemeToggle, Notice, SaveForm, Dialog, Heading, usePageStart } from './components.tsx';
import type { Snapshot, CashMovement } from '../src/pos-domain.ts';
import * as Forms from './OrderForms.tsx';
import { decimal, formatted } from '../src/catalog.ts';
import { canCorrectCashMovement, roundPeso } from '../src/pos-domain.ts';
import { methods, checkoutSellers, matchesSearch, addProductLine, pendingPointsText, sortProducts } from './pos-ui.ts';
import { emptyLine, upgradeOrder, describeLine } from '../src/orders-domain.ts';
import type { Adjustment, OrderV2, LineV2, Customer, CommandEvent, SaleV2, RefundV2, PaymentCorrection } from '../src/orders-domain.ts';
type State = { offlinePasswordReady:boolean; orphanedShift:{id:string;actorName:string;openedAtMs:number;detectedAtMs:number}|null; lastSellerId:string|null; currentShiftPreview:ShiftPreview|null; pendingShiftIds:string[]; shiftReceipts:ShiftReceipt[]; sharedShift:boolean;canResumeShift:boolean;otherBrowserShift:{id:string;actorId:string;actorName:string}|null; noOpenSale:boolean; orderNumbers:Record<string,number>; loyalty:LoyaltyCache|null;loyaltyPending:{id:string;customerId:string;earned:string;reversed:string;restored:string}[];redemptionPending:{id:string;actorId:string;total:string}|null; user: { id: string; name: string }; branchId: string; deviceId: string; online: boolean; connectionChecked: boolean; message: string; canCharge: boolean; canCashMovement:boolean; restriction: string; canReauthorize:boolean; expiresAtMs: number; lastSyncAtMs: number | null; snapshot: Snapshot | null; orderSnapshots: Snapshot[]; order: OrderV2; orders: OrderV2[]; customers: Customer[]; canRefund: boolean; correctableSaleIds: string[]; refunds: RefundV2[]; cashMovements:CashMovement[]; events: { id: string; kind: string; result: { comanda?: { label: string; mode?: 'counter'|'table'|'delivery'; actorName?: string; occurredAtMs?: number; lines: { name: string; quantity: string; newlySent:string; options: string[]; notes: string }[] } | null } }[]; shiftSummary: {tip:string;shipping:string}; preview: OrderPreview | null; shift: { id: string; actorId: string; actorName: string; openedAtMs: number; openingCash: string; expected: string } | null; lastClosedShift: { actorName: string; counted: string; expected: string; difference: string } | null; sales: Record<string, unknown>[]; stock: { itemId: string; quantity: string; negative: boolean }[]; pending: { id: string; sequence:number; state:string; error:string|null; errorCode:string|null }[]; reconciliationRequired:boolean; canReconcileSequence:boolean; canRetryInventoryRejection:boolean; canRetryBusinessRejection:boolean; quarantined:{operationId:string;kind:string;code:string;message:string;atMs:number}[]; canRetryAuthorizationRejection:boolean; reconciliationMessage:string|null };
type Receipt = SaleV2 & { paymentCorrections?: PaymentCorrection[] };
const call = <T,>(path: string, body?: object) => browserCall<T>(path, body as Record<string,unknown>);
function Pos() {
  const [state, setState] = useState<State | null>(null); const [ready, setReady] = useState(false); const [error, setError] = useState('');
  const [terminals, setTerminals] = useState<{ id: string; name: string; branchName: string }[] | null>(null);
  const [quantityFocus,setQuantityFocus]=useState(false);
  const [menuOpen, setMenuOpen] = useState(false); const [mobileView, setMobileView] = useState<'products'|'order'>('products'); const [category, setCategory] = useState('');
  const [page, setPage] = useState<'sale' | 'history' | 'shift' | 'commands'>('sale'); const [search, setSearch] = useState(''); const [busy, setBusy] = useState(false);
  const [modal, setModal] = useState<'open' | 'close' | 'cash' | 'pay' | 'metadata' | 'customer' | 'cancel' | null>(null); const [line, setLine] = useState<LineV2 | null>(null); const [receipt, setReceipt] = useState<Receipt | null>(null);
  const main = usePageStart(page);
  const [cancelId,setCancelId] = useState<string | undefined>(); const [cancelQuantity,setCancelQuantity] = useState<string | undefined>(); const [refundSale,setRefundSale] = useState<Receipt | null>(null); const [correctSale,setCorrectSale] = useState<Receipt | null>(null); const [cashCorrection,setCashCorrection]=useState<CashMovement|null>(null);
  const [reviewedShiftId,setReviewedShiftId] = useState<string|null>(null);
  const [shiftReceipt,setShiftReceipt] = useState<ShiftReceipt|null>(null);
  const [closingOrder,setClosingOrder] = useState<OrderV2 | null>(null);
  // Propina elegida en la precuenta de cada pedido: el cobro la propone y se puede cambiar (Leo, 20-12).
  const [preBillOpen,setPreBillOpen] = useState(false); const [comandaPrint,setComandaPrint] = useState<{comanda:ComandaRecord;title?:string;autoPrint:boolean}|null>(null); const [preBillTips,setPreBillTips] = useState<Record<string,Adjustment>>({}); const [preBillSellers,setPreBillSellers] = useState<Record<string,string>>({});
  const [renamingOrder,setRenamingOrder] = useState<OrderV2 | null>(null);
  const operation = useRef({ key: '', id: '' }); const customerOperation=useRef({key:'',id:''});
  async function refresh() { try{setState(await call<State>('/v2/state'));}catch(e){if((e as Error).message==='Inicia sesión en esta caja.')setState(null);throw e;} }
  useEffect(()=>{if(ready&&!state)window.dispatchEvent(new Event('nativos-login-ready'));},[ready,Boolean(state)]);
  useEffect(() => { const expired = () => setState(null); window.addEventListener('session-expired', expired); void refresh().catch(async () => {try{await call('/session',{});await refresh();}catch{ /* Existing browser credentials remain available offline. */ }}).finally(() => setReady(true)); return () => window.removeEventListener('session-expired', expired); }, []);
  useEffect(()=>{if(state?.online)void call<typeof terminals>('/terminals').then(setTerminals).catch(()=>setTerminals(null));},[state?.online]);
  // Sincronizar ya no detiene la venta: si el usuario salió mientras tanto, el resultado no se muestra.
  const signedIn = useRef(false); signedIn.current = Boolean(state); const [syncing, setSyncing] = useState(false);
  async function sync() { try { const next = await call<State>('/sync', {}); if (signedIn.current) setState(next); } catch (e) { if (signedIn.current) setError((e as Error).message); } }
  async function syncNow() { setSyncing(true); setError(''); await sync(); setSyncing(false); }
  useEffect(()=>{if(state)void sync();},[Boolean(state)]);
  useEffect(() => { if (!state || busy || modal || preBillOpen || comandaPrint || closingOrder || renamingOrder || line || receipt || shiftReceipt || refundSale) return; const timer = setInterval(() => void sync(), 15000); return () => clearInterval(timer); }, [Boolean(state), busy, modal, preBillOpen, comandaPrint, closingOrder, renamingOrder, line, receipt, shiftReceipt, refundSale]);
  async function work(fn: () => Promise<void>) { setBusy(true); setError(''); try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } }
  async function command(path: string, body: object) {
    const key = JSON.stringify({ path, ...body }); if (operation.current.key !== key) operation.current = { key, id: crypto.randomUUID() };
    const result = await call<{ receipt?: Receipt; shiftReceipt?:ShiftReceipt }> (path, { ...body, operationId: operation.current.id });
    operation.current = { key: '', id: '' }; setModal(null); if (result.receipt) setReceipt(result.receipt); if(result.shiftReceipt)setShiftReceipt(result.shiftReceipt); await refresh();
  }
  async function send(event: CommandEvent) { await dispatch(event); }
  async function dispatch(event: CommandEvent) {
    const key=JSON.stringify(event); if(operation.current.key!==key)operation.current={key,id:crypto.randomUUID()};
    let r:{sale?:Receipt;comanda?:ComandaRecord|null};try{r=await call<{sale?:Receipt;comanda?:ComandaRecord|null}>('/v2/command',{operationId:operation.current.id,event});}catch(e){const updated=await call<State>('/v2/state');setState(updated);if(updated.redemptionPending){setError((e as Error).message);setModal(null);}throw e;} operation.current={key:'',id:''};
    setModal(null);setLine(null);setQuantityFocus(false);setRefundSale(null);setCorrectSale(null);if(r.sale)setReceipt(r.sale);await refresh();return r;
  }
  async function saveLines(lines: LineV2[]) { await send({kind:'order.save',order:{...state!.order,lines}}); }
  function removeLine(saved: LineV2) {
    if (busy || state?.redemptionPending || state?.reconciliationRequired) return;
    if (decimal(saved.sentQuantity) > 0n) {
      setCancelId(saved.id); setCancelQuantity(undefined); setModal('cancel');
      return;
    }
    void work(() => send({kind:'order.cancel',orderId:state!.order.id,revision:state!.order.revision,
      lines:[{lineId:saved.id,quantity:saved.quantity,preparedQuantity:'0'}],
      reason:'Producto sin enviar retirado del pedido desde Caja'}));
  }
  function stepQuantity(saved: LineV2, step: -1 | 1) {
    if (busy || state?.redemptionPending || state?.reconciliationRequired) return;
    const quantity = formatted(decimal(saved.quantity) + BigInt(step) * decimal('1'));
    if (decimal(saved.quantity) <= decimal('1') && step === -1) return;
    if (step === -1 && decimal(saved.sentQuantity) > 0n) {
      setCancelId(saved.id); setCancelQuantity('1'); setModal('cancel');
      return;
    }
    void work(() => saveLines(state!.order.lines.map(l => l.id === saved.id ? {...l,quantity} : l)));
  }


  // Los cajeros trabajan solo en Caja (decisión de Leo, 8-12-2026): ocultamos el acceso a Administración.
  const [adminAllowed, setAdminAllowed] = useState(false); const actorId = state?.user.id; const online = state?.online;
  useEffect(() => { if (!actorId || !online) return; let live = true; void fetch('/api/me', { cache: 'no-store', headers: { 'X-Nativos-Request': '1' } }).then(r => r.ok ? r.json() as Promise<{ user?: { role?: string; actions?: string[] } }> : null).then(m => { if (live && m?.user?.role) setAdminAllowed(adminAvailable({ role: m.user.role, actions: m.user.actions ?? [] })); }).catch(() => undefined); return () => { live = false; }; }, [actorId, online]);
  if (!ready) return <div className="loading"><Logo /><p>Cargando caja…</p></div>;
  if (!state) return <div className="auth-shell"><section className="auth-story"><Logo /><div className="story-copy"><span className="eyebrow">CAJA NATIVOS</span><h1>Cada venta,<br />bien cuidada.</h1><p>Tu pedido y tus cobros permanecen en este navegador.</p></div></section><main className="auth-main"><div className="auth-theme"><ThemeToggle /></div><div className="auth-card"><h2>Inicia sesión en caja</h2><p>Entra con tu usuario y contraseña. El primer acceso requiere conexión a internet.</p>{error && <Notice error>{error}</Notice>}<SaveForm label="Entrar a caja" onSave={async d => { await call('/login', { login: d.get('login'), password: d.get('password') }); await refresh(); }}><label>Usuario<input name="login" autoComplete="username" required /></label><label>Contraseña<input name="password" type="password" autoComplete="current-password" required /></label></SaveForm><p className="auth-footnote"><a href="/">Abrir administración</a></p></div></main></div>;
  const s = state; const locked=busy||Boolean(s.redemptionPending)||s.reconciliationRequired;const pendingRewards=s.loyaltyPending; const ownShift = s.shift?.actorId === s.user.id; const remoteShift = adminAllowed&&s.online?s.otherBrowserShift:null;
  const products = sortProducts(s.snapshot?.products ?? []);
  const categories = [...new Set(products.map(p => p.category || 'Sin categoría'))].sort((a,b)=>a.localeCompare(b,'es'));
  const visibleProducts = products.filter(p => (!category || (p.category || 'Sin categoría') === category) && matchesSearch(p.name+' '+p.reference, search));
  const customerName = s.customers.find(c=>c.id===s.order.customerId)?.name ?? 'Consumidor final';
  const modeName = {counter:'Mostrador',table:'Mesa',delivery:'Domicilio'};
  const syncClass=!s.online?'offline':s.reconciliationRequired?'review':s.pending.length?'pending':'synced';
  const syncLabel=!s.online?(s.connectionChecked?'Sin conexión':'Conectando…'):s.reconciliationRequired?'Revisión necesaria':s.pending.length?'Pendientes por enviar':s.lastSyncAtMs?'Sincronizado':'Sin confirmar';
  const productsTotal = s.order.lines.length ? s.preview?.total ?? null : '0';
  const displayedTotal = productsTotal === null ? '—' : money(productsTotal);
  const chargeReason = s.redemptionPending ? 'Resuelve el canje pendiente antes de cobrar.' : busy ? 'Procesando…' : !s.order.lines.length ? 'Agrega productos para cobrar.' : !s.canCharge ? s.restriction || 'El cobro no está disponible.' : !s.shift ? 'Abre un turno para cobrar.' : !ownShift ? `El turno pertenece a ${s.shift.actorName}.` : productsTotal === null ? 'Revisa los productos del pedido.' : '';
  const orderSellerId = preBillSellers[s.order.id] || s.lastSellerId; const { sellers: branchSellers, preferred } = checkoutSellers(s.snapshot, orderSellerId);
  const chargeTotal = s.preview?.total != null ? formatted(roundPeso(decimal(s.preview.total) + decimal(s.order.shipping))) : null;

  function addProduct(product: Snapshot['products'][number]) {
    if (locked || !s.snapshot || !product.sellable) return;
    const nextLine = emptyLine({ id: crypto.randomUUID(), productId: product.id, snapshotId: s.snapshot.id, quantity: '1', optionIds: [] });
    const recipe = s.snapshot.recipes.find(item => item.productId === product.id && item.version === product.activeRecipeVersion);
    if (product.type === 'prepared' && recipe?.options.length) {
      setLine(nextLine);
    } else {
      void work(() => saveLines(addProductLine(s.order.lines, nextLine)));
    }
  }

  // Un solo botón: abre la pantalla de cobro y el cajero elige ahí el medio de pago (Leo, 9-12).
  const chargeActions = <div className="pos-charge-actions">
    <button className="primary pos-charge" disabled={Boolean(chargeReason) || locked} onClick={() => setModal('pay')}>
      Cobrar{chargeTotal !== null ? ` ${money(chargeTotal)}` : ''}
      {preferred && <small>Vendedor: {preferred.name}</small>}
    </button>
    <button className="secondary pos-pre-bill" disabled={!s.order.lines.length || productsTotal === null || locked} title="Imprimir la cuenta para el cliente sin cobrar" onClick={() => setPreBillOpen(true)}>
      <Icon name="receipt"/>Precuenta
    </button>
  </div>;
  const orderAmount = (order:OrderV2) => { try { return money(formatted(order.lines.reduce((sum,l)=>sum+decimal(describeLine(l,s.orderSnapshots).amount),0n)+decimal(order.shipping))); } catch { return 'Por revisar'; } };
  const focusSelectedTab = () => requestAnimationFrame(()=>document.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"], .order-tab-add')?.focus());
  async function closeEmptyOrder(order:OrderV2) {
    let persisted=s.orders.find(candidate=>candidate.id===order.id);
    if(!persisted){
      setState(await call<State>('/v2/dismiss-draft',{}));
      focusSelectedTab();
      return;
    }
    await send({kind:'order.cancel',orderId:persisted.id,revision:persisted.revision,lines:[],reason:'Cierre de pedido vacío desde pestaña'});
    focusSelectedTab();
  }
  return <div className="app-shell pos-shell" aria-busy={busy}><a className="skip-link" href="#pos-main">Ir a la venta</a><aside className={`sidebar ${menuOpen?'is-open':''}`}><div className="sidebar-brand"><Logo/><button className="mobile-menu" aria-label="Menú de Caja" aria-expanded={menuOpen} aria-controls="pos-navigation" onClick={()=>setMenuOpen(!menuOpen)}><Icon name={menuOpen?'close':'menu'}/></button></div><nav id="pos-navigation" aria-label="Caja">{adminAllowed&&<a className="nav-link" href="/"><Icon name="dashboard"/>Administración</a>}<span className="nav-label">PUNTO DE VENTA</span>{([['sale', 'Venta'], ['history', 'Comprobantes'], ['commands','Comandas'], ['shift', 'Turno']] as const).map(([id, label]) => <button key={id} aria-current={page === id ? 'page' : undefined} onClick={() => {setPage(id);setMenuOpen(false);}}><Icon name={id==="sale"?"store":id==="history"?"receipt":id==="commands"?"recipes":"wallet"}/>{label}</button>)}</nav><div className="sidebar-account"><div><strong>{s.user.name}</strong><small>{s.deviceId}</small></div><button className="secondary" disabled={busy} onClick={() => void work(async () => { await call('/logout', {}); setState(null); })}><Icon name="logout"/>Salir</button></div></aside><div className="workspace"><header className="topbar"><label>Sucursal<select aria-label="Sucursal" value={s.deviceId} disabled={!s.online||!terminals||locked} title={!s.online?'Requiere conexión.':undefined} onChange={e=>void work(async()=>{setState(await call<State>('/terminal/switch',{deviceId:e.target.value}));setPage('sale');setCategory('');setSearch('');})}>{(terminals??[{id:s.deviceId,name:'Caja',branchName:s.branchId==='milan'?'Milán':'Centro'}]).map(t=><option key={t.id} value={t.id}>{t.branchName} · {t.name}</option>)}</select></label><span className="pos-shift-status">{s.shift?`Turno · ${s.shift.actorName}`:s.otherBrowserShift?'Turno abierto en otro equipo':'Turno cerrado'}</span><div className="pos-sync"><details className="pos-status-details"><summary aria-label="Estado de Caja"><span className={`sync-state ${syncClass}`}><span aria-hidden="true">{!s.online?'◌':s.reconciliationRequired?'!':s.pending.length?'↥':'✓'}</span> {syncLabel}</span>{s.pending.length>0&&<span> · {s.pending.length} {s.pending.length===1?'pendiente':'pendientes'}</span>}{s.stock.some(i=>i.negative)&&<span className="pos-stock-warning"> · Inventario negativo</span>}</summary><div className="pos-status-panel"><h2>Estado de Caja</h2><p>{s.pending.length} {s.pending.length===1?'pendiente':'pendientes'}</p><p>Última sincronización: {s.lastSyncAtMs?when(s.lastSyncAtMs):'Sin confirmar'}<br/>Acceso offline hasta {when(s.expiresAtMs)}.</p><p>{!s.online?'El cambio de sucursal y las altas requieren conexión.':s.reconciliationRequired?'La conexión funciona, pero la cola debe conciliarse antes de continuar.':'Puedes cambiar de sucursal conservando el turno de cada caja después de sincronizar.'}</p>{s.stock.some(i=>i.negative)&&<Notice>Hay existencias negativas en esta caja. Revisa el inventario de la bodega.</Notice>}<details className="pos-help"><summary>Guardado y ayuda de Caja</summary><p>Guardado en este navegador. Conserva los datos del sitio mientras haya pendientes. Acceso offline autorizado hasta {when(s.expiresAtMs)}. Comprobantes internos de Nativos.</p><p>Enviar a preparación registra la comanda y la imprime con solo lo nuevo. No descuenta inventario. El cobro y las unidades preparadas canceladas registran su consumo.</p><small>Pedido: {s.order.id}</small></details></div></details><button className="text-button" disabled={busy||syncing} onClick={() => void syncNow()}>{busy?'Procesando…':syncing?'Sincronizando…':'Sincronizar'}</button></div><ThemeToggle /></header><main className={`content pos-content ${page==='sale'?'is-sale':''}`} id="pos-main" ref={main} tabIndex={-1}>
    <div className="pos-alerts">{s.quarantined.length>0&&<Notice><strong>{s.quarantined.length===1?'1 operación quedó para revisión del dueño.':`${s.quarantined.length} operaciones quedaron para revisión del dueño.`}</strong> El servidor no pudo aplicarla{s.quarantined.length===1?'':'s'} y la{s.quarantined.length===1?'':'s'} guardó sin perder nada; la caja sigue funcionando. Último motivo: {s.quarantined.at(-1)!.message}</Notice>}{s.orphanedShift&&<Notice>El turno de {s.orphanedShift.actorName} abierto el {when(s.orphanedShift.openedAtMs)} ya no existe en el servidor y se retiró de este equipo. Puedes abrir un turno nuevo.</Notice>}{s.reconciliationRequired&&<Notice error><strong>La sincronización necesita conciliación.</strong><p>{s.reconciliationMessage??'Una operación pendiente fue rechazada.'} Las operaciones permanecen guardadas en este navegador.</p>{s.canReconcileSequence?<button className="secondary" disabled={busy||!s.online} onClick={()=>void work(async()=>setState(await call<State>('/sync/reconcile',{})))}>Conciliar pendientes y sincronizar</button>:s.canRetryInventoryRejection?<><p>Las ventas pueden dejar existencias negativas. Reintenta el mismo cobro para conservar la venta y mostrar la alerta de inventario.</p><button className="secondary" disabled={busy||!s.online} onClick={()=>void work(async()=>setState(await call<State>('/sync/retry-inventory',{})))}>Reintentar venta pendiente</button></>:s.canRetryBusinessRejection?<><p>El servidor no puede aplicar esta operación. Puedes apartarla: queda guardada completa para que el dueño la revise en Administración y la caja sigue cobrando. Si otras operaciones pendientes tienen el mismo problema, también se apartan.</p><button className="secondary" disabled={busy||!s.online} onClick={()=>void work(async()=>setState(await call<State>('/sync/retry-business',{})))}>Apartar para revisión y continuar</button></>:<p>Este rechazo necesita revisión técnica; no se descartará automáticamente.</p>}</Notice>}{s.redemptionPending&&<Notice error>Hay un canje pendiente de confirmar o recuperar por {money(s.redemptionPending.total)}. Conservamos el pedido y evitamos otro cobro mientras se resuelve.{s.redemptionPending.actorId===s.user.id&&<div className="row-actions"><button className="secondary" disabled={busy} onClick={()=>void work(async()=>{const r=await call<{sale?:Receipt}|null>('/loyalty/resolve',{cancel:false});operation.current={key:'',id:''};if(r?.sale)setReceipt(r.sale);await refresh();})}>Recuperar cobro</button><button className="secondary" disabled={busy} onClick={()=>void work(async()=>{const r=await call<{sale?:Receipt}|null>('/loyalty/resolve',{cancel:true});operation.current={key:'',id:''};if(r?.sale)setReceipt(r.sale);await refresh();})}>Cancelar intento de canje</button></div>}</Notice>}{pendingRewards.length>0&&<Notice>{pendingPointsText(pendingRewards.reduce((n,r)=>n+Number(r.earned),0),pendingRewards.reduce((n,r)=>n+Number(r.reversed),0),pendingRewards.reduce((n,r)=>n+Number(r.restored),0))}</Notice>}{error && <Notice error>{error}</Notice>}{s.otherBrowserShift&&<Notice>Esta caja tiene un turno abierto de {s.otherBrowserShift.actorName} en otro navegador. {s.canResumeShift?'Entra a Turno para continuar el mismo turno desde este equipo.':remoteShift?'Puedes consultar sus cobros en Comprobantes y sus movimientos en Turno. Para cobrar en este turno, inicia sesión con el responsable.':'Inicia sesión con el responsable para continuar este turno.'}</Notice>}{s.message&&!s.reconciliationRequired&&<Notice>{s.message}</Notice>}{!s.canCharge&&s.restriction&&!s.reconciliationRequired&&<Notice error>{s.restriction}</Notice>}
    {!s.offlinePasswordReady && <details className="panel">
      <summary>Habilitar el ingreso a Caja sin internet</summary>
      <p>Confirma tu contraseña con conexión para poder volver a entrar desde este navegador sin internet.</p>
      <SaveForm label="Habilitar ingreso sin internet" disabled={busy||!s.online} onSave={async data=>{
        setState(await call<State>('/prepare-offline-password',{password:data.get('password')}));
      }}>
        <label>Contraseña de tu cuenta<input name="password" type="password" autoComplete="current-password" required /></label>
      </SaveForm>
    </details>}
    </div>
    {s.canReauthorize&&<Notice error><strong>El reloj del equipo cambió.</strong><p>Conéctate y revalida el acceso para continuar. Esta acción no borra pedidos ni operaciones pendientes.</p><button className="secondary" disabled={busy||!s.online} onClick={()=>void work(async()=>setState(await call<State>('/reauthorize',{})))}>Revalidar acceso online</button></Notice>}
    {s.canRetryAuthorizationRejection&&<Notice error><strong>La operación se conservó.</strong><p>La diferencia de reloj ya fue corregida en el servidor. Reintenta la misma operación para sincronizarla sin cambiar su contenido.</p><button className="secondary" disabled={busy||!s.online} onClick={()=>void work(async()=>setState(await call<State>('/sync/retry-authorization',{})))}>Reintentar operación pendiente</button></Notice>}
    {page==='sale'&&s.noOpenSale&&<section className="panel empty"><h1 tabIndex={-1}>No hay ventas abiertas</h1><p>Pulsa + en la barra inferior para iniciar una nueva venta.</p></section>}
    {page === 'sale' && !s.noOpenSale && <>
      <div className="pos-sale-heading"><h1 tabIndex={-1}>Nueva venta</h1></div>
      {!s.shift && !s.otherBrowserShift && <div className="pos-shift-notice">Abre un turno antes de cobrar. <button className="secondary" disabled={!s.canCharge||locked} onClick={() => setModal('open')}>Abrir turno</button></div>}
      {s.shift && !ownShift && <Notice>Turno a cargo de {s.shift.actorName}. Debe cerrarlo su responsable.</Notice>}
      <div className="pos-mobile-tabs" role="group" aria-label="Vista de venta"><button aria-pressed={mobileView==='products'} onClick={()=>setMobileView('products')}>Productos</button><button aria-pressed={mobileView==='order'} onClick={()=>setMobileView('order')}>Pedido ({s.order.lines.length})</button></div>
      <div className={`pos-grid view-${mobileView}`} id="pos-sale-panel" role="tabpanel" aria-labelledby={`order-tab-${s.order.id}`}><section className="panel pos-catalog" aria-label="Catálogo de productos"><div className="panel-toolbar"><label className="search">Buscar producto<input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Nombre o referencia" /></label><button className="text-button" disabled={!search&&!category} onClick={()=>{setSearch('');setCategory('');}}>Limpiar</button></div>
      {!s.online&&<p className="pos-inline-help">Las altas de productos requieren conexión.</p>}
      <div className="pos-categories" role="group" aria-label="Categorías"><button aria-pressed={!category} onClick={()=>setCategory('')}>Todos</button>{categories.map(c=><button key={c} aria-pressed={category===c} onClick={()=>setCategory(c)}>{c}</button>)}</div>
      <label className="pos-category-select">Categoría<select value={category} onChange={event => setCategory(event.target.value)}>
        <option value="">Todos</option>{categories.map(name => <option key={name} value={name}>{name}</option>)}
      </select></label>
      <p className="pos-result-count" role="status">{visibleProducts.length} {visibleProducts.length===1?'producto':'productos'}</p>
      <div className="pos-products">{visibleProducts.map(p => <button className="pos-product" key={p.id} disabled={!p.sellable || locked} onClick={() => addProduct(p)}>
        <span className="product-symbol"><Icon name="package"/></span>
        <small>{p.category || 'Sin categoría'}</small><strong>{p.name}</strong><span>{p.presentation}</span>
        {!p.sellable && <small>Requiere receta activa</small>}
        <span className="pos-product-price"><b>{money(p.price)}</b><span className="product-add" aria-hidden="true"><Icon name="plus"/></span></span>
      </button>)}{!visibleProducts.length&&<div className="empty"><strong>{products.length?'No encontramos productos':'Aún no hay productos'}</strong><p>{products.length?'Prueba otro nombre o referencia, o cambia la categoría.':'Crea el primero con conexión para comenzar.'}</p>{products.length>0&&<button className="secondary" onClick={()=>{setSearch('');setCategory('');}}>Mostrar todos</button>}</div>}</div></section>
      <section className="panel pos-order" aria-label="Pedido"><div className="pos-order-header"><div className="section-heading"><h2>Pedido actual</h2><span className="badge">{s.order.lines.length} {s.order.lines.length===1?'línea':'líneas'}</span></div><div className="pos-order-meta"><button className="order-meta-button" disabled={locked} aria-label="Datos del pedido" onClick={()=>setModal('metadata')}><strong>{modeName[s.order.mode]}{s.order.label?` · ${s.order.label}`:''}</strong><span>Editar atención ›</span></button><button className="order-meta-button" disabled={locked} onClick={()=>setModal('metadata')} aria-label="Cambiar cliente del pedido"><strong>{customerName}</strong><span>Cambiar cliente ›</span></button><button className="text-button" disabled={!s.online||locked} title={!s.online?'Requiere conexión.':undefined} onClick={()=>setModal('customer')}>+ Nuevo cliente</button>{!s.online&&<small>Crear clientes requiere conexión.</small>}</div></div>
      <div className="pos-order-lines">
        {s.order.lines.map((saved, index) => {
          const pricing = s.preview?.lines[index];
          const details = pricing?.details;
          const product = details ? null : s.orderSnapshots.find(snapshot => snapshot.id === saved.snapshotId)?.products.find(item => item.id === saved.productId);
          const name = details?.name ?? product?.name ?? 'Producto del pedido';
          const sent = decimal(saved.sentQuantity) > 0n;
          return <article className="pos-order-line" key={saved.id}>
            <div className="pos-line-main"><strong>{saved.quantity} × {name}</strong><b>{details ? money(details.amount) : '—'}</b></div>
            <p>{details?.options.join(' · ') || details?.presentation || product?.presentation}</p>
            {details && decimal(details.discount) > 0n && <small>Descuento: {money(details.discount)}</small>}
            {saved.notes && <p className="pos-line-note">{saved.notes}</p>}
            {pricing?.error && <small className="danger-text">{pricing.error}</small>}
            <div className="pos-line-controls">
              <span className={`badge ${sent ? 'prepared' : ''}`}>{sent ? `Enviadas: ${saved.sentQuantity}` : 'Sin enviar'}</span>
              <div className="row-actions">
                <div className="pos-quantity-stepper" role="group" aria-label={`Cantidad de ${name}`}>
                  <button type="button" disabled={locked || decimal(saved.quantity) <= decimal('1')} aria-label={`Disminuir cantidad de ${name}`} title={sent ? 'Cancelar una unidad enviada' : 'Disminuir una unidad'} onClick={() => stepQuantity(saved, -1)}>−</button>
                  <button type="button" className="pos-quantity-value" disabled={locked} aria-label={`Cantidad de ${name}`} title="Escribir cantidad" onClick={() => { setQuantityFocus(true); setLine(saved); }}>{saved.quantity}</button>
                  <button type="button" disabled={locked} aria-label={`Aumentar cantidad de ${name}`} title="Aumentar una unidad" onClick={() => stepQuantity(saved, 1)}>+</button>
                </div>
                <button className="text-button" disabled={locked} aria-label={`Editar ${name}`} onClick={() => setLine(saved)}>Editar</button>
                <button className="text-button danger-text" disabled={locked} aria-label={`Quitar ${name}`} onClick={() => removeLine(saved)}>Quitar</button>
              </div>
            </div>
          </article>;
        })}
        {!s.order.lines.length && <div className="empty"><strong>Tu pedido empieza aquí</strong><p>Agrega un producto al pedido.</p></div>}
      </div>
      <div className="pos-order-footer"><div className="pos-total"><span>Productos netos</span><strong>{displayedTotal}</strong></div>{s.order.mode==='delivery'&&<p className="pos-inline-help">Domicilio pendiente: {money(s.order.shipping)}{s.order.rider?` · ${s.order.rider}`:''}</p>}<div className="pos-pay">{chargeActions}{chargeReason&&<small id="charge-reason">{chargeReason}</small>}<div className="pos-secondary-actions"><button className="secondary" disabled={!s.order.lines.length||locked||productsTotal===null||unsentUnits(s.order.lines)===0} title={s.order.lines.length&&unsentUnits(s.order.lines)===0?'Todo lo del pedido ya se envió a preparación.':'Registra la comanda y la imprime en la impresora de la Caja'} onClick={()=>void work(async()=>{const title=orderTabLabel(s.order,s.orderNumbers[s.order.id]);const r=await dispatch({kind:'order.prepare',orderId:s.order.id,revision:s.order.revision});if(r.comanda)setComandaPrint({comanda:r.comanda,title,autoPrint:true});})}>Enviar a preparación</button><button className="text-button danger-text" disabled={!s.order.lines.length||locked} onClick={()=>{setCancelId(undefined);setCancelQuantity(undefined);setModal('cancel');}}>Cancelar venta</button></div></div></div></section></div>
      <div className="pos-mobile-summary"><button className="text-button" onClick={()=>setMobileView(mobileView==='order'?'products':'order')}>{mobileView==='order'?'Ver productos':`Ver pedido (${s.order.lines.length})`}</button><strong>{displayedTotal}<small>Productos{s.order.mode==='delivery'?` + envío ${money(s.order.shipping)}`:''}</small></strong>{chargeActions}{chargeReason&&<small>{chargeReason}</small>}</div>
    </>}
    {page === 'history' && <>{remoteShift?<Heading eyebrow="CONSULTA DEL SERVIDOR" title="Comprobantes">Turno abierto en otro navegador. Más abajo, lo guardado en este equipo.</Heading>:<Heading eyebrow="CONSULTA LOCAL" title="Comprobantes">Últimos 50 comprobantes guardados en este equipo.</Heading>}{remoteShift&&<RemoteShift shiftId={remoteShift.id} actorName={remoteShift.actorName} view="sales" onSale={setReceipt}/>}{(!remoteShift||s.sales.length>0)&&<section className="panel">{remoteShift&&<div className="section-heading"><h2>Guardados en este equipo</h2></div>}{!s.sales.length && <p className="empty">Todavía no hay cobros.</p>}{s.sales.map(r => <article className="catalog-row" key={String(r.id)}><div><h2>{money(String(r.total))}</h2><p>{when(Number(r.occurredAtMs))} · {String(r.actorName)}</p></div><button className="secondary" onClick={() => setReceipt(r as unknown as Receipt)}>Ver copia</button>{s.canCharge&&s.correctableSaleIds.includes(String(r.id))&&<button className="secondary" disabled={!ownShift||locked} onClick={()=>setCorrectSale(r as unknown as Receipt)}>Corregir medio de pago</button>}{s.canRefund&&<button className="secondary" disabled={!ownShift||locked} onClick={()=>setRefundSale(r as unknown as Receipt)}>Devolver</button>}</article>)}</section>}<section className="panel pos-shift"><h2>Cierres de caja</h2><p className="small">Este equipo guarda los últimos 90 días. Los anteriores están en los informes de Administración.</p>{!s.shiftReceipts.length&&<p className="empty">Todavía no hay cierres guardados.</p>}{s.shiftReceipts.map(r=><article className="catalog-row" key={r.id}><div><strong>{when(r.shift.closedAtMs)} · {r.shift.actorName}</strong><p>Contado: {money(r.shift.counted)} · Diferencia: {money(r.shift.difference)}</p></div><button className="secondary" aria-label={`Ver cierre del ${when(r.shift.closedAtMs)}`} onClick={()=>setShiftReceipt(r)}>Ver cierre</button></article>)}</section></>}
    {page==='commands'&&<><Heading eyebrow="PREPARACIÓN" title="Comandas">Consulta lo enviado a preparación, con sus notas, y reimprime una comanda si hace falta.</Heading><section className="panel">{s.events.filter(e=>e.result.comanda).map(e=><article key={e.id} className="catalog-row"><div><h2>{e.result.comanda!.label||'Mostrador'}</h2>{e.result.comanda!.lines.filter(line=>Number(line.newlySent)>0).map((line, index) => <p key={index}>
        <strong>{line.newlySent} nuevas × {line.name}</strong>{' · '}
        {[`Pendientes en pedido: ${line.quantity}`, ...line.options.filter(option => option.trim())].join(' · ')}
        {line.notes?.trim() && <><br/>{line.notes}</>}
      </p>)}<small>Comanda guardada{e.result.comanda!.occurredAtMs?` · ${when(e.result.comanda!.occurredAtMs)}`:''}</small></div><button className="secondary" onClick={()=>setComandaPrint({comanda:{...e.result.comanda!,id:e.id},autoPrint:false})}><Icon name="receipt"/>Reimprimir</button></article>)}{!s.events.some(e=>e.result.comanda)&&<p className="empty">No hay comandas guardadas.</p>}</section></>}
    {page==='history'&&s.refunds.length>0&&<section className="panel movement-panel"><div className="section-heading"><h2>Devoluciones registradas</h2></div>{s.refunds.map(r=><article key={r.id} className="catalog-row"><div><strong>{money(r.total)}</strong><p>{r.reason} · {r.actorName}</p><small>Propina {money(r.tip)} · Domicilio {money(r.shipping)}</small>{r.loyalty&&<p>Restituidos: {r.loyalty.redeemedRestored} puntos · Revertidos: {r.loyalty.earnedReversed} puntos · {s.pending.some(p=>p.id===r.id)?'Pendiente de sincronización':'Confirmado'}</p>}</div></article>)}</section>}
    {page === 'shift' && <><Heading eyebrow="CONTROL DE EFECTIVO" title="Turno de caja">Cada turno tiene un responsable. Los pagos digitales no aumentan el efectivo esperado.</Heading><section className="panel pos-shift">{s.shift&&<p>Propina neta del turno: {money(s.shiftSummary.tip)} · Domicilio neto: {money(s.shiftSummary.shipping)}</p>}{s.shift ? <><h2>{s.shift.actorName}</h2><p>Apertura: {when(s.shift.openedAtMs)}</p>{s.sharedShift&&<Notice>Este turno se usa desde varios equipos. Aquí se muestran los movimientos sincronizados. Sincroniza los otros equipos antes de cerrar. Los pedidos y cobros sin sincronizar permanecen en su navegador original.</Notice>}<p>Base: {money(s.shift.openingCash)}</p><p>Efectivo esperado: <strong>{money(s.shift.expected)}</strong></p><div className="row-actions"><button className="secondary" disabled={!ownShift||locked||!s.online||!s.canCashMovement} onClick={()=>{setCashCorrection(null);setModal('cash');}}>Registrar ingreso o salida</button><button className="secondary" disabled={busy} onClick={()=>void work(async()=>{await refresh();setReviewedShiftId(s.shift!.id);})}>Revisar movimientos</button><button className="primary" disabled={!ownShift||locked||(s.sharedShift&&!s.online)} onClick={() => setModal('close')}>Cerrar turno</button></div>{s.reconciliationRequired?<small>Concilia las operaciones pendientes para volver a registrar movimientos.</small>:!s.online&&<small>Los movimientos manuales requieren conexión para conservar el mismo libro confirmado.</small>}{s.online&&!s.reconciliationRequired&&!s.redemptionPending&&!s.canCashMovement&&<small>Tu usuario no tiene el permiso “Registrar movimientos de caja”.</small>}{s.cashMovements.length>0&&<section className="movement-panel"><h2>Movimientos del turno</h2>{s.cashMovements.map(m=><article key={m.id} className="catalog-row"><div><strong>{m.purchaseId?(m.class==='correction'?'Compra anulada':'Compra'):m.class==='income'?'Ingreso':m.class==='expense'?'Gasto':m.class==='withdrawal'?'Retiro':'Corrección'} · {methods[m.method]}</strong><p>{money(m.amount)} · Efectivo: {money(m.cashDelta)} · {m.reason}</p><small>{m.actorName} · {when(m.occurredAtMs)}</small></div>{canCorrectCashMovement(m,s.cashMovements)&&<button className="secondary" disabled={!ownShift||locked||!s.online||!s.canCashMovement} onClick={()=>{setCashCorrection(m);setModal('cash');}}>Corregir</button>}</article>)}</section>}</> : <>{s.otherBrowserShift?<><h2>Turno en curso · {s.otherBrowserShift.actorName}</h2><p>Abierto en otro navegador.</p></>:<p>No hay un turno abierto.</p>}{remoteShift&&!s.canResumeShift&&<RemoteShift shiftId={remoteShift.id} actorName={remoteShift.actorName} view="shift" onSale={setReceipt}/>}{s.shiftReceipts[0]&&<button className="secondary" onClick={()=>setShiftReceipt(s.shiftReceipts[0]!)}>Ver comprobante de cierre</button>}{s.lastClosedShift && <Notice>Último cierre · {s.lastClosedShift.actorName}<br />Esperado: {money(s.lastClosedShift.expected)} · Contado: {money(s.lastClosedShift.counted)}<br />Diferencia: {money(s.lastClosedShift.difference)}</Notice>}<>{s.otherBrowserShift?s.canResumeShift&&<button className="primary" disabled={!s.canCharge||locked||!s.online} onClick={()=>void work(async()=>setState(await call<State>('/shift/resume',{})))}>Continuar este turno</button>:<button className="primary" disabled={!s.canCharge||locked} onClick={() => setModal('open')}>Abrir turno</button>}</></>}</section></>}
</main>
    {page==='sale'&&<OrderTabs orders={s.noOpenSale?[]:s.orders.length?s.orders:[s.order]} selected={s.order.id} numbers={s.orderNumbers} disabled={locked} canCreate={Boolean(s.snapshot)} amount={orderAmount}
      select={id=>{if(id!==s.order.id)void work(async()=>setState(await call<State>('/v2/select',{orderId:id})));}}
      create={()=>void work(async()=>{if(!s.orders.length&&!s.noOpenSale)await send({kind:'order.save',order:s.order});await send({kind:'order.save',order:upgradeOrder({id:crypto.randomUUID(),revision:0,snapshotId:s.snapshot!.id,lines:[]})});})}
      rename={setRenamingOrder} close={order=>{if(order.lines.length)setClosingOrder(order);else void work(()=>closeEmptyOrder(order));}}/>}</div>
    {line && s.snapshot && <Forms.LineForm focusQuantity={quantityFocus} line={line} snapshots={s.orderSnapshots} current={s.snapshot} close={()=>{setLine(null);setQuantityFocus(false);}} save={l=>saveLines(s.order.lines.some(x=>x.id===l.id)?s.order.lines.map(x=>x.id===l.id?l:x):[...s.order.lines,l])}/>}
    {modal==='metadata'&&<Forms.MetadataForm order={s.order} customers={s.customers} close={()=>setModal(null)} save={order=>send({kind:'order.save',order})}/>}
    {renamingOrder&&<Dialog eyebrow="VENTAS ABIERTAS" title={`Cambiar nombre de ${orderTabLabel(renamingOrder,s.orderNumbers[renamingOrder.id])}`} onClose={()=>setRenamingOrder(null)}>
      <SaveForm label="Guardar nombre" onSave={async data=>{const label=String(data.get('tabLabel')??'').trim();await send({kind:'order.save',order:{...renamingOrder,label}});setRenamingOrder(null);focusSelectedTab();}}>
        <label>Nombre de la pestaña<input name="tabLabel" defaultValue={renamingOrder.label} maxLength={100} required={renamingOrder.mode==='table'} placeholder={orderTabLabel({...renamingOrder,label:''},s.orderNumbers[renamingOrder.id])}/></label>
        <small>Si lo dejas vacío, Caja conservará el nombre automático de la venta.</small>
      </SaveForm>
    </Dialog>}
    {modal==='customer'&&<Forms.CustomerForm close={()=>setModal(null)} save={async body=>{const key=JSON.stringify(body);if(customerOperation.current.key!==key)customerOperation.current={key,id:crypto.randomUUID()};const customer=await api<Customer>('/customers','POST',{...body,branchId:s.branchId,operationId:customerOperation.current.id});await call('/sync',{});await send({kind:'order.save',order:{...s.order,customerId:customer.id}});}}/>}
    {modal==='cancel'&&<Forms.CancelForm order={s.order} {...(cancelId?{lineId:cancelId,...(cancelQuantity?{initialQuantity:cancelQuantity}:{})}:{})} snapshots={s.orderSnapshots} close={()=>setModal(null)} send={send}/>}
    {closingOrder&&<Forms.CancelForm order={closingOrder} fullOrder={orderTabLabel(closingOrder,s.orderNumbers[closingOrder.id])} snapshots={s.orderSnapshots} close={()=>setClosingOrder(null)} send={async event=>{await send(event);setClosingOrder(null);focusSelectedTab();}}/>}
    {correctSale&&<Forms.PaymentCorrectionForm sale={correctSale} close={()=>setCorrectSale(null)} send={send}/>}{refundSale&&<Forms.RefundForm sale={refundSale} previous={s.refunds.filter(r=>r.saleId===refundSale.id)} close={()=>setRefundSale(null)} send={send}/>}
    {(modal === 'open' || modal === 'close') && <Dialog eyebrow="CAJA NATIVOS" title={modal === 'open' ? 'Abrir turno' : 'Cerrar turno'} onClose={() => setModal(null)}><SaveForm label={modal === 'open' ? 'Confirmar apertura' : 'Confirmar cierre'} onSave={async d => { await command(modal === 'open' ? '/shift/open' : '/shift/close', modal === 'open' ? { openingCash: String(d.get('amount')) } : { counted: String(d.get('amount')) }); }}><DecimalField money label={modal === 'open' ? 'Base de efectivo (COP)' : 'Efectivo contado (COP)'} name="amount" />{modal === 'close' && <p>Esperado: {money(s.shift!.expected)}. La diferencia quedará registrada al cerrar.</p>}</SaveForm></Dialog>}
    {modal==='cash'&&<Dialog eyebrow="CAJA NATIVOS" title={cashCorrection?'Corregir movimiento':'Registrar ingreso o salida'} onClose={()=>setModal(null)}><SaveForm label={cashCorrection?'Registrar contrapartida':'Registrar movimiento'} onSave={async d=>{const body={class:cashCorrection?'correction':String(d.get('class')),method:cashCorrection?.method??'cash',amount:cashCorrection?.amount??String(d.get('amount')),reason:String(d.get('reason')),reversesMovementId:cashCorrection?.id??null};const key=JSON.stringify(body);if(operation.current.key!==key)operation.current={key,id:crypto.randomUUID()};await call('/cash/movement',{...body,operationId:operation.current.id});operation.current={key:'',id:''};setModal(null);await call('/sync',{});await refresh();}}>{cashCorrection?<Notice>Se conservará el original y se agregará la contrapartida exacta de {money(cashCorrection.amount)} por {methods[cashCorrection.method]}.</Notice>:<><label>Clase<select name="class" required><option value="income">Ingreso</option><option value="withdrawal">Retiro</option></select></label><DecimalField money label="Importe (COP)" name="amount" /><small>Solo efectivo de la caja. Las compras y los gastos se registran en Compras y proveedores.</small></>}<label>Motivo<textarea name="reason" minLength={3} maxLength={500} required placeholder="Describe el movimiento" /></label></SaveForm></Dialog>}
    {modal === 'pay' && <Forms.CheckoutForm order={s.order} snapshots={s.orderSnapshots} current={s.snapshot} lastSellerId={orderSellerId} customers={s.customers} loyalty={s.loyalty} pendingPoints={s.loyaltyPending} online={s.online} refreshLoyalty={async()=>{await call('/loyalty/refresh',{});await refresh();}} enroll={async customerId=>{await call('/loyalty/enroll',{customerId,branchId:s.branchId,operationId:crypto.randomUUID()});await refresh();}} initialTip={preBillTips[s.order.id]} close={()=>setModal(null)} send={send}/>}
    {comandaPrint && <ComandaDialog comanda={comandaPrint.comanda} {...(comandaPrint.title?{title:comandaPrint.title}:{})} autoPrint={comandaPrint.autoPrint} onClose={()=>setComandaPrint(null)}/>}
    {preBillOpen && <PreBillDialog order={s.order} snapshots={s.orderSnapshots} title={orderTabLabel(s.order,s.orderNumbers[s.order.id])} branchName={terminals?.find(t=>t.id===s.deviceId)?.branchName ?? (s.branchId==='milan'?'Milán':s.branchId==='centro'?'Centro':s.branchId)} sellers={branchSellers} sellerId={preferred?.id ?? ''} onSellerChange={id=>setPreBillSellers(all=>({...all,[s.order.id]:id}))} customerName={customerName} tip={preBillTips[s.order.id]} onTipChange={tip=>setPreBillTips(all=>({...all,[s.order.id]:tip}))} onClose={()=>setPreBillOpen(false)}/>}
    {reviewedShiftId && (s.currentShiftPreview?.shiftId===reviewedShiftId || s.shiftReceipts.some(r=>r.shiftId===reviewedShiftId)) && <ShiftReceiptDialog receipt={s.currentShiftPreview?.shiftId===reviewedShiftId?s.currentShiftPreview:s.shiftReceipts.find(r=>r.shiftId===reviewedShiftId)!} pending={s.pendingShiftIds.includes(reviewedShiftId)} shared={s.sharedShift} onClose={()=>setReviewedShiftId(null)}/>}
    {shiftReceipt && <ShiftReceiptDialog receipt={s.shiftReceipts.find(r=>r.id===shiftReceipt.id)??shiftReceipt} pending={s.pendingShiftIds.includes(shiftReceipt.shiftId)} onClose={()=>setShiftReceipt(null)}/>}
    {receipt && <Dialog className="receipt-dialog" eyebrow="CAJA NATIVOS" title="Comprobante interno" onClose={() => setReceipt(null)}><div className="pos-receipt thermal-receipt"><Logo /><p>{receipt.customer?.name??'Consumidor final'} · {receipt.branchId}<br />{when(receipt.occurredAtMs)} · Caja: {receipt.actorName}<br />Vendedor: {receipt.sellerName??'Sin vendedor registrado'}</p>
      {receipt.lines.map(line => <div className="receipt-line" key={line.id}>
        <p><strong>{line.quantity} × {line.name}</strong>
          {line.options.length > 0 && <><br />{line.options.join(' · ')}</>}
          {line.notes && <><br />{line.notes}</>}
          {Number(line.discount) > 0 && <><br />Descuento: {money(line.discount)}</>}
          {line.taxAssignment && <><br /><small>{line.taxAssignment.label} · {line.taxAssignment.exempt ? 'Exento' : line.taxAssignment.rate + '%'} · Impuesto incluido: {money(line.taxAmount!)}</small></>}
        </p>
        <span>{money(line.amount)}</span>
      </div>)}
      {receipt.loyalty&&<Notice>Canje: {receipt.loyalty.redeemedPoints} puntos · {money(receipt.loyalty.redeemedAmount)}<br/>Puntos de esta compra: {receipt.loyalty.earnedPoints} · {s.pending.some(p=>p.id===receipt.id)?'Pendientes de sincronización':'Confirmados'}<br/>Saldo conocido al preparar el cobro: {receipt.loyalty.knownBalance} puntos. Consulta el saldo actualizado antes de otro canje.</Notice>}<p>Productos: {money(receipt.products)}<br />Propina: {money(receipt.tip)}<br />Domicilio: {money(receipt.shipping)}<br />Subtotal: {money(receipt.subtotal)}<br />Redondeo: {money(receipt.rounding)}</p><h2>Total: {money(receipt.total)}</h2><div>{receipt.payments.map(p=><p key={p.method}>{methods[p.method]} · Recibido: {money(p.received)} · Aplicado: {money(p.applied)}</p>)}<p>Cambio: {money(receipt.change)}</p>{receipt.paymentCorrections?.map(c=><p key={c.id} className="small">Medio corregido el {when(c.occurredAtMs)} por {c.actorName}: antes {c.previousPayments.map(p=>`${methods[p.method]} ${money(p.applied)}`).join(' + ')}. Motivo: {c.reason}</p>)}</div><div className="receipt-actions"><button type="button" className="primary" onClick={() => window.print()}>Imprimir comprobante</button></div><div className="receipt-screen-only"><Notice>Copia del registro guardado. Consultarlo no genera otro cobro.</Notice></div></div></Dialog>}
  </div>;
}
createRoot(document.getElementById('root')!).render(<Pos />);
