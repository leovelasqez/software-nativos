import { useEffect, useState } from 'react';
import { api } from './api.ts';
import { COST_CATEGORIES } from '../src/classification.ts';

// Tipo de costo de un artículo (proyecciones, Leo 16-12-2026): se elige al crear el artículo o desde su detalle en Inventario.
// Solo el Dueño lo ve y lo cambia; lo que quede sin tipo suma en "Otros costos".

export function CostTypeSelect({ name = 'costCategory', value, onChange, label = 'Tipo de costo (proyecciones)' }: { name?: string; value?: string; onChange?: (value: string) => void; label?: string }) {
  return <label>{label}<select aria-label="Tipo de costo" name={name} {...(value === undefined ? { defaultValue: '' } : { value })} onChange={e => onChange?.(e.target.value)}>
    <option value="">Sin clasificar</option>{COST_CATEGORIES.map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
  </select></label>;
}

/** Guarda el tipo de costo de un artículo recién creado. */
export async function saveCostType(itemId: string, category: string) {
  if (category) await api(`/classification/items/${encodeURIComponent(itemId)}`, 'PUT', { category });
}

export function ItemCostType({ itemId, canWrite }: { itemId: string; canWrite: boolean }) {
  const [value, setValue] = useState<string | null>(null); const [status, setStatus] = useState(''); const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true; setValue(null); setStatus('');
    void api<{ category: string | null }>(`/classification/items/${encodeURIComponent(itemId)}`).then(r => { if (active) setValue(r.category ?? ''); }).catch(e => { if (active) { setValue(''); setStatus((e as Error).message); } });
    return () => { active = false; };
  }, [itemId]);
  if (value === null) return <p className="muted" role="status">Cargando tipo de costo…</p>;
  if (!canWrite) return <p className="muted">Tipo de costo: {COST_CATEGORIES.find(c => c.key === value)?.label ?? 'Sin clasificar (suma en Otros costos)'}</p>;
  return <div className="item-cost-type"><CostTypeSelect value={value} onChange={async next => {
    const before = value; setValue(next); setBusy(true); setStatus('');
    try { await api(`/classification/items/${encodeURIComponent(itemId)}`, 'PUT', { category: next || null }); setStatus('Tipo de costo guardado.'); }
    catch (e) { setValue(before); setStatus((e as Error).message); } finally { setBusy(false); }
  }} />{busy ? <span className="muted" role="status">Guardando…</span> : status && <span className="muted" role="status">{status}</span>}</div>;
}
