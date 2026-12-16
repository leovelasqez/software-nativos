import { CatalogError, decimal, divide, toBase } from './catalog.ts';
import type { BaseUnit, Conversion } from './catalog.ts';

/** Unidad de compra "paquete": su contenido en unidad base lo indica quien registra la compra. */
export const PACKAGE_UNIT = 'paquete';
export type PurchaseUnitOption = { value: string; label: string };

const baseNames: Record<BaseUnit, string> = { g: 'g', ml: 'ml', unit: 'und.' };
export const baseUnitName = (base: BaseUnit) => baseNames[base];

/** Unidades en que se puede registrar una compra de un artículo con esta unidad base. */
export function purchaseUnits(base: BaseUnit): PurchaseUnitOption[] {
  const bulk: PurchaseUnitOption[] = base === 'g' ? [{ value: 'lb', label: 'libra (500 g)' }, { value: 'kg', label: 'kg' }] : base === 'ml' ? [{ value: 'l', label: 'litro' }] : [];
  return [{ value: base, label: baseNames[base] }, ...bulk, { value: PACKAGE_UNIT, label: 'paquete / caja' }];
}

export const purchaseUnitName = (unit: string, base: BaseUnit) =>
  purchaseUnits(base).find(option => option.value === unit)?.label ?? unit;

/** Nombre corto de la unidad de compra para leer una compra ya registrada: "6 litros", "1 libra", "2 paquetes". */
export function purchaseUnitWord(unit: string, base: BaseUnit, quantity: number) {
  const many = quantity !== 1;
  if (unit === base) return baseNames[base];
  if (unit === 'lb') return many ? 'libras' : 'libra';
  if (unit === 'l') return many ? 'litros' : 'litro';
  if (unit === PACKAGE_UNIT) return many ? 'paquetes' : 'paquete';
  return unit;
}

/** Conversión que viaja al servidor: solo el paquete la necesita; libra, kg y litro ya son conocidas. */
export function purchaseConversion(unit: string, base: BaseUnit, packageContent: string): Conversion | null {
  if (unit !== PACKAGE_UNIT) return null;
  return { factor: packageContent, source: `Paquete de ${packageContent} ${baseNames[base]}` };
}

export type PurchasePreview = { baseQuantity: string; unitPrice: string; basePrice: number };

/** Cantidad escrita con texto ("900 ML", "7 libras"): la unidad se elige aparte, aquí va solo el número. */
export const quantityHasText = (value: string) => /[^\d\s.,]/.test(value);

/**
 * Lo que entrará al inventario, el precio por unidad de compra y el precio por unidad base,
 * o null si la línea aún no está completa. Se escribe el valor total pagado por el artículo,
 * como en la factura (queja de cajera, 15-12-2026): el sistema hace la división.
 */
export function purchasePreview(line: { quantity: string; unit: string; lineTotal: string; packageContent: string }, base: BaseUnit): PurchasePreview | null {
  try {
    if (decimal(line.quantity) <= 0n || decimal(line.lineTotal) <= 0n) return null;
    if (line.unit === PACKAGE_UNIT && decimal(line.packageContent) <= 0n) return null;
    const baseQuantity = toBase(line.quantity, line.unit, base, purchaseConversion(line.unit, base, line.packageContent));
    return { baseQuantity, unitPrice: divide(line.lineTotal, line.quantity), basePrice: Number(line.lineTotal) / Number(baseQuantity) };
  } catch (error) {
    if (error instanceof CatalogError) return null;
    throw error;
  }
}
