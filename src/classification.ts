// Categorías fijas de la calculadora de proyecciones de franquicias (plan de Leo, 14-12-2026).
// Los gastos y los costos de cada sucursal se agrupan en estas mismas filas para llenar el P&L mensual.

export type ExpenseCategory = { key: string; label: string; operational: boolean };
export type CostCategory = { key: string; label: string };

/** 13 gastos operacionales y 3 no operacionales, en el orden de la calculadora. */
export const EXPENSE_CATEGORIES: readonly ExpenseCategory[] = [
  { key: 'arriendo', label: 'Arriendo más administración', operational: true },
  { key: 'nomina', label: 'Nómina', operational: true },
  { key: 'servicios', label: 'Servicios públicos', operational: true },
  { key: 'contador', label: 'Contador', operational: true },
  { key: 'calidad', label: 'Calidad', operational: true },
  { key: 'papeleria', label: 'Papelería', operational: true },
  { key: 'transporte', label: 'Transporte y parqueadero', operational: true },
  { key: 'impuestos', label: 'Impuestos', operational: true },
  { key: 'mantenimiento', label: 'Mantenimiento', operational: true },
  { key: 'mercadeo', label: 'Mercadeo y activaciones', operational: true },
  { key: 'plataformas', label: 'Plataformas (POS y facturación)', operational: true },
  { key: 'aseo', label: 'Aseo (insumos y materiales)', operational: true },
  { key: 'otrosGastos', label: 'Otros gastos', operational: true },
  { key: 'credito', label: 'Crédito', operational: false },
  { key: 'gastosLegales', label: 'Gastos legales', operational: false },
  { key: 'gastosFinancieros', label: 'Gastos financieros', operational: false },
];

/** Tipos de costo de la calculadora; cada artículo de inventario pertenece a uno. */
export const COST_CATEGORIES: readonly CostCategory[] = [
  { key: 'proveeduria', label: 'Proveeduría Nativos' },
  { key: 'naranja', label: 'Naranja' },
  { key: 'frutasVerduras', label: 'Frutas y verduras' },
  { key: 'leche', label: 'Leche' },
  { key: 'panaderia', label: 'Panadería' },
  { key: 'alimentos', label: 'Alimentos' },
  { key: 'yogurt', label: 'Yogurt' },
  { key: 'materialEmpaque', label: 'Material de empaque' },
  { key: 'otrosCostos', label: 'Otros costos' },
];

export const expenseCategoryKeys = EXPENSE_CATEGORIES.map(c => c.key);
export const costCategoryKeys = COST_CATEGORIES.map(c => c.key);

/** Texto comparable: sin mayúsculas, tildes ni espacios repetidos. */
export function categoryText(value: string) {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Nombres anteriores de categorías fijas: los gastos ya guardados con ese texto siguen cayendo en su fila. */
const FORMER_LABELS: readonly (readonly [string, string])[] = [['Nómina (con seguridad social)', 'nomina']];

const byText = new Map<string, ExpenseCategory>([
  ...EXPENSE_CATEGORIES.map(c => [categoryText(c.label), c] as const),
  ...FORMER_LABELS.map(([label, key]) => [categoryText(label), EXPENSE_CATEGORIES.find(c => c.key === key)!] as const),
]);

/** La categoría fija cuyo nombre es ese texto (sin importar mayúsculas ni tildes), o null si es texto libre. */
export function expenseCategoryFor(value: string): ExpenseCategory | null {
  return byText.get(categoryText(value)) ?? null;
}
export function expenseCategoryByKey(key: string) { return EXPENSE_CATEGORIES.find(c => c.key === key) ?? null; }
export function costCategoryByKey(key: string) { return COST_CATEGORIES.find(c => c.key === key) ?? null; }
