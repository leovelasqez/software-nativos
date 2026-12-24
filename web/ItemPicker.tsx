import { useId, useState } from 'react';
import type { ReactNode } from 'react';
import type { Item } from '../src/catalog.ts';
import { unitLabel } from './format.ts';
import './item-picker.css';

/** Sin tildes ni mayúsculas: "azucar" encuentra "Azúcar". */
const fold = (text: string) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const itemText = (item: Item) => `${item.name} (${unitLabel(item.baseUnit)})`;

/** Artículos que contienen todas las palabras escritas, en nombre o referencia; primero los que empiezan así. */
export function matchItems(items: Item[], query: string, limit = 30): Item[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return items.slice(0, limit);
  const found = items.filter(item => { const text = fold(`${item.name} ${item.reference}`); return words.every(w => text.includes(w)); });
  const first = fold(words[0]!);
  return [...found.filter(i => fold(i.name).startsWith(first)), ...found.filter(i => !fold(i.name).startsWith(first))].slice(0, limit);
}

/**
 * Buscador de artículo: se escribe parte del nombre y se elige de la lista (queja de cajeras, 15-12-2026:
 * con el desplegable había que recorrer cientos de insumos). Flechas + Enter también eligen.
 */
export function ItemPicker({ label, name, items, value, onChange }: { label: ReactNode; name?: string; items: Item[]; value: string; onChange: (itemId: string) => void }) {
  const selected = items.find(i => i.id === value);
  const [query, setQuery] = useState<string | null>(null); const [active, setActive] = useState(0);
  const listId = useId();
  const open = query !== null;
  const options = open ? matchItems(items, query) : [];
  const choose = (item: Item) => { onChange(item.id); setQuery(null); setActive(0); };
  return <div className="item-picker"><label htmlFor={`${listId}-input`}>{label}</label>
    <input id={`${listId}-input`} role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list" autoComplete="off" required
      placeholder="Escribe para buscar (ej.: leche)" value={open ? query : selected ? itemText(selected) : ''}
      aria-activedescendant={open && options[active] ? `${listId}-${active}` : undefined}
      onFocus={e => { setQuery(''); setActive(0); e.currentTarget.select(); }}
      onBlur={() => setQuery(null)}
      onChange={e => { setQuery(e.target.value); setActive(0); if (value) onChange(''); }}
      onKeyDown={e => {
        if (!open) return;
        if (e.key === 'ArrowDown') { e.preventDefault(); setActive(Math.min(active + 1, options.length - 1)); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(Math.max(active - 1, 0)); }
        else if (e.key === 'Enter' && options[active]) { e.preventDefault(); choose(options[active]!); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setQuery(null); }
      }} />
    {open && <ul className="item-picker-list" role="listbox" id={listId} aria-label={name ?? (typeof label === 'string' ? label : undefined)}>
      {options.length ? options.map((item, index) => <li key={item.id} id={`${listId}-${index}`} role="option" aria-selected={index === active}
        onMouseDown={e => { e.preventDefault(); choose(item); }} onMouseEnter={() => setActive(index)}>{itemText(item)}</li>)
        : <li className="muted" role="presentation">Ningún artículo con «{query}»</li>}
    </ul>}
  </div>;
}
