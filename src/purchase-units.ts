import { CatalogError, decimal, multiply, toBase } from './catalog.ts';
import type { BaseUnit, Conversion } from './catalog.ts';

/** Unidad de compra "paquete": su contenido en unidad base lo indica quien registra la compra. */
export const PACKAGE_UNIT = 'paquete';
export type PurchaseUnitOption = { value: string; label: string };

const baseNames: Record<BaseUnit, string> = { g: 'g', ml: 'ml', unit: 'und.' };
export const baseUnitName = (base: BaseUnit) => baseNames[base];

/** Unidades en que se puede registrar una compra de un artículo con esta unidad base. */
export function purchaseUnits(base: BaseUnit): PurchaseUnitOption[] {
  const bulk: PurchaseUnitOption[] = base === 'g' ? [{ value: 'kg', label: 'kg' }] : base === 'ml' ? [{ value: 'l', label: 'litro' }] : [];
  return [{ value: base, label: baseNames[base] }, ...bulk, { value: PACKAGE_UNIT, label: 'paquete / caja' }];
}

export const purchaseUnitName = (unit: string, base: BaseUnit) =>
  purchaseUnits(base).find(option => option.value === unit)?.label ?? unit;

/** Conversión que viaja al servidor: solo el paquete la necesita; kg y litro ya son conocidas. */
export function purchaseConversion(unit: string, base: BaseUnit, packageContent: string): Conversion | null {
  if (unit !== PACKAGE_UNIT) return null;
  return { factor: packageContent, source: `Paquete de ${packageContent} ${baseNames[base]}` };
}

export type PurchasePreview = { baseQuantity: string; lineTotal: string; basePrice: number };

/** Lo que entrará al inventario y el precio por unidad base, o null si la línea aún no está completa. */
export function purchasePreview(line: { quantity: string; unit: string; unitPrice: string; packageContent: string }, base: BaseUnit): PurchasePreview | null {
  try {
    if (decimal(line.quantity) <= 0n) return null;
    if (line.unit === PACKAGE_UNIT && decimal(line.packageContent) <= 0n) return null;
    const baseQuantity = toBase(line.quantity, line.unit, base, purchaseConversion(line.unit, base, line.packageContent));
    const lineTotal = multiply(line.quantity, line.unitPrice);
    return { baseQuantity, lineTotal, basePrice: Number(lineTotal) / Number(baseQuantity) };
  } catch (error) {
    if (error instanceof CatalogError) return null;
    throw error;
  }
}
