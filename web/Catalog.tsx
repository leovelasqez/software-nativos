import { CatalogImport } from './CatalogImport.tsx';
import { useEffect, useRef, useState } from 'react';
import { allPages, api, date } from './api.ts';
import { useBranchOperation } from './useBranchOperation.ts';
import { formText, money, unitLabel } from './format.ts';
import type { Me, BranchDetail, Warehouse } from './api.ts';
import type { Item, Product, Recipe, RecipeLine, RecipeOption } from '../src/catalog.ts';
import { DecimalField, Dialog, Heading, Notice, Reason, SaveForm } from './components.tsx';
import { Icon } from './Icon.tsx';
import { ProductForm } from './ProductForm.tsx';
import { matchesSearch } from './pos-ui.ts';
// Un saldo negativo se señala aparte; sin mínimo configurado no hay alerta (igual que el Resumen).
const stockStatus = (s: { quantity: string; minimum: string; low: boolean }) => Number(s.quantity) < 0 ? 'Saldo negativo' : s.low ? 'En mínimo o por debajo' : Number(s.minimum) === 0 ? 'Sin mínimo configurado' : 'Sobre el mínimo';

const quantityText = (n: string) => { const [whole, fraction = ''] = n.split('.'); const trimmed = fraction.replace(/0+$/, ''); return whole!.replace(/\B(?=(\d{3})+(?!\d))/g, '.') + (trimmed ? ',' + trimmed : ''); };
export function Catalog({ me, branchId }: { me: Me; branchId: string }) {
  const [importOpen, setImportOpen] = useState(false);
  const [products, setProducts] = useState<Product[]>([]); const [error, setError] = useState(''); const [loaded, setLoaded] = useState(false);
  const [archived, setArchived] = useState<{ id: string; name: string; reference: string; version: number; archivedAt: string }[]>([]);
  const [edit, setEdit] = useState<Product | 'new' | null>(null); const [search, setSearch] = useState('');
  const send = useBranchOperation(branchId);
  const [onlyBlocked, setOnlyBlocked] = useState(false); const blocked = products.filter(p => !p.sellable).length;
  const shownProducts = products.filter(p => matchesSearch(`${p.name} ${p.reference} ${p.category}`, search) && (!onlyBlocked || !p.sellable));
  async function loadProducts() { const [active, inactive] = await Promise.all([allPages<Product>(`/products?branchId=${branchId}`), allPages<{ id: string; name: string; reference: string; version: number; archivedAt: string }>(`/products/archived?branchId=${branchId}`)]); setProducts(active); setArchived(inactive); setLoaded(true); setError(''); }
  async function refresh() { try { await loadProducts(); } catch (e) { setError((e as Error).message); } }
  useEffect(() => { void refresh(); }, [branchId]);
  return <><Heading eyebrow="CATÁLOGO COMPARTIDO" title="Productos" action={me.user.actions.includes('product.create') && <div className="catalog-actions"><button className="secondary" onClick={() => setImportOpen(true)}>Importar Excel</button><button className="primary" onClick={() => setEdit('new')}>+ Nuevo producto</button></div>}>Productos y presentaciones para Milán y Centro.</Heading>
    {importOpen && <CatalogImport key={branchId} branchId={branchId} close={() => setImportOpen(false)} saved={loadProducts} />}{error && <Notice error>{error}</Notice>}<section className="panel"><div className="panel-toolbar"><label className="search">Buscar producto<input value={search} onChange={e => setSearch(e.target.value)} placeholder="Nombre o referencia" /></label><span className="muted">{search.trim() || onlyBlocked ? `${shownProducts.length} de ${products.length}` : products.length} {products.length === 1 ? 'producto' : 'productos'}</span></div>
      {blocked > 0 && <div className="notice warning-notice" role="status"><Icon name="warning"/> {blocked === 1 ? '1 producto preparado no se puede vender en Caja porque no tiene receta activa.' : `${blocked} productos preparados no se pueden vender en Caja porque no tienen receta activa.`} <button type="button" className="text-button" aria-pressed={onlyBlocked} onClick={() => setOnlyBlocked(!onlyBlocked)}>{onlyBlocked ? 'Ver todos' : 'Ver solo esos'}</button></div>}
      {!loaded && !error && <Notice>Cargando catálogo…</Notice>}{loaded && !products.length && <p className="empty">Crea el primer producto para comenzar.</p>}
      {loaded && products.length > 0 && !shownProducts.length && <p className="empty">Ningún producto coincide con «{search.trim()}». Revisa el nombre o la referencia.</p>}
      {shownProducts.map(p => <article className="catalog-row product-catalog-row" key={p.id}>
        <div className="product-catalog-info"><span className="eyebrow">{p.type === 'finished' ? 'PRODUCTO TERMINADO' : 'PRODUCTO PREPARADO'}</span><h2>{p.name}</h2><p>{p.reference} · {p.presentation} · {p.category}</p><p>{p.tax ? `${p.tax.label} · ${p.tax.exempt ? 'Exento' : p.tax.rate + '%'}` : 'Sin impuesto asignado'}</p></div>
        <div className="product-catalog-price"><strong>{money(p.price, 2)}</strong>{p.sellable ? <p className="status-text">Habilitado · v{p.version}</p> : <p className="status-text"><span className="badge danger" title="La Caja no lo puede vender hasta que tenga una receta activa en Recetas.">No se vende · Requiere receta activa · v{p.version}</span></p>}</div>
        {me.user.actions.includes('product.create') && <div className="product-catalog-actions"><button className="secondary" aria-label={`Editar ${p.name}`} onClick={() => setEdit(p)}>Editar</button><button className="text-button quiet-action" aria-label={`Archivar ${p.name}`} title="Lo quita del catálogo y de la Caja; se puede restaurar" onClick={() => void send(`/products/${p.id}/archive`, { expectedVersion: p.version, reason: 'Archivado desde catálogo' }).then(refresh)}><Icon name="warning"/>Archivar</button></div>}
      </article>)}
    </section>{archived.length > 0 && <section className="panel"><header className="section-heading"><div><span className="eyebrow">HISTORIAL CONSERVADO</span><h2>Productos archivados</h2></div></header>{archived.map(p => <article className="catalog-row operation-action-row" key={p.id}><div><h3>{p.name}</h3><p>{p.reference} · Archivado {date(p.archivedAt)}</p></div>{me.user.actions.includes('product.create') && <button className="secondary" aria-label={`Restaurar ${p.name}`} onClick={() => void send(`/products/${p.id}/restore`, { expectedVersion: p.version, reason: 'Restaurado desde catálogo' }).then(refresh)}>Restaurar</button>}</article>)}</section>}{edit && <ProductForm product={edit === 'new' ? null : edit} branchId={branchId} close={() => setEdit(null)} saved={async () => { setEdit(null); await refresh(); }} />}</>;
}
const blankLine = (): RecipeLine => ({ id: crypto.randomUUID(), itemId: '', quantity: null, unit: 'g', conversion: null, kind: 'ingredient' });
function LineEditor({ line, set, items, prefix }: { line: RecipeLine; set: (v: RecipeLine) => void; items: Item[]; prefix: string }) {
  const item = items.find(i => i.id === line.itemId); const automatic = line.unit === item?.baseUnit || line.unit === 'kg' && item?.baseUnit === 'g' || line.unit === 'l' && item?.baseUnit === 'ml';
  return <div className="fields"><label>{prefix} · Artículo<select aria-label={`${prefix} · Artículo`} value={line.itemId} onChange={e => { const i = items.find(i => i.id === e.target.value); set({ ...line, itemId: e.target.value, unit: i?.baseUnit ?? 'g', conversion: null }); }} required><option value="">Selecciona un artículo</option>{items.map(i => <option key={i.id} value={i.id}>{i.name} ({i.baseUnit})</option>)}</select></label><label>{prefix} · Cantidad<input inputMode="decimal" value={line.quantity ?? ''} onChange={e => set({ ...line, quantity: e.target.value || null })} pattern="(0|[1-9][0-9]{0,8})(\.[0-9]{1,6})?" /></label><label>{prefix} · Unidad<input value={line.unit} maxLength={40} required onChange={e => set({ ...line, unit: e.target.value, conversion: null })} /></label><label>{prefix} · Uso<select aria-label={`${prefix} · Uso`} value={line.kind} onChange={e => set({ ...line, kind: e.target.value as RecipeLine['kind'] })}><option value="ingredient">Ingrediente</option><option value="packaging">Empaque</option></select></label>
    {!automatic && <><label>{prefix} · Factor a unidad base<input inputMode="decimal" value={line.conversion?.factor ?? ''} pattern="(0|[1-9][0-9]{0,8})(\.[0-9]{1,6})?" onChange={e => set({ ...line, conversion: e.target.value ? { factor: e.target.value, source: line.conversion?.source ?? '' } : null })} /></label><label>{prefix} · Fuente de conversión<input value={line.conversion?.source ?? ''} maxLength={100} onChange={e => set({ ...line, conversion: { factor: line.conversion?.factor ?? '', source: e.target.value } })} /></label></>}
  </div>;
}
// Cantidades como en Inventario (miles con punto, decimales con coma) sin depender de sus utilidades.
const recipeQuantity = (n: string) => { const [whole, fraction = ''] = n.split('.'); const trimmed = fraction.replace(/0+$/, ''); return whole!.replace(/\B(?=(\d{3})+(?!\d))/g, '.') + (trimmed ? ',' + trimmed : ''); };
const recipeUnit = (unit: string) => unit === 'unit' ? 'und.' : unit;
const recipeCollator = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });
const percentText = (part: number, whole: number) => (Math.round(part / whole * 1000) / 10).toLocaleString('es-CO') + ' %';
function RecipeVersion({ recipe, label, items, action, children }: { recipe: Recipe; label: string; items: Item[]; action?: React.ReactNode; children?: React.ReactNode }) {
  const itemName = (id: string) => items.find(i => i.id === id)?.name ?? 'Artículo no disponible';
  const lineText = (l: RecipeLine) => l.quantity === null ? 'Cantidad pendiente' : `${recipeQuantity(l.quantity)} ${recipeUnit(l.unit)}`;
  return <article className="recipe-version" aria-label={`Versión ${recipe.version} · ${recipe.name}`}>
    <header className="recipe-version-heading"><div><span className="eyebrow">{label}</span><h3>{recipe.name}</h3></div>{action}</header>
    {recipe.lines.length > 0 ? <table className="recipe-lines" aria-label={`Ingredientes de la versión ${recipe.version}`}><thead><tr><th scope="col">Insumo</th><th scope="col">Cantidad</th></tr></thead>
      <tbody>{recipe.lines.map(l => <tr key={l.id}><th scope="row">{itemName(l.itemId)}{l.kind === 'packaging' && <span className="recipe-kind">Empaque</span>}</th><td className={l.quantity === null ? 'recipe-pending' : ''}>{lineText(l)}</td></tr>)}</tbody></table>
      : <p className="empty">Esta versión no tiene ingredientes.</p>}
    {recipe.options.length > 0 && <div className="recipe-options"><h4>Adicionales y sustituciones</h4><ul>{recipe.options.map(o => <li key={o.id}><strong>{o.name}</strong> · {o.kind === 'addition' ? 'Adicional' : `Sustituye ${itemName(recipe.lines.find(l => l.id === o.replacesLineId)?.itemId ?? '')}`} · {itemName(o.line.itemId)} {lineText(o.line)} · {o.price === null ? 'Precio pendiente' : `+${money(o.price, 2)}`}</li>)}</ul></div>}
    {recipe.instructions.trim() && <div className="recipe-instructions"><h4>Preparación</h4><p>{recipe.instructions}</p></div>}
    {children}
  </article>;
}
export function Recipes({ me, branchId }: { me: Me; branchId: string }) {
  const [products, setProducts] = useState<Product[]>([]); const [items, setItems] = useState<Item[]>([]); const [selected, setSelected] = useState('');
  const [search, setSearch] = useState(''); const [onlyMissing, setOnlyMissing] = useState(false); const [loaded, setLoaded] = useState(false);
  const [recipes, setRecipes] = useState<Recipe[]>([]); const [error, setError] = useState(''); const [editing, setEditing] = useState<Recipe | 'new' | null>(null);
  const [recipesLoaded, setRecipesLoaded] = useState(false);
  const [cost, setCost] = useState<{ cost: string | null; recipeVersion: number; warehouse: string } | null>(null);
  const canCreate = me.user.actions.includes('recipe.create');
  const normalizeSearch = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
  const missing = products.filter(p => !p.activeRecipeVersion).length;
  // Orden alfabético (con números naturales) para que las presentaciones de un producto queden juntas.
  const filteredProducts = products.filter(p => normalizeSearch(`${p.name} ${p.reference} ${p.presentation}`).includes(normalizeSearch(search)) && (!onlyMissing || !p.activeRecipeVersion))
    .sort((a, b) => recipeCollator.compare(a.name, b.name) || recipeCollator.compare(a.presentation, b.presentation));
  async function refresh() { const p = await allPages<Product>(`/products?branchId=${branchId}`); setProducts(p.filter(p => p.type === 'prepared')); setItems((await allPages<Item>(`/items?branchId=${branchId}`)).filter(i => i.kind !== 'finished')); setLoaded(true); }
  useEffect(() => { void refresh().catch(e => setError(e.message)); }, [branchId]);
  useEffect(() => { if (!missing && onlyMissing) setOnlyMissing(false); }, [missing, onlyMissing]);
  useEffect(() => { let cancelled = false; setRecipes([]); setRecipesLoaded(false); if (selected) void allPages<Recipe>(`/products/${selected}/recipes?branchId=${branchId}`).then(r => { if (!cancelled) { setRecipes(r); setRecipesLoaded(true); } }).catch(e => { if (!cancelled) setError(e.message); }); return () => { cancelled = true; }; }, [selected, products, branchId]);
  const product = products.find(p => p.id === selected);
  useEffect(() => {
    let cancelled = false; setCost(null);
    if (product?.activeRecipeVersion && me.user.role === 'owner' && me.user.actions.includes('cost.read')) {
      void (async () => {
        const detail = await api<BranchDetail>(`/branches/${branchId}`); const warehouse = detail.warehouses.find(w => w.isDefault);
        if (!warehouse) return;
        const result = await api<{ cost: string | null; recipeVersion: number }>(`/warehouses/${warehouse.id}/recipe-cost/${product.id}?branchId=${branchId}`);
        if (!cancelled) setCost({ ...result, warehouse: warehouse.name });
      })().catch(e => { if (!cancelled) setError(e.message); });
    }
    return () => { cancelled = true; };
  }, [product, branchId, me]);
  const toggle = (id: string) => { setSelected(selected === id ? '' : id); setRecipes([]); setRecipesLoaded(false); setCost(null); setError(''); };
  const details = (p: Product) => {
    const activeVersion = p.activeRecipeVersion ?? 0; const sorted = [...recipes].sort((a, b) => b.version - a.version);
    const active = sorted.find(r => r.version === activeVersion); const pending = sorted.filter(r => r.version > activeVersion); const older = sorted.filter(r => r.version < activeVersion);
    const label = (r: Recipe) => `VERSIÓN ${r.version} · ${activeVersion === r.version ? 'ACTIVA VIGENTE' : r.state === 'draft' ? 'BORRADOR' : 'HISTÓRICA'}`;
    const copy = (r: Recipe, text: string, primary = false) => canCreate ? <button className={primary ? 'primary' : 'secondary'} onClick={() => setEditing(r)}>{text}</button> : undefined;
    const costShare = cost?.cost != null && Number(p.price) > 0 ? ` · ${percentText(Number(cost.cost), Number(p.price))} del precio de venta (${money(p.price, 2)})` : '';
    return <div className="recipe-product-details">
      {!recipesLoaded && !error && <p className="empty" role="status">Cargando receta…</p>}
      {recipesLoaded && !recipes.length && <p className="empty">Todavía no hay recetas para esta presentación.{canCreate && ' Usa «+ Nueva receta» para crear la primera.'}</p>}
      {pending.map(r => <RecipeVersion key={r.id} recipe={r} label={label(r)} items={items} action={copy(r, `Crear versión desde v${r.version}`, !active)}><p className="muted recipe-note">Borrador sin activar: la Caja {active ? `sigue usando la versión ${activeVersion}` : 'todavía no puede vender este producto'}. Crea una versión desde aquí para completarla y activarla.</p></RecipeVersion>)}
      {active && <RecipeVersion recipe={active} label={label(active)} items={items} action={copy(active, 'Editar receta')}>
        <p className="muted recipe-note">La Caja descuenta estas cantidades de la bodega principal en cada venta. Editar crea la versión {Math.max(activeVersion, sorted[0]?.version ?? 0) + 1}; esta queda en el historial.</p>
        {cost && <Notice>Costo de receta v{cost.recipeVersion} · {cost.warehouse}: {cost.cost === null ? 'Pendiente: faltan costos iniciales fiables.' : money(cost.cost, 2) + costShare}. Corresponde a la receta base, sin opciones.</Notice>}
      </RecipeVersion>}
      {older.length > 0 && <details className="recipe-history"><summary>Versiones anteriores ({older.length})</summary>{older.map(r => <RecipeVersion key={r.id} recipe={r} label={label(r)} items={items} action={copy(r, `Crear versión desde v${r.version}`)} />)}</details>}
      {recipesLoaded && active && canCreate && <button type="button" className="text-button recipe-from-scratch" onClick={() => setEditing('new')}>Empezar una receta nueva desde cero</button>}
    </div>;
  };
  return <><Heading eyebrow="PREPARACIÓN" title="Recetas">Ingredientes que la Caja descuenta de la bodega principal en cada venta de un producto preparado.</Heading>{error && <Notice error>{error}</Notice>}
    <section className="panel operation-panel recipes-panel"><div className="panel-toolbar"><label className="search">Buscar receta<input type="search" value={search} onChange={e => { setSearch(e.target.value); setSelected(''); }} placeholder="Nombre, referencia o presentación" /></label>{loaded && products.length > 0 && <span className="muted">{search.trim() || onlyMissing ? `${filteredProducts.length} de ${products.length}` : products.length} {products.length === 1 ? 'producto preparado' : 'productos preparados'}</span>}</div>
      {missing > 0 && <div className="notice warning-notice" role="status"><Icon name="warning"/> {missing === 1 ? '1 producto preparado no tiene receta activa y la Caja no lo puede vender.' : `${missing} productos preparados no tienen receta activa y la Caja no los puede vender.`} <button type="button" className="text-button" aria-pressed={onlyMissing} onClick={() => { setOnlyMissing(!onlyMissing); setSelected(''); }}>{onlyMissing ? 'Ver todos' : 'Ver solo esos'}</button></div>}
      {!loaded && !error && <p className="empty" role="status">Cargando recetas…</p>}
      {loaded && !products.length && <p className="empty">Crea un Producto Preparado en Productos para agregar su receta.</p>}{products.length > 0 && !filteredProducts.length && <p className="empty" role="status">No se encontraron productos preparados con esa búsqueda.</p>}
      {filteredProducts.map(p => <section key={p.id} className={selected === p.id ? 'recipe-product open' : 'recipe-product'} aria-label={`Recetas de ${p.name} · ${p.presentation}`}>
        <div className="recipe-product-row"><div className="recipe-product-info"><h2>{p.name}</h2><p>{p.reference} · {p.presentation} · {money(p.price, 2)}</p></div>
          <div className="recipe-product-status">{p.activeRecipeVersion ? <span className="recipe-state">Receta activa v{p.activeRecipeVersion}</span> : <span className="badge danger">Sin receta activa · no se vende</span>}</div>
          <div className="recipe-product-actions">{!p.activeRecipeVersion && canCreate && <button className="primary" aria-label={`Nueva receta de ${p.name} · ${p.presentation}`} onClick={() => { if (selected !== p.id) toggle(p.id); setEditing('new'); }}>+ Nueva receta</button>}<button className="secondary" aria-label={`Ver receta de ${p.name} · ${p.presentation}`} aria-expanded={selected === p.id} onClick={() => toggle(p.id)}>{selected === p.id ? 'Ocultar' : 'Ver receta'}</button></div></div>
        {selected === p.id && details(p)}
      </section>)}
    </section>
    {editing && product && <RecipeForm product={product} original={editing === 'new' ? null : editing} items={items} branchId={branchId} close={() => setEditing(null)} saved={async () => { setEditing(null); await refresh(); }} />}</>;
}
function RecipeForm({ product, original, items, branchId, close, saved }: { product: Product; original: Recipe | null; items: Item[]; branchId: string; close: () => void; saved: () => Promise<void> }) {
  const [lines, setLines] = useState<RecipeLine[]>(original?.lines ?? [blankLine()]); const [options, setOptions] = useState<RecipeOption[]>(original?.options ?? []); const send = useBranchOperation(branchId);
  const cleanLine = ({ baseQuantity: _, ...line }: RecipeLine) => line;
  const fromActive = original !== null && original.version === product.activeRecipeVersion;
  return <Dialog className="operation-dialog" title={fromActive ? 'Editar receta' : original ? `Nueva versión desde v${original.version}` : 'Nueva receta'} onClose={close}><SaveForm label="Guardar receta" onSave={async d => {
    await send(`/products/${product.id}/recipes`, { name: formText(d, 'name'), instructions: formText(d, 'instructions'), state: formText(d, 'state'), expectedActiveVersion: product.activeRecipeVersion ?? 0, lines: lines.map(cleanLine), options: options.map(o => ({ ...o, line: cleanLine(o.line) })), reason: formText(d, 'reason') }); await saved();
  }}><label>Nombre de receta<input name="name" defaultValue={original?.name ?? product.name} minLength={2} maxLength={100} required /></label><p className="muted">{product.name} · {product.presentation}. Se guarda como una versión nueva; la anterior queda en el historial. Guarda borrador si faltan cantidades o conversiones.</p>
    {lines.map((l, i) => <section className="recipe-line" key={l.id}><LineEditor line={l} items={items} prefix={`Línea ${i + 1}`} set={v => setLines(lines.map(x => x.id === l.id ? v : x))} /><button type="button" className="secondary" onClick={() => { setLines(lines.filter(x => x.id !== l.id)); setOptions(options.filter(o => o.replacesLineId !== l.id)); }}>Eliminar línea {i + 1}</button></section>)}
    <button type="button" className="secondary" onClick={() => setLines([...lines, blankLine()])}>+ Agregar ingrediente o empaque</button><h3>Adicionales y sustituciones</h3>
    {options.map((o, i) => { const set = (v: RecipeOption) => setOptions(options.map(x => x.id === o.id ? v : x)); return <section className="recipe-line" key={o.id}><label>Opción {i + 1} · Nombre<input value={o.name} minLength={2} maxLength={100} required onChange={e => set({ ...o, name: e.target.value })} /></label><div className="fields"><label>Opción {i + 1} · Tipo<select aria-label={`Opción ${i + 1} · Tipo`} value={o.kind} onChange={e => set({ ...o, kind: e.target.value as RecipeOption['kind'], replacesLineId: e.target.value === 'addition' ? null : lines[0]?.id ?? null })}><option value="addition">Adicional</option><option value="substitution">Sustitución</option></select></label><label>Opción {i + 1} · Precio adicional (COP)<input value={o.price ?? ''} inputMode="decimal" pattern="(0|[1-9][0-9]{0,8})(\.[0-9]{1,6})?" onChange={e => set({ ...o, price: e.target.value || null })} /></label>{o.kind === 'substitution' && <label>Opción {i + 1} · Reemplaza<select aria-label={`Opción ${i + 1} · Reemplaza`} value={o.replacesLineId ?? ''} onChange={e => set({ ...o, replacesLineId: e.target.value })} required>{lines.map((l, j) => <option key={l.id} value={l.id}>Línea {j + 1} · {items.find(i => i.id === l.itemId)?.name}</option>)}</select></label>}</div><LineEditor line={o.line} items={items} prefix={`Opción ${i + 1}`} set={line => set({ ...o, line })} /><button type="button" className="secondary" onClick={() => setOptions(options.filter(x => x.id !== o.id))}>Eliminar opción {i + 1}</button></section>; })}
    <button type="button" className="secondary" onClick={() => setOptions([...options, { id: crypto.randomUUID(), name: '', kind: 'addition', replacesLineId: null, price: null, line: blankLine() }])}>+ Agregar opción</button><label>Instrucciones<textarea name="instructions" defaultValue={original?.instructions} maxLength={4000} /></label><label>Estado<select aria-label="Estado" name="state" defaultValue={fromActive ? 'active' : 'draft'}><option value="draft">Guardar borrador</option><option value="active">Activar receta</option></select></label><Reason /></SaveForm></Dialog>;
}
interface Stock { itemId: string; name: string; reference: string; baseUnit: string; quantity: string; minimum: string; low: boolean; initialActive?: boolean }
const movementLabels: Record<string, string> = { initial: 'Inventario inicial', reversal: 'Reversión', sale: 'Consumo por venta', waste: 'Desperdicio', refund: 'Devolución',
  purchase: 'Entrada por compra', purchase_void: 'Compra anulada', transfer_dispatch: 'Traslado enviado', transfer_receipt: 'Traslado recibido',
  adjustment_in: 'Ajuste por conteo (+)', adjustment_out: 'Ajuste por conteo (−)', internal_consumption: 'Consumo interno',
  import_initial: 'Inicial importado', import_entry: 'Entrada importada', import_adjustment_in: 'Ajuste importado (+)', import_adjustment_out: 'Ajuste importado (−)' };
interface Movement { id: string; itemId: string; warehouseId: string; kind: string; quantity: string; reversesId: string | null; reversed?: boolean; reason: string; createdAt: string; entry: { quantity: string; unit: string; conversion: { factor: string; source: string } | null } | null }
interface CostReconciliation { id: string; itemId: string; warehouseId: string; unitCost: string; effectiveFrom: string; reason: string; createdAt: string }
export function Inventory({ me, branchId, initialWarehouse = '' }: { me: Me; branchId: string; initialWarehouse?: string }) {
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]); const [selected, setSelected] = useState(''); const [stock, setStock] = useState<Stock[]>([]); const [stockSearch, setStockSearch] = useState(''); const [moves, setMoves] = useState<Movement[]>([]); const [movesCursor, setMovesCursor] = useState<string | null>(null); const [loadingMoves, setLoadingMoves] = useState(false); const [costs, setCosts] = useState<Record<string, string | null>>({}); const [reconciliations, setReconciliations] = useState<CostReconciliation[]>([]); const [error, setError] = useState('');
  const [form, setForm] = useState<{ kind: 'item' | 'initial' | 'minimum' | 'reverse' | 'reconcile'; stock?: Stock; move?: Movement } | null>(null);
  const manage = me.user.actions.includes('inventory.manage'); const owner = me.user.role === 'owner' && me.user.actions.includes('cost.read'); const canWriteCost = me.user.role === 'owner' && me.user.actions.includes('cost.write');
  useEffect(() => { void api<BranchDetail>(`/branches/${branchId}`).then(d => { setWarehouses(d.warehouses); setSelected(d.warehouses.find(w => w.id === initialWarehouse)?.id ?? d.warehouses.find(w => w.isDefault)?.id ?? d.warehouses[0]?.id ?? ''); }).catch(e => setError(e.message)); }, [branchId, initialWarehouse]);
  const refreshId = useRef(0); const [stockLoaded, setStockLoaded] = useState(false);
  async function refresh() {
    if (!selected) return; const generation = ++refreshId.current;
    try {
      // Existencias e historial se cargan por separado: si uno falla, el otro se sigue mostrando
      // y el aviso dice cuál faltó (UX-1312-01: antes la pantalla quedaba en "0 artículos").
      const [s, m] = await Promise.allSettled([allPages<Stock>(`/warehouses/${selected}/stock?branchId=${branchId}`), api<{ items: Movement[]; nextCursor: string | null }>(`/warehouses/${selected}/movements?branchId=${branchId}&order=recent&limit=100`)]);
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
  const shownStock = stock.filter(item => matchesSearch(`${item.name} ${item.reference}`, stockSearch));
  async function moreMoves() {
    if (!movesCursor || loadingMoves) return; const generation = refreshId.current; setLoadingMoves(true);
    try {
      const m = await api<{ items: Movement[]; nextCursor: string | null }>(`/warehouses/${selected}/movements?branchId=${branchId}&order=recent&limit=100&before=${encodeURIComponent(movesCursor)}`);
      if (generation === refreshId.current) { setMoves(current => [...current, ...m.items]); setMovesCursor(m.nextCursor); }
    } catch (e) { if (generation === refreshId.current) setError((e as Error).message); } finally { setLoadingMoves(false); }
  }
  useEffect(() => { setStock([]); setStockLoaded(false); setMoves([]); setMovesCursor(null); setCosts({}); setReconciliations([]); void refresh(); return () => { refreshId.current++; }; }, [selected]);
  return <><Heading eyebrow="EXISTENCIAS POR BODEGA" title="Inventario" action={manage && <button className="primary" onClick={() => setForm({ kind: 'item' })}>+ Nuevo artículo</button>}>Materias primas, consumibles y productos terminados.</Heading>{error && <Notice error>{error}</Notice>}
    <section className="panel operation-panel"><div className="panel-toolbar"><label>Bodega<select aria-label="Bodega" value={selected} onChange={e => setSelected(e.target.value)}>{warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</select></label><label className="search">Buscar artículo<input value={stockSearch} onChange={e => setStockSearch(e.target.value)} placeholder="Nombre o referencia" /></label><span className="muted">{stockSearch.trim() ? `${shownStock.length} de ${stock.length}` : stock.length} artículos · {stock.filter(item => Number(item.quantity) < 0).length} con saldo negativo</span></div>{!stockLoaded && !error && <p className="empty">Cargando existencias…</p>}{stockLoaded && !stock.length && <p className="empty">Aún no hay artículos de inventario.</p>}{stock.length > 0 && !shownStock.length && <p className="empty">Ningún artículo coincide con «{stockSearch.trim()}».</p>}
      {shownStock.map(s => <article className="catalog-row inventory-stock-row" key={s.itemId}><div><h2>{s.name}</h2><p>{s.reference} · Mínimo: {quantityText(s.minimum)} {unitLabel(s.baseUnit)}</p>{owner && <p>Costo por {unitLabel(s.baseUnit)}: {costs[s.itemId] == null ? 'Pendiente' : money(costs[s.itemId]!, 2)}</p>}</div><div className="operation-value"><strong>{quantityText(s.quantity)} {unitLabel(s.baseUnit)}</strong><p className="status-text">{stockStatus(s)}</p></div>{manage && <div className="row-actions inventory-stock-actions"><button className="secondary" aria-label={`Registrar inicial · ${s.name}`} disabled={s.initialActive ?? moves.some(m => m.itemId === s.itemId && m.kind === 'initial' && !moves.some(r => r.reversesId === m.id))} onClick={() => setForm({ kind: 'initial', stock: s })}>Registrar inicial</button><button className="secondary" aria-label={`Mínimo · ${s.name}`} onClick={() => setForm({ kind: 'minimum', stock: s })}>Mínimo</button>{canWriteCost && <button className="secondary" aria-label={`Conciliar costo · ${s.name}`} onClick={() => setForm({ kind: 'reconcile', stock: s })}>Conciliar costo</button>}</div>}</article>)}</section>
    {owner && <section className="panel"><header className="section-heading"><div><span className="eyebrow">HISTORIAL DE COSTOS</span><h2>Conciliaciones de costo</h2></div></header>{!reconciliations.length && <p className="empty">Todavía no hay costos conciliados manualmente.</p>}{[...reconciliations].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(r => <article className="catalog-row operation-value-row" key={r.id}><div><h3>{stock.find(s => s.itemId === r.itemId)?.name ?? r.itemId}</h3><p>Vigente desde {r.effectiveFrom} · registrado {date(r.createdAt)}</p><p>{r.reason}</p></div><strong className="operation-value">{money(r.unitCost, 2)}</strong></article>)}</section>}
    <section className="panel movement-panel"><header className="section-heading"><h2>Historial de movimientos</h2></header>{!moves.length && <p className="empty">Sin movimientos registrados.</p>}{[...moves].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(m => <article className="catalog-row operation-action-row" key={m.id}><div><h3>{movementLabels[m.kind] ?? 'Movimiento'} · {stock.find(s => s.itemId === m.itemId)?.name}</h3><p>{quantityText(m.quantity)} {unitLabel(stock.find(s => s.itemId === m.itemId)?.baseUnit)} · {date(m.createdAt)}</p><p>{m.reason}</p>{m.entry && <p>Entrada: {quantityText(m.entry.quantity)} {m.entry.unit}{m.entry.conversion && <> · Factor: {m.entry.conversion.factor} · Fuente: {m.entry.conversion.source}</>}</p>}{m.reversesId && <small>Relacionado con {m.reversesId}</small>}</div>{manage && me.user.role !== 'cashier' && m.kind === 'initial' && !(m.reversed ?? moves.some(r => r.reversesId === m.id)) && <button className="secondary" onClick={() => setForm({ kind: 'reverse', move: m })}>Revertir inicial</button>}</article>)}{movesCursor && <div className="row-actions"><button className="secondary" disabled={loadingMoves} onClick={() => void moreMoves()}>{loadingMoves ? 'Cargando…' : 'Ver movimientos anteriores'}</button></div>}</section>
    {form && <InventoryForm key={`${selected}-${form.kind}-${form.stock?.itemId ?? form.move?.id}`} form={form} branchId={branchId} warehouseId={selected} canCost={canWriteCost} close={() => setForm(null)} saved={async () => { setForm(null); await refresh(); }} />}</>;
}
function InventoryForm({ form, branchId, warehouseId, canCost, close, saved }: { form: { kind: string; stock?: Stock; move?: Movement }; branchId: string; warehouseId: string; canCost: boolean; close: () => void; saved: () => Promise<void> }) {
  const send = useBranchOperation(branchId); const title = { item: 'Nuevo artículo', initial: 'Registrar inventario inicial', minimum: 'Configurar mínimo', reverse: 'Revertir inventario inicial', reconcile: 'Conciliar costo' }[form.kind]!;
  return <Dialog className="operation-dialog" title={title} onClose={close}><SaveForm label="Guardar registro" onSave={async d => {
    const reason = formText(d, 'reason'); const root = `/warehouses/${warehouseId}`;
    if (form.kind === 'item') await send('/items', { name: formText(d, 'name'), reference: formText(d, 'reference'), kind: formText(d, 'kind'), baseUnit: formText(d, 'unit'), reason });
    if (form.kind === 'initial') await send(root + '/initial', { itemId: form.stock!.itemId, quantity: formText(d, 'quantity'), unit: formText(d, 'unit'), conversion: formText(d, 'factor') ? { factor: formText(d, 'factor'), source: formText(d, 'source') } : null, unitCost: canCost && formText(d, 'cost') ? formText(d, 'cost') : null, reason });
    if (form.kind === 'minimum') await send(root + '/minimum', { itemId: form.stock!.itemId, minimum: formText(d, 'minimum'), reason }, 'PUT');
    if (form.kind === 'reverse') await send(root + '/reversals', { movementId: form.move!.id, reason });
    if (form.kind === 'reconcile') await send(root + '/cost-reconciliations', { itemId: form.stock!.itemId, unitCost: formText(d, 'cost'), effectiveFrom: formText(d, 'effectiveFrom'), reason });
    await saved();
  }}>{form.stock && <p>{form.stock.name} · Unidad base: {unitLabel(form.stock.baseUnit)}</p>}{form.kind === 'item' && <><label>Nombre del artículo<input name="name" minLength={2} maxLength={100} required /></label><label>Referencia<input name="reference" minLength={2} maxLength={100} required /></label><label>Tipo de artículo<select aria-label="Tipo de artículo" name="kind"><option value="raw">Materia prima</option><option value="consumable">Consumible / empaque</option></select></label><label>Unidad base<select aria-label="Unidad base" name="unit"><option value="g">Gramos (g)</option><option value="ml">Mililitros (ml)</option><option value="unit">Unidades</option></select></label></>}
    {form.kind === 'initial' && <><DecimalField label="Cantidad inicial" name="quantity" /><label>Unidad de entrada<input name="unit" defaultValue={form.stock?.baseUnit} maxLength={40} required /></label><p className="muted">g/kg y ml/l se convierten automáticamente. Para otra unidad, completa el factor y su fuente.</p><DecimalField label="Factor a unidad base (opcional)" name="factor" required={false} /><label>Fuente de conversión<input name="source" minLength={2} maxLength={100} /></label>{canCost && <DecimalField label={`Costo por ${form.stock?.baseUnit} (COP, opcional)`} name="cost" required={false} />}<p className="muted">Solo se admite un inicial vigente por artículo y bodega. Usa una reversión para corregirlo.</p></>}
    {form.kind === 'minimum' && <DecimalField label="Mínimo en unidad base" name="minimum" initial={form.stock?.minimum.replace(/\.0+$/, '')} />}{form.kind === 'reverse' && <Notice>Se registrará un movimiento inverso de {form.move?.quantity}. El original permanecerá en el historial.</Notice>}{form.kind === 'reconcile' && <><DecimalField label={`Costo por ${form.stock?.baseUnit} (COP)`} name="cost" /><label>Vigente desde<input name="effectiveFrom" type="date" defaultValue={new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date())} required /></label><Notice>Este registro no modifica existencias ni borra costos anteriores. Rige hasta la siguiente compra o conciliación con fecha igual o posterior. El motivo deja trazabilidad de la conciliación.</Notice></>}<Reason /></SaveForm></Dialog>;
}
