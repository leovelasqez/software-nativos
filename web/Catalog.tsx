import { CatalogImport } from './CatalogImport.tsx';
import { useEffect, useState } from 'react';
import { allPages, api, date } from './api.ts';
import { useBranchOperation } from './useBranchOperation.ts';
import { formText, money } from './format.ts';
import type { Me, BranchDetail } from './api.ts';
import type { Item, Product, Recipe, RecipeLine, RecipeOption } from '../src/catalog.ts';
import { Dialog, Heading, Notice, Reason, SaveForm } from './components.tsx';
import { Icon } from './Icon.tsx';
import { ProductForm } from './ProductForm.tsx';
import { NewItemDialog } from './NewItemDialog.tsx';
import { matchesSearch } from './pos-ui.ts';
import { ItemPicker } from './ItemPicker.tsx';
type ArchivedProduct = { id: string; name: string; reference: string; version: number; archivedAt: string };
type TypeFilter = 'all' | 'prepared' | 'finished';
const typeNames = { prepared: 'Preparado', finished: 'Terminado' } as const;
const typeHelp = { prepared: 'Se prepara al vender: descuenta los insumos de su receta.', finished: 'Se vende tal cual: tiene existencias propias en Inventario.' } as const;
const byName = (a: string, b: string) => a.localeCompare(b, 'es', { sensitivity: 'base', numeric: true });
// Agrupa por categoría (orden alfabético) para que 300+ productos se recorran como un menú y no como una sola lista.
export function groupByCategory(products: Product[]) {
  const groups = new Map<string, Product[]>();
  for (const p of [...products].sort((a, b) => byName(a.category, b.category) || byName(a.name, b.name) || byName(a.presentation, b.presentation))) {
    const list = groups.get(p.category); if (list) list.push(p); else groups.set(p.category, [p]);
  }
  return [...groups];
}
export function Catalog({ me, branchId }: { me: Me; branchId: string }) {
  const [importOpen, setImportOpen] = useState(false);
  const [products, setProducts] = useState<Product[]>([]); const [error, setError] = useState(''); const [loaded, setLoaded] = useState(false);
  const [archived, setArchived] = useState<ArchivedProduct[]>([]);
  const [edit, setEdit] = useState<Product | 'new' | null>(null); const [archiving, setArchiving] = useState<Product | null>(null);
  const [search, setSearch] = useState(''); const [category, setCategory] = useState(''); const [type, setType] = useState<TypeFilter>('all');
  const send = useBranchOperation(branchId); const canEdit = me.user.actions.includes('product.create');
  const [onlyBlocked, setOnlyBlocked] = useState(false); const blocked = products.filter(p => !p.sellable).length;
  const categories = groupByCategory(products).map(([name, list]) => ({ name, count: list.length }));
  const shownProducts = products.filter(p => matchesSearch(`${p.name} ${p.reference} ${p.category} ${p.presentation}`, search) && (!category || p.category === category) && (type === 'all' || p.type === type) && (!onlyBlocked || !p.sellable));
  const filtered = Boolean(search.trim() || category || type !== 'all' || onlyBlocked);
  const clearFilters = () => { setSearch(''); setCategory(''); setType('all'); setOnlyBlocked(false); };
  async function loadProducts() { const [active, inactive] = await Promise.all([allPages<Product>(`/products?branchId=${branchId}`), allPages<ArchivedProduct>(`/products/archived?branchId=${branchId}`)]); setProducts(active); setArchived(inactive); setLoaded(true); setError(''); }
  async function refresh() { try { await loadProducts(); } catch (e) { setError((e as Error).message); } }
  async function restore(p: ArchivedProduct) { try { await send(`/products/${p.id}/restore`, { expectedVersion: p.version, reason: 'Restaurado desde catálogo' }); await refresh(); } catch (e) { setError((e as Error).message); } }
  useEffect(() => { void refresh(); }, [branchId]);
  useEffect(() => { if (category && loaded && !products.some(p => p.category === category)) setCategory(''); }, [products, category, loaded]);
  return <><Heading eyebrow="CATÁLOGO COMPARTIDO" title="Productos" action={canEdit && <div className="catalog-actions"><button className="secondary" onClick={() => setImportOpen(true)}>Importar Excel</button><button className="primary" onClick={() => setEdit('new')}>+ Nuevo producto</button></div>}>Lo que se vende en Caja en Milán y Centro, con su precio final.</Heading>
    {importOpen && <CatalogImport key={branchId} branchId={branchId} close={() => setImportOpen(false)} saved={loadProducts} />}{error && <Notice error>{error}</Notice>}
    <section className="panel product-catalog"><div className="panel-toolbar product-catalog-toolbar">
      <label className="search">Buscar producto<input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Nombre, referencia o presentación" /></label>
      <label>Categoría<select aria-label="Categoría" value={category} onChange={e => setCategory(e.target.value)}><option value="">Todas ({products.length})</option>{categories.map(c => <option key={c.name} value={c.name}>{c.name} ({c.count})</option>)}</select></label>
      <label>Tipo<select aria-label="Tipo" value={type} onChange={e => setType(e.target.value as TypeFilter)}><option value="all">Todos</option><option value="prepared">Preparados (con receta)</option><option value="finished">Terminados (con existencias)</option></select></label>
      <p className="muted product-catalog-count" role="status">{filtered ? `${shownProducts.length} de ${products.length}` : products.length} {products.length === 1 ? 'producto' : 'productos'}{!filtered && categories.length > 1 && ` · ${categories.length} categorías`}{filtered && <> · <button type="button" className="text-button" onClick={clearFilters}>Quitar filtros</button></>}</p></div>
      {blocked > 0 && <div className="notice warning-notice" role="status"><Icon name="warning"/> {blocked === 1 ? '1 producto preparado no se puede vender en Caja porque no tiene receta activa.' : `${blocked} productos preparados no se pueden vender en Caja porque no tienen receta activa.`} Créala en Recetas. <button type="button" className="text-button" aria-pressed={onlyBlocked} onClick={() => setOnlyBlocked(!onlyBlocked)}>{onlyBlocked ? 'Ver todos' : 'Ver solo esos'}</button></div>}
      {!loaded && !error && <Notice>Cargando catálogo…</Notice>}{loaded && !products.length && <p className="empty">Crea el primer producto para comenzar.</p>}
      {loaded && products.length > 0 && !shownProducts.length && <p className="empty">Ningún producto coincide con los filtros. <button type="button" className="text-button" onClick={clearFilters}>Quitar filtros</button></p>}
      {groupByCategory(shownProducts).map(([name, list]) => <section className="product-group" key={name} aria-label={`Categoría ${name}`}>
        <h2 className="product-group-title">{name} <span>{list.length}</span></h2>
        {list.map(p => <article className="product-catalog-row" key={p.id}>
          <div className="product-catalog-info"><h3>{p.name}</h3><p>{p.reference} · {p.presentation}{p.tax && ` · ${p.tax.label} ${p.tax.exempt ? 'exento' : p.tax.rate + '%'}`}</p></div>
          <div className="product-catalog-state"><span className={`product-type ${p.type}`} title={typeHelp[p.type]}>{typeNames[p.type]}</span>{!p.sellable && <span className="badge danger" title="La Caja no lo puede vender hasta que tenga una receta activa en Recetas.">No se vende · Requiere receta activa</span>}</div>
          <strong className="product-catalog-price">{money(p.price, 2)}</strong>
          {canEdit && <div className="product-catalog-actions"><button className="secondary" aria-label={`Editar ${p.name}`} onClick={() => setEdit(p)}><Icon name="edit"/>Editar</button><button className="text-button quiet-action" aria-label={`Archivar ${p.name}`} title="Lo quita del catálogo y de la Caja; se puede restaurar" onClick={() => setArchiving(p)}><Icon name="archive"/>Archivar</button></div>}
        </article>)}
      </section>)}
    </section>
    {archived.length > 0 && <details className="panel archived-products"><summary><span className="eyebrow">HISTORIAL CONSERVADO</span><span className="archived-title">Productos archivados ({archived.length})</span></summary>{[...archived].sort((a, b) => b.archivedAt.localeCompare(a.archivedAt)).map(p => <article className="catalog-row operation-action-row" key={p.id}><div><h3>{p.name}</h3><p>{p.reference} · Archivado {date(p.archivedAt)}</p></div>{canEdit && <button className="secondary" aria-label={`Restaurar ${p.name}`} onClick={() => void restore(p)}>Restaurar</button>}</article>)}</details>}
    {archiving && <Dialog title={`Archivar ${archiving.name}`} onClose={() => setArchiving(null)}><SaveForm label="Archivar producto" onSave={async d => { await send(`/products/${archiving.id}/archive`, { expectedVersion: archiving.version, reason: formText(d, 'reason') }); setArchiving(null); await refresh(); }}><p className="muted">{archiving.reference} · {archiving.presentation}. Deja de aparecer en Caja y en este catálogo. Las ventas anteriores no cambian y puedes restaurarlo desde «Productos archivados».</p><Reason /></SaveForm></Dialog>}
    {edit && <ProductForm categories={categories.map(c => c.name)} product={edit === 'new' ? null : edit} branchId={branchId} close={() => setEdit(null)} saved={async () => { setEdit(null); await refresh(); }} />}</>;
}
const blankLine = (): RecipeLine => ({ id: crypto.randomUUID(), itemId: '', quantity: null, unit: 'g', conversion: null, kind: 'ingredient' });
function LineEditor({ line, set, items, prefix }: { line: RecipeLine; set: (v: RecipeLine) => void; items: Item[]; prefix: string }) {
  const item = items.find(i => i.id === line.itemId); const automatic = line.unit === item?.baseUnit || line.unit === 'kg' && item?.baseUnit === 'g' || line.unit === 'l' && item?.baseUnit === 'ml';
  return <div className="fields"><ItemPicker label={`${prefix} · Artículo`} items={items} value={line.itemId} onChange={itemId => set({ ...line, itemId, unit: items.find(i => i.id === itemId)?.baseUnit ?? 'g', conversion: null })} /><label>{prefix} · Cantidad<input inputMode="decimal" value={line.quantity ?? ''} onChange={e => set({ ...line, quantity: e.target.value.replace(',', '.') || null })} pattern="(0|[1-9][0-9]{0,8})(\.[0-9]{1,6})?" /></label><label>{prefix} · Unidad<input value={line.unit} maxLength={40} required onChange={e => set({ ...line, unit: e.target.value, conversion: null })} /></label><label>{prefix} · Uso<select aria-label={`${prefix} · Uso`} value={line.kind} onChange={e => set({ ...line, kind: e.target.value as RecipeLine['kind'] })}><option value="ingredient">Ingrediente</option><option value="packaging">Empaque</option></select></label>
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
  const canCreate = me.user.actions.includes('recipe.create'); const canCreateItem = me.user.actions.includes('inventory.manage'); const canCost = me.user.role === 'owner' && me.user.actions.includes('cost.write');
  const [newItem, setNewItem] = useState(false); const [createdItem, setCreatedItem] = useState('');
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
        {cost && (cost.cost === null ? <div className="notice warning-notice" role="status"><Icon name="warning"/><span>Costo de receta v{cost.recipeVersion} · {cost.warehouse}: pendiente, falta el costo de uno o más ingredientes. Registra una compra o concilia el costo en Inventario.</span></div>
          : <Notice>Costo de receta v{cost.recipeVersion} · {cost.warehouse}: {money(cost.cost, 2) + costShare}. Corresponde a la receta base, sin opciones.</Notice>)}
      </RecipeVersion>}
      {older.length > 0 && <details className="recipe-history"><summary>Versiones anteriores ({older.length})</summary>{older.map(r => <RecipeVersion key={r.id} recipe={r} label={label(r)} items={items} action={copy(r, `Crear versión desde v${r.version}`)} />)}</details>}
      {recipesLoaded && active && canCreate && <button type="button" className="text-button recipe-from-scratch" onClick={() => setEditing('new')}>Empezar una receta nueva desde cero</button>}
    </div>;
  };
  return <><Heading eyebrow="PREPARACIÓN" title="Recetas" action={canCreateItem && <button className="secondary" onClick={() => { setCreatedItem(''); setNewItem(true); }}>+ Crear ingrediente</button>}>Ingredientes que la Caja descuenta de la bodega principal en cada venta de un producto preparado.</Heading>{error && <Notice error>{error}</Notice>}{createdItem && <Notice>Ingrediente «{createdItem}» creado. Ya puedes elegirlo al crear o editar una receta.</Notice>}
    <section className="panel operation-panel recipes-panel"><div className="panel-toolbar"><label className="search">Buscar receta<input type="search" value={search} onChange={e => { setSearch(e.target.value); setSelected(''); }} placeholder="Nombre, referencia o presentación" /></label>{loaded && products.length > 0 && <span className="muted">{search.trim() || onlyMissing ? `${filteredProducts.length} de ${products.length}` : products.length} {products.length === 1 ? 'producto preparado' : 'productos preparados'}</span>}</div>
      {missing > 0 && <div className="notice warning-notice" role="status"><Icon name="warning"/> {missing === 1 ? '1 producto preparado no tiene receta activa y la Caja no lo puede vender.' : `${missing} productos preparados no tienen receta activa y la Caja no los puede vender.`} <button type="button" className="text-button" aria-pressed={onlyMissing} onClick={() => { setOnlyMissing(!onlyMissing); setSelected(''); }}>{onlyMissing ? 'Ver todos' : 'Ver solo esos'}</button></div>}
      {!loaded && !error && <p className="empty" role="status">Cargando recetas…</p>}
      {loaded && !products.length && <p className="empty">Crea un producto preparado en Productos para agregar su receta.</p>}{products.length > 0 && !filteredProducts.length && <p className="empty" role="status">No se encontraron productos preparados con esa búsqueda.</p>}
      {filteredProducts.map(p => <section key={p.id} className={selected === p.id ? 'recipe-product open' : 'recipe-product'} aria-label={`Recetas de ${p.name} · ${p.presentation}`}>
        <div className="recipe-product-row"><div className="recipe-product-info"><h2>{p.name}</h2><p>{p.reference} · {p.presentation} · {money(p.price, 2)}</p></div>
          <div className="recipe-product-status">{p.activeRecipeVersion ? <span className="recipe-state">Receta activa v{p.activeRecipeVersion}</span> : <span className="badge danger">Sin receta activa · no se vende</span>}</div>
          <div className="recipe-product-actions">{!p.activeRecipeVersion && canCreate && <button className="primary" aria-label={`Nueva receta de ${p.name} · ${p.presentation}`} onClick={() => { if (selected !== p.id) toggle(p.id); setEditing('new'); }}>+ Nueva receta</button>}<button className="secondary" aria-label={`Ver receta de ${p.name} · ${p.presentation}`} aria-expanded={selected === p.id} onClick={() => toggle(p.id)}>{selected === p.id ? 'Ocultar' : 'Ver receta'}</button></div></div>
        {selected === p.id && details(p)}
      </section>)}
    </section>
    {editing && product && <RecipeForm product={product} original={editing === 'new' ? null : editing} items={items} branchId={branchId} canCreateItem={canCreateItem} canCost={canCost} itemCreated={item => setItems(list => [...list, item])} close={() => setEditing(null)} saved={async () => { setEditing(null); await refresh(); }} />}
    {newItem && <NewItemDialog branchId={branchId} items={items} canCost={canCost} close={() => setNewItem(false)} created={item => { setItems(list => [...list, item]); setCreatedItem(item.name); setNewItem(false); }} />}</>;
}
function RecipeForm({ product, original, items, branchId, canCreateItem, canCost = false, itemCreated, close, saved }: { product: Product; original: Recipe | null; items: Item[]; branchId: string; canCreateItem: boolean; canCost?: boolean; itemCreated: (item: Item) => void; close: () => void; saved: () => Promise<void> }) {
  const [newItem, setNewItem] = useState(false);
  const [lines, setLines] = useState<RecipeLine[]>(original?.lines ?? [blankLine()]); const [options, setOptions] = useState<RecipeOption[]>(original?.options ?? []); const send = useBranchOperation(branchId);
  const cleanLine = ({ baseQuantity: _, ...line }: RecipeLine) => line;
  const fromActive = original !== null && original.version === product.activeRecipeVersion;
  return <Dialog className="operation-dialog" title={fromActive ? 'Editar receta' : original ? `Nueva versión desde v${original.version}` : 'Nueva receta'} onClose={close}><SaveForm label="Guardar receta" onSave={async d => {
    await send(`/products/${product.id}/recipes`, { name: formText(d, 'name'), instructions: formText(d, 'instructions'), state: formText(d, 'state'), expectedActiveVersion: product.activeRecipeVersion ?? 0, lines: lines.map(cleanLine), options: options.map(o => ({ ...o, line: cleanLine(o.line) })), reason: formText(d, 'reason') }); await saved();
  }}><label>Nombre de receta<input name="name" defaultValue={original?.name ?? product.name} minLength={2} maxLength={100} required /></label><p className="muted">{product.name} · {product.presentation}. Se guarda como una versión nueva; la anterior queda en el historial. Guarda borrador si faltan cantidades o conversiones.</p>
    {lines.map((l, i) => <section className="recipe-line" key={l.id}><LineEditor line={l} items={items} prefix={`Línea ${i + 1}`} set={v => setLines(lines.map(x => x.id === l.id ? v : x))} /><button type="button" className="secondary" onClick={() => { setLines(lines.filter(x => x.id !== l.id)); setOptions(options.filter(o => o.replacesLineId !== l.id)); }}>Eliminar línea {i + 1}</button></section>)}
    <div className="row-actions"><button type="button" className="secondary" onClick={() => setLines([...lines, blankLine()])}>+ Agregar ingrediente o empaque</button>{canCreateItem && <button type="button" className="secondary" onClick={() => setNewItem(true)}>+ Crear ingrediente nuevo</button>}</div><h3>Adicionales y sustituciones</h3>
    {options.map((o, i) => { const set = (v: RecipeOption) => setOptions(options.map(x => x.id === o.id ? v : x)); return <section className="recipe-line" key={o.id}><label>Opción {i + 1} · Nombre<input value={o.name} minLength={2} maxLength={100} required onChange={e => set({ ...o, name: e.target.value })} /></label><div className="fields"><label>Opción {i + 1} · Tipo<select aria-label={`Opción ${i + 1} · Tipo`} value={o.kind} onChange={e => set({ ...o, kind: e.target.value as RecipeOption['kind'], replacesLineId: e.target.value === 'addition' ? null : lines[0]?.id ?? null })}><option value="addition">Adicional</option><option value="substitution">Sustitución</option></select></label><label>Opción {i + 1} · Precio adicional (COP)<input value={o.price ?? ''} inputMode="decimal" pattern="(0|[1-9][0-9]{0,8})(\.[0-9]{1,6})?" onChange={e => set({ ...o, price: e.target.value || null })} /></label>{o.kind === 'substitution' && <label>Opción {i + 1} · Reemplaza<select aria-label={`Opción ${i + 1} · Reemplaza`} value={o.replacesLineId ?? ''} onChange={e => set({ ...o, replacesLineId: e.target.value })} required>{lines.map((l, j) => <option key={l.id} value={l.id}>Línea {j + 1} · {items.find(i => i.id === l.itemId)?.name}</option>)}</select></label>}</div><LineEditor line={o.line} items={items} prefix={`Opción ${i + 1}`} set={line => set({ ...o, line })} /><button type="button" className="secondary" onClick={() => setOptions(options.filter(x => x.id !== o.id))}>Eliminar opción {i + 1}</button></section>; })}
    <button type="button" className="secondary" onClick={() => setOptions([...options, { id: crypto.randomUUID(), name: '', kind: 'addition', replacesLineId: null, price: null, line: blankLine() }])}>+ Agregar opción</button><label>Instrucciones<textarea name="instructions" defaultValue={original?.instructions} maxLength={4000} /></label><label>Estado<select aria-label="Estado" name="state" defaultValue={fromActive ? 'active' : 'draft'}><option value="draft">Guardar borrador</option><option value="active">Activar receta</option></select></label><Reason auto="Cambio de receta" /></SaveForm>
    {newItem && <NewItemDialog branchId={branchId} items={items} canCost={canCost} close={() => setNewItem(false)} created={item => {
      // El ingrediente nuevo entra en la primera línea vacía (o en una línea nueva) con su unidad base.
      itemCreated(item); setNewItem(false);
      const filled = { itemId: item.id, unit: item.baseUnit, conversion: null };
      const empty = lines.find(l => !l.itemId);
      setLines(empty ? lines.map(l => l.id === empty.id ? { ...l, ...filled } : l) : [...lines, { ...blankLine(), ...filled }]);
    }} />}</Dialog>;
}
