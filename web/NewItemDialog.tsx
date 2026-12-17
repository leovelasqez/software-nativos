import type { Item } from '../src/catalog.ts';
import { Dialog, SaveForm } from './components.tsx';
import { formText } from './format.ts';
import { useBranchOperation } from './useBranchOperation.ts';
import { CostTypeSelect, saveCostType } from './CostType.tsx';

/** Referencia sugerida a partir del nombre: "Nutella 750 g" → "ING-NUTELLA-750-G". */
export function suggestedReference(name: string, taken: string[] = []): string {
  const base = 'ING-' + (name.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 90) || 'ARTICULO');
  const used = new Set(taken.map(r => r.toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) if (!used.has(`${base}-${n}`.toLowerCase())) return `${base}-${n}`;
}

/**
 * Crear un ingrediente (materia prima o consumible) desde Recetas sin pasar por Inventario
 * (pedido de Leo, 16-12-2026). La referencia es opcional: si se deja vacía se genera del nombre.
 */
export function NewItemDialog({ branchId, items, canCost = false, close, created }: { branchId: string; items: Item[]; canCost?: boolean; close: () => void; created: (item: Item) => Promise<void> | void }) {
  const send = useBranchOperation(branchId);
  return <Dialog className="operation-dialog" title="Crear ingrediente" onClose={close}><SaveForm label="Crear ingrediente" onSave={async d => {
    const name = formText(d, 'name').trim();
    const duplicate = items.find(i => i.name.trim().toLowerCase() === name.toLowerCase());
    if (duplicate) throw new Error(`Ya existe un artículo llamado «${duplicate.name}». Búscalo en la lista en vez de crearlo otra vez.`);
    const reference = formText(d, 'reference').trim() || suggestedReference(name, items.map(i => i.reference));
    const item = await send('/items', { name, reference, kind: formText(d, 'kind'), baseUnit: formText(d, 'unit'), reason: 'Alta de ingrediente desde Recetas' }) as Item;
    if (canCost) await saveCostType(item.id, formText(d, 'costCategory'));
    await created(item);
  }}>
    <label>Nombre del ingrediente<input name="name" minLength={2} maxLength={100} required placeholder="Ej.: Nutella" /></label>
    <div className="fields">
      <label>Unidad base<select aria-label="Unidad base" name="unit" defaultValue="g"><option value="g">Gramos (g)</option><option value="ml">Mililitros (ml)</option><option value="unit">Unidades</option></select></label>
      <label>Tipo<select aria-label="Tipo de artículo" name="kind" defaultValue="raw"><option value="raw">Materia prima</option><option value="consumable">Consumible / empaque</option></select></label>
    </div>
    {canCost && <CostTypeSelect />}
    <label>Referencia (opcional)<input name="reference" minLength={2} maxLength={100} placeholder="Se genera sola si la dejas vacía" /></label>
    <p className="muted">Queda disponible en Recetas, Compras e Inventario de todas las sucursales. Su costo sale de la primera compra que registres.</p>
  </SaveForm></Dialog>;
}
