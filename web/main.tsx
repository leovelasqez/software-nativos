import './offline/register.ts';
import './theme.css';
import { Component, Fragment, lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { createRoot } from 'react-dom/client';
import { api, roles } from './api.ts';
import type { Me } from './api.ts';
import { Logo, ThemeToggle, SaveForm, Notice, usePageStart } from './components.tsx';
import { adminAvailable } from './format.ts';
import type { Action } from '../src/contracts.ts';
import { Dashboard } from './Dashboard.tsx';
import { Icon } from './Icon.tsx';
import type { IconName } from './Icon.tsx';

const Loyalty = lazy(() => import('./Loyalty.tsx').then(m => ({ default: m.Loyalty })));
const Users = lazy(() => import('./Users.tsx').then(m => ({ default: m.Users })));
const Sellers = lazy(() => import('./Sellers.tsx').then(m => ({ default: m.Sellers })));
const Branches = lazy(() => import('./Branches.tsx').then(m => ({ default: m.Branches })));
const Audit = lazy(() => import('./Audit.tsx').then(m => ({ default: m.Audit })));
const Customers = lazy(() => import('./Customers.tsx').then(m => ({ default: m.Customers })));
const Catalog = lazy(() => import('./Catalog.tsx').then(m => ({ default: m.Catalog })));
const Recipes = lazy(() => import('./Catalog.tsx').then(m => ({ default: m.Recipes })));
const Inventory = lazy(() => import('./Inventory.tsx').then(m => ({ default: m.Inventory })));
const Purchases = lazy(() => import('./Purchases.tsx').then(m => ({ default: m.Purchases })));
const Counts = lazy(() => import('./InventoryOperations.tsx').then(m => ({ default: m.Counts })));
const Transfers = lazy(() => import('./InventoryOperations.tsx').then(m => ({ default: m.Transfers })));
const Reports = lazy(() => import('./Reports.tsx').then(m => ({ default: m.Reports })));
const AlegraHistory = lazy(() => import('./AlegraHistory.tsx').then(m => ({ default: m.AlegraHistory })));
const Backups = lazy(() => import('./Backups.tsx').then(m => ({ default: m.Backups })));
const Notifications = lazy(() => import('./Notifications.tsx').then(m => ({ default: m.Notifications })));
const Agents = lazy(() => import('./Agents.tsx').then(m => ({ default: m.Agents })));
const Classification = lazy(() => import('./Classification.tsx').then(m => ({ default: m.Classification })));
const Projections = lazy(() => import('./Projections.tsx').then(m => ({ default: m.Projections })));

type Page = 'summary' | 'users' | 'sellers' | 'branches' | 'audit' | 'products' | 'recipes' | 'inventory' | 'transfers' | 'counts' | 'purchases' | 'customers' | 'loyalty' | 'reports' | 'alegra' | 'backups' | 'notifications' | 'agents' | 'classification' | 'projections';
const pages: { id: Page; name: string; icon: string; admin?: boolean }[] = [
  { id: 'summary', name: 'Resumen', icon: '◫' }, { id: 'reports', name: 'Informes', icon: '▥' },
  { id: 'inventory', name: 'Inventario', icon: '▤' }, { id: 'purchases', name: 'Compras y proveedores', icon: '▧' },
  { id: 'transfers', name: 'Traslados', icon: '⇄' }, { id: 'counts', name: 'Conteos y ajustes', icon: '±' },
  { id: 'products', name: 'Productos', icon: '◇' }, { id: 'recipes', name: 'Recetas', icon: '≋' },
  { id: 'customers', name: 'Clientes', icon: '♧' }, { id: 'loyalty', name: 'Fidelización', icon: '☆' },
  { id: 'branches', name: 'Sucursales y bodegas', icon: '⌂' }, { id: 'sellers', name: 'Vendedores', icon: '♧', admin: true },
  { id: 'users', name: 'Usuarios y roles', icon: '♧', admin: true }, { id: 'alegra', name: 'Historial Alegra', icon: '▥' },
  { id: 'notifications', name: 'WhatsApp', icon: '◌', admin: true }, { id: 'agents', name: 'Agentes de IA', icon: '◌', admin: true },
  { id: 'projections', name: 'Proyecciones del mes', icon: '▤', admin: true },
  { id: 'classification', name: 'Clasificar gastos y costos', icon: '▥', admin: true },
  { id: 'audit', name: 'Auditoría', icon: '≡', admin: true }, { id: 'backups', name: 'Respaldo y recuperación', icon: '▣', admin: true },
];
// UX-1312-04: el menú se agrupa por tarea para que las opciones del dueño no queden escondidas al final de una lista larga.
const navGroups: { label: string; pages: Page[] }[] = [
  { label: 'INVENTARIO', pages: ['inventory', 'purchases', 'transfers', 'counts'] },
  { label: 'CATÁLOGO', pages: ['products', 'recipes'] },
  { label: 'CLIENTES', pages: ['customers', 'loyalty'] },
  { label: 'PROYECCIONES', pages: ['projections', 'classification'] },
  { label: 'CONFIGURACIÓN', pages: ['branches', 'sellers', 'users', 'alegra', 'notifications', 'agents', 'audit', 'backups'] },
];
// UX-1312-03: el selector de sucursal solo aparece donde cambia lo que se ve. Catálogo, recetas, fidelización,
// Historial Alegra (tiene su filtro Sede), Auditoría (su propio filtro) y la configuración del dueño son de todo el negocio.
// Cajero con permisos de compras o inventario (Leo, 13-12-2026): solo ve las pantallas de esas tareas e Informes (13-12), sin Resumen.
const cashierPages: Partial<Record<Page, Action[]>> = { inventory: ['inventory.manage', 'purchase.write'], reports: ['inventory.manage', 'purchase.write'], purchases: ['purchase.write'], transfers: ['inventory.manage'], counts: ['inventory.manage'] };
const pageAllowed = (me: Me, page: Page) => me.user.role !== 'cashier' || (cashierPages[page] ?? []).some(a => me.user.actions.includes(a));
const firstPage = (me: Me): Page => pageAllowed(me, 'summary') ? 'summary' : (Object.keys(cashierPages) as Page[]).find(p => pageAllowed(me, p)) ?? 'summary';
const branchScoped = new Set<Page>(['summary', 'branches', 'inventory', 'purchases', 'transfers', 'counts', 'customers', 'reports']);
// Cada sección tiene su dirección (/?seccion=inventario): recargar deja en el mismo sitio y Atrás vuelve a la sección anterior.
// Estas secciones eligen la sucursal en sus propios filtros: arriba no se anuncia otra cosa.
const ownScope = new Set<Page>(['projections', 'alegra', 'audit']);
const slugs: Record<Page, string> = { summary: '', reports: 'informes', inventory: 'inventario', purchases: 'compras', transfers: 'traslados', counts: 'conteos', products: 'productos', recipes: 'recetas',
  customers: 'clientes', loyalty: 'fidelizacion', branches: 'sucursales', sellers: 'vendedores', users: 'usuarios', alegra: 'historial-alegra', notifications: 'whatsapp', agents: 'agentes',
  projections: 'proyecciones', classification: 'clasificar', audit: 'auditoria', backups: 'respaldo' };
// Al recargar se conserva la sucursal elegida en esta pestaña: volver sola a la primera hacía registrar en el local equivocado.
const branchKey = 'nativos-branch';
function pickBranch(me: Me, current = '') {
  let saved = ''; try { saved = sessionStorage.getItem(branchKey) ?? ''; } catch { /* sin almacenamiento */ }
  return [current, saved].find(id => me.branches.some(b => b.id === id)) ?? me.branches[0]?.id ?? '';
}
const pageUrl = (page: Page) => slugs[page] ? `/?seccion=${slugs[page]}` : '/';
function pageFromUrl(): Page {
  if (linkedNotification()) return 'notifications';
  const slug = new URLSearchParams(location.search).get('seccion');
  return (slug && (Object.keys(slugs) as Page[]).find(p => slugs[p] === slug)) || 'summary';
}
const linkedNotification = () => /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(new URLSearchParams(location.search).get('notification')??'');
const pageIcons: Record<Page, IconName> = { summary: 'dashboard', branches: 'branches', products: 'package', recipes: 'recipes', inventory: 'boxes', purchases: 'purchases', transfers: 'transfers', counts: 'counts', customers: 'customers', loyalty: 'loyalty', reports: 'reports', alegra: 'receipt', sellers: 'sellers', users: 'userAdmin', audit: 'audit', notifications: 'notifications', backups: 'backup', agents: 'agents', classification: 'filters', projections: 'reports' };
class PageErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) return <Notice error>No se pudo abrir esta sección. <button className="secondary" onClick={() => location.reload()}>Recargar Nativos</button></Notice>;
    return this.props.children;
  }
}
function PageReady({ main }: { main: RefObject<HTMLElement | null> }) {
  useLayoutEffect(() => {
    const content = main.current;
    if (content && document.activeElement === content) content.querySelector('h1')?.focus({ preventScroll: true });
  }, [main]);
  return null;
}
function App() {
  const [me, setMe] = useState<Me | null>(null); const [setup, setSetup] = useState(false);
  const [setupTokenRequired, setSetupTokenRequired] = useState(false);
  const [ready, setReady] = useState(false); const [error, setError] = useState('');
  const [pageState, setPage] = useState<Page>(pageFromUrl);
  const isAdmin = me?.user.role === 'owner' && me.user.actions.includes('settings.manage');
  // Una dirección guardada puede apuntar a una sección que este usuario no ve; WhatsApp explica por sí misma que es del dueño.
  const hidden = (p: Page) => !isAdmin && p !== 'notifications' && Boolean(pages.find(x => x.id === p)?.admin);
  const page = me && (!pageAllowed(me, pageState) || hidden(pageState)) ? firstPage(me) : pageState; const [branchId, setBranchId] = useState(''); const [menuOpen, setMenuOpen] = useState(false);
  const [overviewBranch, setOverviewBranch] = useState('all'); const [inventoryWarehouse, setInventoryWarehouse] = useState('');
  const main = usePageStart(page); const nav = useRef<HTMLElement>(null);
  const pageName = pages.find(p => p.id === page)?.name;
  useEffect(() => { document.title = me && pageName ? `${pageName} · Nativos` : 'Nativos · Administración'; }, [me, pageName]);
  // La sección abierta siempre queda a la vista en el menú, aunque esté al final de la lista.
  useEffect(() => {
    const list = nav.current; const current = list?.querySelector<HTMLElement>('[aria-current=page]');
    if (!list || !current) return;
    const box = list.getBoundingClientRect(); const item = current.getBoundingClientRect(); const margin = 40;
    if (item.top < box.top + margin) list.scrollTop -= box.top + margin - item.top;
    else if (item.bottom > box.bottom - margin) list.scrollTop += item.bottom - (box.bottom - margin);
  }, [me, page]);
  function navigate(next: Page, targetBranch?: string, warehouse = '') { if (next !== pageState) history.pushState(null, '', pageUrl(next)); setInventoryWarehouse(next === 'inventory' ? warehouse : ''); if (targetBranch) { setBranchId(targetBranch); setOverviewBranch(targetBranch); } setPage(next); setMenuOpen(false); }
  async function refresh() {
    const value = await api<Me>('/me'); setMe(value); setBranchId(old => pickBranch(value, old));
  }
  async function init() {
    setError('');
    try {
      const status = await api<{ setupRequired: boolean; setupTokenRequired?: boolean }>('/status'); setSetup(status.setupRequired); setSetupTokenRequired(status.setupTokenRequired === true);
      if (!status.setupRequired) {
        const response = await fetch('/api/me', { cache: 'no-store' });
        if (response.ok) { const value: Me = await response.json(); setMe(value); setBranchId(pickBranch(value)); }
        else if (response.status !== 401) throw new Error('No se pudo consultar el servidor.');
      }
    } catch (e) { setError((e as Error).message); } finally { setReady(true); }
  }
  useEffect(() => { void init(); const expire = () => setMe(null); const back = () => { setInventoryWarehouse(''); setPage(pageFromUrl()); setMenuOpen(false); };
    window.addEventListener('session-expired', expire); window.addEventListener('popstate', back);
    return () => { window.removeEventListener('session-expired', expire); window.removeEventListener('popstate', back); };
  }, []);
  useEffect(() => { if (branchId) try { sessionStorage.setItem(branchKey, branchId); } catch { /* la sección abre en la primera sucursal */ } }, [branchId]);
  const signedOut = () => { try { sessionStorage.removeItem(branchKey); } catch { /* sin almacenamiento */ } history.replaceState(null, '', '/'); setMe(null); setPage('summary'); };
  if (!ready) return <div className="loading"><Logo /><p role="status">Preparando tu espacio…</p></div>;
  if (!me) return <div className="auth-shell"><div className="auth-story"><Logo /><div className="story-copy"><span className="eyebrow">NATIVOS · VIDA Y BIENESTAR</span><h1>Todo tu negocio.<br /><span>Un mismo lugar.</span></h1><p>Una vista clara de tus ventas, tu inventario y cada uno de tus locales.</p><div className="story-locations"><span>Milán</span><span>Centro</span></div></div><span className="story-footer">Nativos · Vida y bienestar</span></div>
    <main className="auth-main"><div className="auth-theme"><ThemeToggle /></div><div className="auth-card"><span className="eyebrow">{setup ? 'PRIMER ACCESO' : 'BIENVENIDO DE NUEVO'}</span><h2>{setup ? 'Configura tu acceso' : 'Inicia sesión'}</h2><p>{setup ? 'Crea el usuario del dueño para comenzar a administrar Nativos.' : 'Ingresa con el usuario asignado a tu equipo.'}</p>
      {error ? <><Notice error>{error}</Notice><button className="secondary" onClick={() => void init()}>Volver a conectar</button></> : <SaveForm label={setup ? 'Crear mi acceso' : 'Entrar a Nativos'} onSave={async data => {
        await api(setup ? '/setup' : '/login', 'POST', { ...(setup ? { name: String(data.get('name')), ...(setupTokenRequired ? { setupToken: String(data.get('setupToken')) } : {}) } : {}), login: String(data.get('login')), password: String(data.get('password')) });
        setSetup(false); await refresh(); setPage(pageFromUrl());
      }}>{setup && <label>Nombre completo<input name="name" minLength={2} maxLength={100} required autoComplete="name" /></label>}
        {setup && setupTokenRequired && <label>Clave de instalación<input name="setupToken" aria-label="Clave de instalación" type="password" minLength={43} maxLength={128} required autoComplete="off" spellCheck={false} /><small>Usa la clave privada suministrada para esta instalación.</small></label>}
        <label>Usuario<input name="login" minLength={3} maxLength={64} required pattern="[a-zA-Z0-9_.\-]+" autoComplete="username" autoCapitalize="none" spellCheck={false} /></label>
        <label>Contraseña<input name="password" type="password" aria-label="Contraseña" aria-describedby={setup ? 'password-help' : undefined} minLength={setup ? 12 : 1} maxLength={128} required autoComplete={setup ? 'new-password' : 'current-password'} />{setup && <small id="password-help">Usa al menos 12 caracteres. Tú eliges tus credenciales.</small>}</label>
      </SaveForm>}<p className="auth-footnote"><a href="/caja">Abrir Caja, incluso sin conexión</a></p></div></main></div>;
  if (!adminAvailable(me.user)) return <div className="auth-shell"><div className="auth-story"><Logo /><div className="story-copy"><span className="eyebrow">NATIVOS · VIDA Y BIENESTAR</span><h1>Tu trabajo está en Caja.</h1><p>Administración es para dueños y administradores.</p></div></div>
    <main className="auth-main"><div className="auth-theme"><ThemeToggle /></div><div className="auth-card"><span className="eyebrow">ACCESO DE CAJERO</span><h2>Hola, {me.user.name.split(' ')[0]}</h2><p>Tu usuario es de cajero: vende, cobra y maneja tu turno desde Caja.</p>{error && <Notice error>{error}</Notice>}
      <div className="cashier-gate"><a className="primary" href="/caja">Abrir Caja</a>
      <button className="secondary" onClick={async () => { try { await api('/logout', 'POST', {}); signedOut(); } catch (e) { setError((e as Error).message); } }}>Cerrar sesión</button></div></div></main></div>;
  const admin = isAdmin;
  const allowAll = (page === 'summary') && me.branches.length > 1;
  const activeBranch = allowAll && (overviewBranch === 'all' || me.branches.some(b => b.id === overviewBranch)) ? overviewBranch : branchId;
  return <div className="app-shell"><a className="skip-link" href="#main">Ir al contenido</a><aside className={`sidebar ${menuOpen ? 'is-open' : ''}`}><div className="sidebar-brand"><Logo /><button className="mobile-menu" aria-label="Mostrar navegación" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}><Icon name={menuOpen ? 'close' : 'menu'}/></button></div>
    <nav ref={nav} aria-label="Navegación principal"><span className="nav-label">TU ESPACIO</span>{pageAllowed(me, 'summary') && <button aria-current={page === 'summary' ? 'page' : undefined} onClick={() => navigate('summary')}><Icon name="dashboard"/>Resumen</button>}<a className="nav-link" href="/caja"><Icon name="store"/>Caja y ventas</a>{pageAllowed(me, 'reports') && <button aria-current={page === 'reports' ? 'page' : undefined} onClick={() => navigate('reports')}><Icon name="reports"/>Informes</button>}
      {navGroups.map(g => { const shown = pages.filter(p => g.pages.includes(p.id) && (!p.admin || admin) && pageAllowed(me, p.id)).sort((a, b) => g.pages.indexOf(a.id) - g.pages.indexOf(b.id)); return shown.length > 0 && <Fragment key={g.label}><span className="nav-label nav-group-label">{g.label}</span>{shown.map(p => <button key={p.id} aria-current={page === p.id ? 'page' : undefined} onClick={() => navigate(p.id)}><Icon name={pageIcons[p.id]}/>{p.name}</button>)}</Fragment>; })}
      </nav>
    <div className="sidebar-account"><span className="avatar">{me.user.name.slice(0, 1).toUpperCase()}</span><div><strong>{me.user.name}</strong><small>{roles[me.user.role]}</small></div><button className="icon-button" aria-label="Cerrar sesión" title="Cerrar sesión" onClick={async () => { try { await api('/logout', 'POST', {}); signedOut(); } catch (e) { setError((e as Error).message); } }}><Icon name="logout"/></button></div></aside>
    <div className="workspace"><header className="topbar"><span className="page-breadcrumb"><Icon name={pageIcons[page]}/>{pageName}</span><div className="topbar-actions">{branchScoped.has(page) || me.branches.length < 2 ? <label>Sucursal<select aria-label="Sucursal" value={activeBranch} onChange={e => { setOverviewBranch(e.target.value); if (e.target.value !== 'all') setBranchId(e.target.value); }}>{allowAll && <option value="all">Todas las sucursales</option>}{me.branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label> : !ownScope.has(page) && <span className="topbar-scope" title="Esta sección no cambia según la sucursal.">Todas las sucursales</span>}<ThemeToggle /></div></header>
      {pageAllowed(me, 'summary') && <nav className="mobile-consultations" aria-label="Consultas rápidas"><button aria-pressed={page === 'summary'} onClick={() => navigate('summary')}><Icon name="reports"/>Ventas</button><button aria-pressed={page === 'inventory'} onClick={() => navigate('inventory')}><Icon name="boxes"/>Inventario</button></nav>}
      <main id="main" ref={main} tabIndex={-1} className="content">{error && <Notice error>{error}</Notice>}
        <PageErrorBoundary key={page}><Suspense fallback={<Notice>Cargando sección…</Notice>}>
        {page === 'summary' && <Dashboard key={activeBranch} branchId={activeBranch} branches={me.branches} firstName={me.user.name.split(' ')[0]!} inventory={(id, warehouse) => navigate('inventory', id, warehouse)} />}
        {page === 'loyalty' && <Loyalty key={branchId} branchId={branchId} me={me} />}
        {page === 'customers' && <Customers key={branchId} branchId={branchId} />}
        {page === 'products' && <Catalog key={branchId} me={me} branchId={branchId} />}
        {page === 'recipes' && <Recipes key={branchId} me={me} branchId={branchId} />}
        {page === 'inventory' && <Inventory key={`${branchId}:${inventoryWarehouse}`} me={me} branchId={branchId} initialWarehouse={inventoryWarehouse} goCounts={pageAllowed(me, 'counts') ? () => navigate('counts') : undefined} />}
        {page === 'purchases' && <Purchases key={branchId} me={me} branchId={branchId} />}
        {page === 'transfers' && <Transfers key={branchId} me={me} branchId={branchId} />}
        {page === 'counts' && <Counts key={branchId} me={me} branchId={branchId} />}
        {page === 'reports' && <Reports key={activeBranch} branchId={activeBranch} />}
        {page === 'alegra' && branchId && <AlegraHistory key={branchId} branchId={branchId} admin={admin} />}
        {page === 'backups' && admin && <Backups />}
        {page === 'notifications' && admin && <Notifications key={branchId} branchId={branchId} />}
        {page === 'notifications' && !admin && <Notice error>Este reporte requiere acceso del dueño. <button className="secondary" onClick={()=>navigate('summary')}>Ir al resumen</button></Notice>}
        {page === 'agents' && admin && <Agents me={me} />}
        {page === 'projections' && admin && <Projections me={me} goClassification={() => navigate('classification')} goCounts={id => navigate('counts', id)} />}
        {page === 'classification' && admin && <Classification />}
        {page === 'users' && admin && <Users me={me} onSessionRefresh={refresh} />}
        {page === 'sellers' && admin && <Sellers me={me} />}
        {page === 'branches' && branchId && <Branches me={me} branchId={branchId} refresh={refresh} />}
        {page === 'audit' && admin && <Audit me={me} />}
        <PageReady main={main} />
        </Suspense></PageErrorBoundary>
      </main><footer className="workspace-footer">Nativos · Vida y bienestar<span>Administración y Caja · Sitio web</span></footer></div></div>;
}
createRoot(document.getElementById('root')!).render(<App />);
