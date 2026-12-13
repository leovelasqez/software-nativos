import { useState } from 'react';
import type { Product } from '../src/catalog.ts';
import { DecimalField, Dialog, Reason, SaveForm } from './components.tsx';
import { formText } from './format.ts';
import { useBranchOperation } from './useBranchOperation.ts';

export function ProductForm({ product, branchId, close, saved }: { product: Product | null; branchId: string; close: () => void; saved: () => Promise<void> }) {
  const send = useBranchOperation(branchId); const [tax, setTax] = useState(Boolean(product?.tax));
  return <Dialog title={product ? 'Editar producto' : 'Nuevo producto'} onClose={close}><SaveForm label="Guardar producto" onSave={async d => {
    const body = { name: formText(d, 'name'), reference: formText(d, 'reference'), category: formText(d, 'category'), presentation: formText(d, 'presentation'), unit: 'unit', price: formText(d, 'price'), description: formText(d, 'description'), tax: tax ? { label: formText(d, 'taxLabel'), rate: formText(d, 'taxRate'), exempt: d.get('exempt') === 'on' } : null, reason: formText(d, 'reason'), ...(product ? { expectedVersion: product.version } : { type: formText(d, 'type') }) };
    await send(product ? `/products/${product.id}` : '/products', body, product ? 'PUT' : 'POST'); await saved();
  }}><div className="fields"><label>Nombre<input name="name" defaultValue={product?.name} minLength={2} maxLength={100} required /></label><label>Referencia<input name="reference" defaultValue={product?.reference} minLength={2} maxLength={100} required /></label>
    {!product && <label>Tipo<select name="type" aria-label="Tipo"><option value="finished">Producto Terminado</option><option value="prepared">Producto Preparado</option></select></label>}<label>Categoría<input name="category" defaultValue={product?.category} minLength={2} maxLength={100} required /></label><label>Presentación<input name="presentation" defaultValue={product?.presentation} minLength={2} maxLength={100} required placeholder="Ej. 12 onzas" /></label><label>Unidad<input value="Unidad" readOnly /></label><DecimalField money label="Precio final (COP)" name="price" initial={product?.price} /></div>
    <label>Descripción<textarea name="description" defaultValue={product?.description} maxLength={2000} /></label><label className="check"><input type="checkbox" checked={tax} onChange={e => setTax(e.target.checked)} />Asignar impuesto</label>{tax ? <div className="fields"><label>Nombre del impuesto<input name="taxLabel" defaultValue={product?.tax?.label} minLength={2} maxLength={100} required /></label><DecimalField label="Tasa (%)" name="taxRate" initial={product?.tax?.rate} /><label className="check"><input name="exempt" type="checkbox" defaultChecked={product?.tax?.exempt} />Exento</label></div> : <p className="muted">Sin impuesto asignado</p>}
    <p className="muted">Las existencias y su costo inicial se registran por bodega en Inventario. Crea materias primas y empaques desde Inventario &gt; Nuevo artículo; los productos de este catálogo aparecen como vendibles en Caja. Los preparados requieren una receta activa.</p><Reason auto={product ? 'Edición de producto' : 'Alta de producto'} /></SaveForm></Dialog>;
}
