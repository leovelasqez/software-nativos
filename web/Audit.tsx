import { useEffect, useState } from 'react';
import { api, date } from './api.ts';
import type { Audit as AuditEntry, Me } from './api.ts';
import { Heading, Notice } from './components.tsx';
const actions: Record<string, string> = { 'setup.completed': 'Configuración inicial', 'session.login': 'Inicio de sesión', 'session.logout': 'Cierre de sesión',
  'user.created': 'Usuario creado', 'user.updated': 'Usuario actualizado', 'branch.created': 'Sucursal creada', 'branch.updated': 'Sucursal actualizada',
  'warehouses.created': 'Bodega creada', 'warehouses.updated': 'Bodega actualizada', 'devices.created': 'Equipo creado', 'devices.updated': 'Equipo actualizado',
  'agent.access_updated': 'Acceso de agente actualizado', 'agent.product_price_updated': 'Precio de catálogo actualizado por un agente',
  'agent.inventory_imported': 'Inventario actualizado por un agente', 'agent.catalog_imported': 'Catálogo importado por un agente',
  'agent.supplier_created': 'Proveedor creado por un agente', 'agent.purchase_registered': 'Factura de proveedor registrada por un agente',
  'catalog.post./api/purchases': 'Compra registrada', 'catalog.post./api/purchases/:id/void': 'Compra anulada',
  // UX-1312-05: operaciones de Caja y de catálogo/inventario en lenguaje del negocio (antes se veía el código interno).
  'sale.split': 'Venta cobrada', 'sale.charge': 'Venta cobrada', 'sale.refund': 'Devolución registrada', 'sale.payment_correction': 'Medio de pago corregido', 'order.save': 'Pedido guardado',
  'order.prepare': 'Pedido enviado a preparación', 'order.cancel': 'Productos cancelados de un pedido', 'shift.open': 'Turno abierto',
  'shift.close': 'Turno cerrado', 'cash.movement': 'Movimiento de caja (gasto, retiro, ingreso o corrección)', 'pos.enrolled': 'Caja conectada al servidor',
  'pos.quarantine.reviewed': 'Rechazo de Caja revisado', 'customer.created': 'Cliente creado', 'agent.created': 'Agente de IA conectado',
  'agent.rotated': 'Credencial de agente renovada', 'backup.created': 'Respaldo creado', 'backup.verified': 'Respaldo verificado',
  'backup.restore_checked': 'Restauración de respaldo probada', 'alegra_history.import': 'Historial de Alegra cargado',
  'seller.commission.updated': 'Comisión de vendedor actualizada', 'catalog.excel_imported': 'Catálogo importado desde Excel',
  'notification.low_stock_evaluated': 'Mínimos de inventario evaluados', 'notification.simulated': 'Reporte de WhatsApp de prueba',
  'catalog.post./api/customers': 'Cliente creado', 'catalog.post./api/items': 'Artículo de inventario creado', 'catalog.post./api/products': 'Producto creado',
  'catalog.put./api/products/:id': 'Producto editado', 'catalog.post./api/products/:id/archive': 'Producto archivado',
  'catalog.post./api/products/:id/restore': 'Producto restaurado', 'catalog.post./api/products/:id/recipes': 'Receta guardada',
  'catalog.post./api/suppliers': 'Proveedor creado', 'catalog.post./api/transfers': 'Traslado creado', 'catalog.post./api/transfers/:id/dispatch': 'Traslado enviado',
  'catalog.post./api/transfers/:id/receive': 'Traslado recibido', 'catalog.post./api/warehouses/:id/cost-reconciliations': 'Costo conciliado',
  'catalog.post./api/warehouses/:id/counts': 'Conteo de inventario registrado', 'catalog.post./api/warehouses/:id/initial': 'Saldo inicial registrado',
  'catalog.post./api/warehouses/:id/internal-consumptions': 'Consumo interno registrado', 'catalog.post./api/warehouses/:id/reversals': 'Movimiento de inventario revertido',
  'catalog.put./api/warehouses/:id/minimum': 'Mínimo de inventario actualizado' };
const label = (action: string) => actions[action] ?? (action.startsWith('loyalty.') || action.includes('/api/loyalty') ? 'Fidelización: puntos o reglas actualizados' : `Otra operación (${action})`);
const who = (item: AuditEntry) => item.actorName ?? (item.actorKind === 'agent' ? 'Agente de IA' : 'Usuario eliminado');
const groups = [['', 'Todo'], ['sales', 'Ventas, pedidos y caja'], ['inventory', 'Inventario y compras'], ['catalog', 'Productos y recetas'], ['access', 'Accesos y usuarios'], ['settings', 'Configuración y respaldos']] as const;
export function Audit({ me }: { me: Me }) {
  const [items, setItems] = useState<AuditEntry[]>([]); const [cursor, setCursor] = useState<string | null>(null);
  const [filter, setFilter] = useState(''); const [group, setGroup] = useState(''); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true; setBusy(true); setError(''); setItems([]); setCursor(null);
    void api<{ items: AuditEntry[]; nextCursor: string | null }>(`/audit?limit=20${filter ? `&branchId=${filter}` : ''}${group ? `&group=${group}` : ''}`)
      .then(r => { if (active) { setItems(r.items); setCursor(r.nextCursor); } }).catch(e => { if (active) setError(e.message); }).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [filter, group, revision]);
  return <><Heading eyebrow="TRAZABILIDAD" title="Auditoría" action={<button className="secondary" disabled={busy} onClick={() => setRevision(revision + 1)}>Actualizar</button>}>Quién cambió qué, cuándo y por qué.</Heading>
    {error && <Notice error>{error}</Notice>}<section className="panel"><div className="panel-toolbar audit-toolbar"><label>Filtrar por sucursal<select value={filter} onChange={e => setFilter(e.target.value)}><option value="">Todos mis locales y accesos</option>{me.branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label><label>Tipo de cambio<select value={group} onChange={e => setGroup(e.target.value)}>{groups.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label><span className="muted">Hora de Colombia</span></div>
      <div className="audit-list">{items.map(item => <article key={item.id} className="audit-row"><span className="audit-dot" aria-hidden="true" /><div><div className="audit-title"><strong>{label(item.action)}</strong><time dateTime={item.occurredAt}>{date(item.occurredAt)}</time></div><p>{item.reason}</p><span className="small">{me.branches.find(b => b.id === item.branchId)?.name ?? 'Todo el negocio'} · {who(item)} · Registro #{item.id}</span>
        <details><summary>Ver detalle del registro</summary><dl className="audit-meta"><dt>Quién</dt><dd>{who(item)}</dd><dt>Id de usuario</dt><dd>{item.actorId}</dd><dt>Sesión de equipo</dt><dd>{item.deviceId}</dd><dt>Operación</dt><dd>{item.operationId}</dd></dl><pre>{JSON.stringify(item.changes, null, 2)}</pre></details></div></article>)}</div>
      {!items.length && <p className="empty" role="status">{busy ? 'Cargando registros…' : 'No hay registros para este filtro.'}</p>}
      {cursor && <div className="panel-footer"><button className="secondary" disabled={busy} onClick={async () => {
        setBusy(true); try { const r = await api<{ items: AuditEntry[]; nextCursor: string | null }>(`/audit?limit=20&before=${cursor}${filter ? `&branchId=${filter}` : ''}${group ? `&group=${group}` : ''}`); setItems([...items, ...r.items]); setCursor(r.nextCursor); }
        catch (e) { setError((e as Error).message); } finally { setBusy(false); }
      }}>{busy ? 'Cargando…' : 'Ver registros anteriores'}</button></div>}</section></>;
}
