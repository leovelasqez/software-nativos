import { useEffect, useRef, useState } from 'react';
import { CostTypeSelect, ItemCostType, saveCostType } from './CostType.tsx';
import { allPages, api, date } from './api.ts';
import { useBranchOperation } from './useBranchOperation.ts';
import { formText, money, unitLabel } from './format.ts';
import type { Me, BranchDetail, Warehouse } from './api.ts';
import { DecimalField, Dialog, Heading, Notice, Reason, SaveForm } from './components.tsx';
import { Icon } from './Icon.tsx';
import { matchesSearch } from './pos-ui.ts';
import './inventory.css';
const baseUnitText = (unit?: string) => unit === 'unit' ? 'unidad' : unit ?? '';

interface Stock { itemId: string; name: string; reference: string; baseUnit: string; quantity: string; minimum: string; low: boolean; initialActive?: boolean }
const movementLabels: Record<string, string> = { initial: 'Inventario inicial', reversal: 'Reversión', sale: 'Consumo por venta', waste: 'Desperdicio', refund: 'Devolución',
  purchase: 'Entrada por compra', purchase_void: 'Compra anulada', transfer_dispatch: 'Traslado enviado', transfer_receipt: 'Traslado recibido',
  adjustment_in: 'Ajuste por conteo (+)', adjustment_out: 'Ajuste por conteo (−)', internal_consumption: 'Consumo interno',
  import_initial: 'Inicial importado', import_entry: 'Entrada importada', import_adjustment_in: 'Ajuste importado (+)', import_adjustment_out: 'Ajuste importado (−)' };
// El motivo automático de una venta repite el título del movimiento: no se muestra.
const reasonOf = (m: Movement) => m.kind === 'sale' && m.reason === 'Consumo por cobro' ? '' : m.reason;
interface Movement { id: string; itemId: string; warehouseId: string; kind: string; quantity: string; reversesId: string | null; reversed?: boolean; reason: string; createdAt: string; entry: { quantity: string; unit: string; conversion: { factor: string; source: string } | null } | null }
interface CostReconciliation { id: string; itemId: string; warehouseId: string; unitCost: string; effectiveFrom: string; reason: string; createdAt: string }
type MovesPage = { items: Movement[]; nextCursor: string | null };

const quantityText = (n: string) => { const [whole, fraction = ''] = n.split('.'); const trimmed = fraction.replace(/0+$/, ''); return whole!.replace(/\B(?=(\d{3})+(?!\d))/g, '.') + (trimmed ? ',' + trimmed : ''); };
// Un saldo negativo se señala aparte; sin mínimo configurado no hay alerta (igual que el Resumen).
type Status = 'negative' | 'low' | 'unset' | 'ok';
const statusOf = (s: Stock): Status => Number(s.quantity) < 0 ? 'negative' : s.low ? 'low' : Number(s.minimum) === 0 ? 'unset' : 'ok';
const statusText: Record<Status, string> = { negative: 'Saldo negativo', low: 'En mínimo o por debajo', unset: 'Sin mínimo configurado', ok: 'Sobre el mínimo' };
const statusRank: Record<Status, number> = { negative: 0, low: 1, ok: 2, unset: 3 };
type Filter = 'all' | Status | 'nocost';
const byName = (a: Stock, b: Stock) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' });

// UX-1312-14: una venta descuenta varios insumos en la misma transacción (misma hora exacta);
// el historial los agrupa en una sola fila en vez de una fila por ingrediente.
function groupMoves(moves: Movement[]) {
  const groups: Movement[][] = [];
  for (const m of moves) { const last = groups.at(-1)?.[0]; if (last && last.createdAt === m.createdAt && last.kind === m.kind && last.reason === m.reason) groups.at(-1)!.push(m); else groups.push([m]); }
  return groups;
}

export function Inventory({ me, branchId, initialWarehouse = '', goCounts }: { me: Me; branchId: string; initialWarehouse?: string; goCounts?: () => void }) {
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]); const [selected, setSelected] = useState(''); const [stock, setStock] = useState<Stock[]>([]); const [stockSearch, setStockSearch] = useState(''); const [filter, setFilter] = useState<Filter>('all'); const [sort, setSort] = useState<'status' | 'name' | 'quantity'>('status');
  const [moves, setMoves] = useState<Movement[]>([]); const [movesCursor, setMovesCursor] = useState<string | null>(null); const [loadingMoves, setLoadingMoves] = useState(false); const [costs, setCosts] = useState<Record<string, string | null>>({}); const [reconciliations, setReconciliations] = useState<CostReconciliation[]>([]); const [error, setError] = useState('');
  const [form, setForm] = useState<{ kind: 'item' | 'initial' | 'minimum' | 'reverse' | 'reconcile'; stock?: Stock; move?: Movement } | null>(null); const [detail, setDetail] = useState<Stock | null>(null);
  const manage = me.user.actions.includes('inventory.manage'); const owner = me.user.role === 'owner' && me.user.actions.includes('cost.read'); const canWriteCost = me.user.role === 'owner' && me.user.actions.includes('cost.write'); const canReverse = manage && me.user.role !== 'cashier';
  useEffect(() => { void api<BranchDetail>(`/branches/${branchId}`).then(d => { setWarehouses(d.warehouses); setSelected(d.warehouses.find(w => w.id === initialWarehouse)?.id ?? d.warehouses.find(w => w.isDefault)?.id ?? d.warehouses[0]?.id ?? ''); }).catch(e => setError(e.message)); }, [branchId, initialWarehouse]);
  const refreshId = useRef(0); const [stockLoaded, setStockLoaded] = useState(false);
  async function refresh() {
    if (!selected) return; const generation = ++refreshId.current;
    try {
      // Existencias e historial se cargan por separado: si uno falla, el otro se sigue mostrando
      // y el aviso dice cuál faltó (UX-1312-01: antes la pantalla quedaba en "0 artículos").
      const [s, m] = await Promise.allSettled([allPages<Stock>(`/warehouses/${selected}/stock?branchId=${branchId}`), api<MovesPage>(`/warehouses/${selected}/movements?branchId=${branchId}&order=recent&limit=100`)]);
      if (generation !== refreshId.current) return;
      if (s.status === 'fulfilled') { setStock(s.value); setStockLoaded(true); }
      if (m.status === 'fulfilled') { setMoves(m.value.items); setMovesCursor(m.value.nextCursor); }
      setError(s.status === 'rejected' ? `No se pudieron cargar las existencias: ${(s.reason as Error).message}` : m.status === 'rejected' ? `No se pudo cargar el historial de movimientos: ${(m.reason as Error).message}` : '');
      if (owner) {
        const [values, history] = await Promise.all([allPages<{ itemId: string; unitCost: string | null }>(`/warehouses/${selected}/costs?branchId=${branchId}`), allPages<CostReconciliation>(`/warehouses/${selected}/cost-reconciliations?branchId=${branchId}`)]);
        if (generation === refreshId.current) { setCosts(Object.fromEntries(values.map(c => [c.itemId, c.unitCost]))); setReconciliations(history); }
      }
    } catch (e) { if (generation === refreshId.current) setError((e as Error).message); }
  }
  async function moreMoves() {
    if (!movesCursor || loadingMoves) return; const generation = refreshId.current; setLoadingMoves(true);
    try {
      const m = await api<MovesPage>(`/warehouses/${selected}/movements?branchId=${branchId}&order=recent&limit=100&before=${encodeURIComponent(movesCursor)}`);
      if (generation === refreshId.current) { setMoves(current => [...current, ...m.items]); setMovesCursor(m.nextCursor); }
    } catch (e) { if (generation === refreshId.current) setError((e as Error).message); } finally { setLoadingMoves(false); }
  }
  useEffect(() => { setStock([]); setStockLoaded(false); setMoves([]); setMovesCursor(null); setCosts({}); setReconciliations([]); setDetail(null); void refresh(); return () => { refreshId.current++; }; }, [selected]);
  const counts: Record<Filter, number> = { all: stock.length, negative: 0, low: 0, unset: 0, ok: 0, nocost: owner ? stock.filter(s => costs[s.itemId] == null).length : 0 };
  for (const s of stock) counts[statusOf(s)]++;
  const filters: [Filter, string][] = [['all', 'Todos'], ['negative', 'Negativos'], ['low', 'En mínimo o menos'], ['ok', 'Sobre el mínimo'], ['unset', 'Sin mínimo'], ...(owner ? [['nocost', 'Sin costo'] as [Filter, string]] : [])];
  const shownStock = stock.filter(s => matchesSearch(`${s.name} ${s.reference}`, stockSearch) && (filter === 'all' || (filter === 'nocost' ? costs[s.itemId] == null : statusOf(s) === filter)))
    .sort((a, b) => sort === 'name' ? byName(a, b) : sort === 'quantity' ? Number(a.quantity) - Number(b.quantity) || byName(a, b) : statusRank[statusOf(a)] - statusRank[statusOf(b)] || byName(a, b));
  const itemOf = (id: string) => stock.find(s => s.itemId === id);
  const warehouseName = warehouses.find(w => w.id === selected)?.name ?? '';
  const open = (kind: 'initial' | 'minimum' | 'reconcile', s: Stock) => setForm({ kind, stock: s });
  return <><Heading eyebrow="EXISTENCIAS POR BODEGA" title="Inventario" action={manage && <button className="primary" onClick={() => setForm({ kind: 'item' })}>+ Nuevo artículo</button>}>Materias primas, consumibles y productos terminados. Toca un artículo para ver sus movimientos y opciones.</Heading>{error && <Notice error>{error}</Notice>}
    {counts.negative > 0 && <div className="notice warning-notice inventory-negative-notice" role="status"><Icon name="warning"/><span>{counts.negative === 1 ? '1 artículo tiene' : `${counts.negative} artículos tienen`} saldo negativo en {warehouseName || 'esta bodega'}: se vendió más de lo registrado porque falta un conteo inicial. Cuenta lo que hay y regístralo en Conteos y ajustes; el conteo deja el saldo en lo contado.</span>{goCounts && manage && <button type="button" className="text-button" onClick={goCounts}>Ir a Conteos y ajustes</button>}</div>}
    <section className="panel operation-panel inventory-stock-panel"><div className="panel-toolbar inventory-toolbar">{warehouses.length > 1 ? <label>Bodega<select aria-label="Bodega" value={selected} onChange={e => setSelected(e.target.value)}>{warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</select></label> : <div className="inventory-warehouse"><span>Bodega</span><strong>{warehouseName || '—'}</strong></div>}<label className="search">Buscar artículo<input type="search" value={stockSearch} onChange={e => setStockSearch(e.target.value)} placeholder="Nombre o referencia" /></label><label className="inventory-sort">Ordenar<select aria-label="Ordenar" value={sort} onChange={e => setSort(e.target.value as typeof sort)}><option value="status">Primero lo que requiere atención</option><option value="name">Nombre (A-Z)</option><option value="quantity">Menor existencia</option></select></label></div>
      <div className="report-ranges inventory-filters" role="group" aria-label="Filtrar artículos">{filters.map(([id, label]) => <button key={id} type="button" className="report-range" aria-pressed={filter === id} onClick={() => setFilter(id)}>{label} <span className="inventory-filter-count">{counts[id]}</span></button>)}</div>
      {!stockLoaded && !error && <p className="empty">Cargando existencias…</p>}{stockLoaded && !stock.length && <p className="empty">Aún no hay artículos de inventario.</p>}{stock.length > 0 && !shownStock.length && <p className="empty">Ningún artículo coincide con el filtro{stockSearch.trim() ? ` y «${stockSearch.trim()}»` : ''}.</p>}
      {shownStock.length > 0 && <><div className={`inventory-list-head ${owner ? 'with-cost' : ''}`} aria-hidden="true"><span>Artículo</span><span>Existencia</span><span>Mínimo</span>{owner && <span>Costo</span>}<span>Estado</span></div>
      <ul className="inventory-list" aria-label={`Artículos · ${shownStock.length} de ${stock.length}`}>{shownStock.map(s => { const st = statusOf(s); const unit = unitLabel(s.baseUnit); return <li key={s.itemId}><button type="button" className={`inventory-item ${owner ? 'with-cost' : ''} is-${st}`} onClick={() => setDetail(s)}>
        <span className="inventory-item-name"><strong>{s.name}</strong><small>{s.reference}</small></span>
        <span className="inventory-item-qty">{quantityText(s.quantity)} {unit}</span>
        <span className="inventory-item-min"><small className="inventory-cell-label">Mín. </small>{Number(s.minimum) === 0 ? '—' : `${quantityText(s.minimum)} ${unit}`}</span>
        {owner && <span className="inventory-item-cost"><small className="inventory-cell-label">Costo/{unit} </small>{costs[s.itemId] == null ? 'Pendiente' : money(costs[s.itemId]!, 2)}</span>}
        <span className="inventory-item-status"><span className={`inventory-status is-${st}`}>{statusText[st]}</span></span>
      </button></li>; })}</ul></>}</section>
    <section className="panel movement-panel"><header className="section-heading"><div><h2>Historial de movimientos</h2><p className="muted small">Lo más reciente primero. Los consumos de una misma venta aparecen juntos.</p></div></header>{!moves.length && <p className="empty">Sin movimientos registrados.</p>}
      <ul className="movement-list">{groupMoves(moves).map(group => <li key={group[0]!.id}><MovementGroup group={group} itemOf={itemOf} canReverse={canReverse} reverse={m => setForm({ kind: 'reverse', move: m })} moves={moves} /></li>)}</ul>
      {movesCursor && <div className="row-actions panel-footer"><button className="secondary" disabled={loadingMoves} onClick={() => void moreMoves()}>{loadingMoves ? 'Cargando…' : 'Ver movimientos anteriores'}</button></div>}</section>
    {owner && <details className="panel inventory-costs"><summary><span className="eyebrow">HISTORIAL DE COSTOS</span><strong>Conciliaciones de costo</strong><span className="muted">{reconciliations.length ? `${reconciliations.length} registradas` : 'Ninguna todavía'}</span></summary>{!reconciliations.length && <p className="empty">Todavía no hay costos conciliados manualmente.</p>}{[...reconciliations].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(r => <article className="catalog-row operation-value-row" key={r.id}><div><h3>{itemOf(r.itemId)?.name ?? r.itemId}</h3><p>Vigente desde {r.effectiveFrom} · registrado {date(r.createdAt)}</p><p>{r.reason}</p></div><strong className="operation-value">{money(r.unitCost, 2)}</strong></article>)}</details>}
    {detail && !form && <ItemDialog stock={detail} branchId={branchId} warehouseId={selected} warehouseName={warehouseName} cost={owner ? costs[detail.itemId] ?? null : undefined} manage={manage} canCost={canWriteCost} canReverse={canReverse} open={kind => open(kind, detail)} reverse={m => setForm({ kind: 'reverse', move: m })} close={() => setDetail(null)} />}
    {form && <InventoryForm key={`${selected}-${form.kind}-${form.stock?.itemId ?? form.move?.id}`} form={form} branchId={branchId} warehouseId={selected} canCost={canWriteCost} close={() => setForm(null)} saved={async () => { setForm(null); setDetail(null); await refresh(); }} />}</>;
}

function MovementRow({ m, name, unit, canReverse, reverse, reversed }: { m: Movement; name?: string; unit: string; canReverse: boolean; reverse: (m: Movement) => void; reversed: boolean }) {
  return <article className="catalog-row operation-action-row movement-row"><div><h3>{movementLabels[m.kind] ?? 'Movimiento'}{name ? ` · ${name}` : ''}</h3><p><span className={`movement-qty ${Number(m.quantity) < 0 ? 'is-out' : 'is-in'}`}>{Number(m.quantity) > 0 ? '+' : ''}{quantityText(m.quantity)} {unit}</span> · {date(m.createdAt)}</p>{reasonOf(m) && <p>{reasonOf(m)}</p>}{m.entry && <p>Entrada: {quantityText(m.entry.quantity)} {unitLabel(m.entry.unit)}{m.entry.conversion && <> · Factor: {m.entry.conversion.factor} · Fuente: {m.entry.conversion.source}</>}</p>}{m.reversesId && <small>Corrige un movimiento anterior</small>}{reversed && <small>Revertido</small>}</div>{canReverse && m.kind === 'initial' && !reversed && <button className="secondary" onClick={() => reverse(m)}>Revertir inicial</button>}</article>;
}

function MovementGroup({ group, itemOf, canReverse, reverse, moves }: { group: Movement[]; itemOf: (id: string) => Stock | undefined; canReverse: boolean; reverse: (m: Movement) => void; moves: Movement[] }) {
  const isReversed = (m: Movement) => m.reversed ?? moves.some(r => r.reversesId === m.id);
  if (group.length === 1) { const m = group[0]!; const item = itemOf(m.itemId); return <MovementRow m={m} name={item?.name ?? 'Artículo'} unit={unitLabel(item?.baseUnit)} canReverse={canReverse} reverse={reverse} reversed={isReversed(m)} />; }
  const first = group[0]!;
  return <details className="movement-group"><summary><span className="movement-group-title"><strong>{movementLabels[first.kind] ?? 'Movimientos'} · {group.length} artículos</strong><small>{date(first.createdAt)}{reasonOf(first) ? ` · ${reasonOf(first)}` : ''}</small></span><span className="movement-group-preview">{group.slice(0, 3).map(m => itemOf(m.itemId)?.name ?? 'Artículo').join(', ')}{group.length > 3 ? ` y ${group.length - 3} más` : ''}</span></summary>
    <ul>{group.map(m => { const item = itemOf(m.itemId); return <li key={m.id}><span>{item?.name ?? 'Artículo'}</span><span className={`movement-qty ${Number(m.quantity) < 0 ? 'is-out' : 'is-in'}`}>{Number(m.quantity) > 0 ? '+' : ''}{quantityText(m.quantity)} {unitLabel(item?.baseUnit)}</span>{canReverse && m.kind === 'initial' && !isReversed(m) && <button className="secondary" onClick={() => reverse(m)}>Revertir inicial</button>}</li>; })}</ul></details>;
}

function ItemDialog({ stock: s, branchId, warehouseId, warehouseName, cost, manage, canCost, canReverse, open, reverse, close }: { stock: Stock; branchId: string; warehouseId: string; warehouseName: string; cost: string | null | undefined; manage: boolean; canCost: boolean; canReverse: boolean; open: (kind: 'initial' | 'minimum' | 'reconcile') => void; reverse: (m: Movement) => void; close: () => void }) {
  const [moves, setMoves] = useState<Movement[] | null>(null); const [cursor, setCursor] = useState<string | null>(null); const [error, setError] = useState(''); const [loading, setLoading] = useState(false);
  const url = `/warehouses/${warehouseId}/movements?branchId=${branchId}&order=recent&limit=20&itemId=${encodeURIComponent(s.itemId)}`;
  useEffect(() => { let active = true; void api<MovesPage>(url).then(r => { if (active) { setMoves(r.items); setCursor(r.nextCursor); } }).catch(e => { if (active) { setMoves([]); setError((e as Error).message); } }); return () => { active = false; }; }, [url]);
  async function more() { if (!cursor) return; setLoading(true); try { const r = await api<MovesPage>(`${url}&before=${encodeURIComponent(cursor)}`); setMoves(m => [...(m ?? []), ...r.items]); setCursor(r.nextCursor); } catch (e) { setError((e as Error).message); } finally { setLoading(false); } }
  const st = statusOf(s); const unit = unitLabel(s.baseUnit);
  return <Dialog className="operation-dialog inventory-item-dialog" eyebrow={`${s.reference} · ${warehouseName}`} title={s.name} onClose={close}>
    <dl className="inventory-item-facts"><div><dt>Existencia</dt><dd className={`is-${st}`}>{quantityText(s.quantity)} {unit}</dd></div><div><dt>Mínimo</dt><dd>{Number(s.minimum) === 0 ? 'Sin configurar' : `${quantityText(s.minimum)} ${unit}`}</dd></div>{cost !== undefined && <div><dt>Costo por {unit}</dt><dd>{cost == null ? 'Pendiente' : money(cost, 2)}</dd></div>}<div><dt>Estado</dt><dd><span className={`inventory-status is-${st}`}>{statusText[st]}</span></dd></div></dl>
    {st === 'negative' && <div className="notice warning-notice" role="status"><Icon name="warning"/><span>El saldo es negativo porque se vendió más de lo registrado en esta bodega. Para corregirlo, cuenta lo que hay y regístralo en Conteos y ajustes.</span></div>}
    {manage && <div className="row-actions inventory-item-actions">{!s.initialActive && <button className="secondary" aria-label={`Registrar inicial · ${s.name}`} onClick={() => open('initial')}>Registrar inicial</button>}<button className="secondary" aria-label={`Mínimo · ${s.name}`} onClick={() => open('minimum')}>{Number(s.minimum) === 0 ? 'Configurar mínimo' : 'Cambiar mínimo'}</button>{canCost && <button className="secondary" aria-label={`Conciliar costo · ${s.name}`} onClick={() => open('reconcile')}>Conciliar costo</button>}</div>}
    {cost !== undefined && <ItemCostType itemId={s.itemId} canWrite={canCost} />}
    <h3 className="inventory-item-history-title">Movimientos de este artículo</h3>{error && <Notice error>{error}</Notice>}
    {moves === null ? <p className="empty" role="status">Cargando…</p> : !moves.length ? <p className="empty">Sin movimientos en esta bodega.</p> : <ul className="movement-list">{moves.map(m => <li key={m.id}><MovementRow m={m} unit={unit} canReverse={canReverse} reverse={reverse} reversed={m.reversed ?? moves.some(r => r.reversesId === m.id)} /></li>)}</ul>}
    {cursor && <div className="row-actions"><button className="secondary" disabled={loading} onClick={() => void more()}>{loading ? 'Cargando…' : 'Ver anteriores'}</button></div>}
  </Dialog>;
}
function InventoryForm({ form, branchId, warehouseId, canCost, close, saved }: { form: { kind: string; stock?: Stock; move?: Movement }; branchId: string; warehouseId: string; canCost: boolean; close: () => void; saved: () => Promise<void> }) {
  const send = useBranchOperation(branchId); const title = { item: 'Nuevo artículo', initial: 'Registrar inventario inicial', minimum: 'Configurar mínimo', reverse: 'Revertir inventario inicial', reconcile: 'Conciliar costo' }[form.kind]!;
  return <Dialog className="operation-dialog" title={title} onClose={close}><SaveForm label="Guardar registro" onSave={async d => {
    const reason = formText(d, 'reason'); const root = `/warehouses/${warehouseId}`;
    if (form.kind === 'item') { const item = await send('/items', { name: formText(d, 'name'), reference: formText(d, 'reference'), kind: formText(d, 'kind'), baseUnit: formText(d, 'unit'), reason }) as { id: string }; if (canCost) await saveCostType(item.id, formText(d, 'costCategory')); }
    if (form.kind === 'initial') await send(root + '/initial', { itemId: form.stock!.itemId, quantity: formText(d, 'quantity'), unit: formText(d, 'unit'), conversion: formText(d, 'factor') ? { factor: formText(d, 'factor'), source: formText(d, 'source') } : null, unitCost: canCost && formText(d, 'cost') ? formText(d, 'cost') : null, reason });
    if (form.kind === 'minimum') await send(root + '/minimum', { itemId: form.stock!.itemId, minimum: formText(d, 'minimum'), reason }, 'PUT');
    if (form.kind === 'reverse') await send(root + '/reversals', { movementId: form.move!.id, reason });
    if (form.kind === 'reconcile') await send(root + '/cost-reconciliations', { itemId: form.stock!.itemId, unitCost: formText(d, 'cost'), effectiveFrom: formText(d, 'effectiveFrom'), reason });
    await saved();
  }}>{form.stock && <p>{form.stock.name} · Unidad base: {unitLabel(form.stock.baseUnit)}</p>}{form.kind === 'item' && <><label>Nombre del artículo<input name="name" minLength={2} maxLength={100} required /></label><label>Referencia<input name="reference" minLength={2} maxLength={100} required /></label><label>Tipo de artículo<select aria-label="Tipo de artículo" name="kind"><option value="raw">Materia prima</option><option value="consumable">Consumible / empaque</option></select></label><label>Unidad base<select aria-label="Unidad base" name="unit"><option value="g">Gramos (g)</option><option value="ml">Mililitros (ml)</option><option value="unit">Unidades</option></select></label>{canCost && <CostTypeSelect />}</>}
    {form.kind === 'initial' && <>{form.stock && Number(form.stock.quantity) < 0 && <Notice>El saldo actual es {quantityText(form.stock.quantity)} {unitLabel(form.stock.baseUnit)}. El inicial se suma a ese saldo: si contaste lo que hay en la bodega, usa Conteos y ajustes para dejarlo exacto.</Notice>}<DecimalField label="Cantidad inicial" name="quantity" /><label>Unidad de entrada<input name="unit" defaultValue={form.stock?.baseUnit} maxLength={40} required autoComplete="off" /></label><p className="muted">g/kg y ml/l se convierten automáticamente. Para otra unidad, completa el factor y su fuente.</p><DecimalField label="Factor a unidad base (opcional)" name="factor" required={false} /><label>Fuente de conversión<input name="source" minLength={2} maxLength={100} /></label>{canCost && <DecimalField label={`Costo por ${baseUnitText(form.stock?.baseUnit)} (COP, opcional)`} name="cost" required={false} />}<p className="muted">Solo se admite un inicial vigente por artículo y bodega. Usa una reversión para corregirlo.</p></>}
    {form.kind === 'minimum' && <DecimalField label={`Mínimo en unidad base (${unitLabel(form.stock?.baseUnit)})`} name="minimum" initial={form.stock?.minimum.replace(/\.0+$/, '')} />}{form.kind === 'reverse' && <Notice>Se registrará un movimiento inverso de {quantityText(form.move?.quantity ?? '0')} {unitLabel(form.stock?.baseUnit)}. El original permanecerá en el historial.</Notice>}{form.kind === 'reconcile' && <><DecimalField label={`Costo por ${baseUnitText(form.stock?.baseUnit)} (COP)`} name="cost" /><label>Vigente desde<input name="effectiveFrom" type="date" defaultValue={new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date())} required /></label><Notice>Este registro no modifica existencias ni borra costos anteriores. Rige hasta la siguiente compra o conciliación con fecha igual o posterior. El motivo deja trazabilidad de la conciliación.</Notice></>}<Reason auto={{ item: 'Alta de artículo', initial: 'Inventario inicial', minimum: 'Cambio de mínimo' }[form.kind]} /></SaveForm></Dialog>;
}
