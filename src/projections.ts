// Fase 2 de la calculadora de proyecciones (Leo, 14-12-2026). Cálculo puro del mes de una sucursal.
// Dos vistas: (1) los campos de la calculadora de la franquicia, con sus mismas fórmulas, para copiarlos a mano;
// (2) el estado de resultados de Leo, con costo de lo vendido = inventario inicial + compras − inventario final.
import { COST_CATEGORIES, EXPENSE_CATEGORIES } from './classification.ts';

/** Montos en pesos (números de JavaScript; COP no usa centavos en estos reportes). */
export type MonthInput = {
  days: number;
  sales: number;
  employees: number | null;
  expenses: Record<string, number>;
  purchases: Record<string, number>;
  inventoryStart: number;
  inventoryEnd: number;
  targetDays?: number;
};

/** Metas de la calculadora, iguales para Centro y Milán (respuesta 8 de Leo). lt = debe quedar por debajo. */
export const GOALS = {
  costoProduccion: { target: 30, comparison: 'lt' },
  arriendo: { target: 20, comparison: 'lt' },
  servicios: { target: 4, comparison: 'lt' },
  nomina: { target: 22, comparison: 'lt' },
  margenNeto: { target: 16, comparison: 'gt' },
  margenOperacional: { target: 18, comparison: 'gt' },
} as const;
/** Calculadora "Costos Producto" de la franquicia: margen bruto de cada producto, meta 65 % o más. */
export const PRODUCT_MARGIN_GOAL = 65;
export const COST_SHARE_GOALS: Record<string, number> = { proveeduria: 40, frutasVerduras: 25 };
export type Metric = { key: string; label: string; value: number; target: number; comparison: 'lt' | 'gt'; ok: boolean };

const pct = (part: number, whole: number) => whole > 0 ? part / whole * 100 : 0;
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const metric = (key: keyof typeof GOALS, label: string, value: number): Metric => {
  const goal = GOALS[key];
  return { key, label, value, target: goal.target, comparison: goal.comparison, ok: goal.comparison === 'lt' ? value < goal.target : value > goal.target };
};

/** Días del mes (año real, también bisiesto). month = 'AAAA-MM'. */
export function daysInMonth(month: string) {
  const [year, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, m, 0)).getUTCDate();
}

/** Valores enteros que se escriben en la calculadora de la franquicia ("solo números, sin puntos ni comas"). */
export function calculatorFields(input: MonthInput) {
  const round = Math.round;
  return {
    ventasMes: round(input.sales),
    numEmpleados: input.employees,
    gastos: EXPENSE_CATEGORIES.map(c => ({ key: c.key, label: c.label, operational: c.operational, value: round(input.expenses[c.key] ?? 0) })),
    costos: COST_CATEGORIES.map(c => ({ key: c.key, label: c.label, value: round(input.purchases[c.key] ?? 0) })),
    inventario: round(input.inventoryEnd),
    diasObjetivoInventario: input.targetDays ?? 7,
  };
}

/** Lo que mostrará la calculadora de la franquicia con esos campos: sus fórmulas tal cual (incluida la suma del inventario). */
export function calculatorResults(fields: ReturnType<typeof calculatorFields>, days: number) {
  const ventas = fields.ventasMes;
  const gastosOp = sum(fields.gastos.filter(g => g.operational).map(g => g.value));
  const gastosNoOp = sum(fields.gastos.filter(g => !g.operational).map(g => g.value));
  const totalCostos = sum(fields.costos.map(c => c.value));
  const inventario = fields.inventario;
  const promedioVentaDia = days > 0 ? ventas / days : 0;
  const utilidadBruta = ventas - totalCostos + inventario;
  const utilidadOperacional = utilidadBruta - gastosOp;
  const utilidadNeta = utilidadOperacional - gastosNoOp;
  const utilidadNetaMenosInv = utilidadNeta - inventario;
  return {
    promedioVentaDia, totalGastos: gastosOp + gastosNoOp, gastosOp, gastosNoOp, totalCostos, pctCostos: pct(totalCostos, ventas),
    inventarioSugerido: promedioVentaDia * fields.diasObjetivoInventario,
    utilidadBruta, utilidadOperacional, utilidadNeta, utilidadNetaMenosInv, ratioUtilInvVentas: pct(utilidadNetaMenosInv, ventas),
    margenNeto: pct(utilidadNeta, ventas), margenOperacional: pct(utilidadOperacional, ventas),
  };
}

/** Estado de resultados de Leo (respuesta 2): costo de lo vendido = inicial + compras − final. */
export function profitAndLoss(input: MonthInput) {
  const ventas = input.sales;
  const compras = sum(Object.values(input.purchases));
  const costoVendido = input.inventoryStart + compras - input.inventoryEnd;
  const gastosOp = sum(EXPENSE_CATEGORIES.filter(c => c.operational).map(c => input.expenses[c.key] ?? 0));
  const gastosNoOp = sum(EXPENSE_CATEGORIES.filter(c => !c.operational).map(c => input.expenses[c.key] ?? 0));
  const utilidadBruta = ventas - costoVendido;
  const utilidadOperacional = utilidadBruta - gastosOp;
  const utilidadNeta = utilidadOperacional - gastosNoOp;
  const metrics: Metric[] = [
    metric('costoProduccion', 'Costo de producción', pct(costoVendido, ventas)),
    metric('arriendo', 'Participación arriendo', pct(input.expenses.arriendo ?? 0, ventas)),
    metric('servicios', 'Participación servicios', pct(input.expenses.servicios ?? 0, ventas)),
    metric('nomina', 'Participación nómina', pct(input.expenses.nomina ?? 0, ventas)),
    metric('margenNeto', 'Margen neto', pct(utilidadNeta, ventas)),
    metric('margenOperacional', 'Margen operacional', pct(utilidadOperacional, ventas)),
  ];
  const costShare = COST_CATEGORIES.map(c => {
    const value = pct(input.purchases[c.key] ?? 0, compras); const target = COST_SHARE_GOALS[c.key] ?? 5;
    return { key: c.key, label: c.label, value, target, comparison: 'lt' as const, ok: value < target };
  });
  return {
    ventas, promedioVentaDia: input.days > 0 ? ventas / input.days : 0, inventarioInicial: input.inventoryStart, compras, inventarioFinal: input.inventoryEnd,
    costoVendido, utilidadBruta, gastosOp, gastosNoOp, totalGastos: gastosOp + gastosNoOp, utilidadOperacional, utilidadNeta,
    inventarioSugerido: (input.days > 0 ? ventas / input.days : 0) * (input.targetDays ?? 7), metrics, costShare,
  };
}

// Fase 4 (Leo, 16-12-2026): proyección del mes en curso y escenarios "¿y si…?".
/** Gastos que llegan una vez al mes: se proyectan completos, no al ritmo de los días. */
export const FIXED_EXPENSES: readonly string[] = ['arriendo', 'nomina', 'servicios', 'contador', 'plataformas', 'credito'];

export type ForecastInput = {
  days: number;
  /** Días ya terminados del mes (sin hoy) y lo vendido en ellos; el ritmo de venta sale de aquí. */
  completedDays: number; salesCompleted: number;
  /** Días transcurridos contando hoy: el ritmo de los gastos variables. */
  elapsedDays: number;
  sales: number; expenses: Record<string, number>;
  /** Costo de lo vendido como % de las ventas (0 a 100). */
  costRate: number;
  /** Promedio de cada gasto fijo en los meses cerrados; null si aún no hay meses cerrados. */
  fixedReference: Record<string, number> | null;
};
export type Scenario = { salesChange?: number; expenses?: Record<string, number | null | undefined> };

/** Si sigue así: ventas al ritmo de los días terminados, gastos fijos completos, variables al ritmo de los días, costo según su %. */
export function forecastMonth(input: ForecastInput, scenario: Scenario = {}) {
  const finished = input.completedDays >= input.days;
  const pace = input.completedDays > 0 ? input.salesCompleted / input.completedDays : input.elapsedDays > 0 ? input.sales / input.elapsedDays : 0;
  const baseSales = finished ? input.sales : Math.max(input.sales, pace * input.days);
  const ventas = baseSales * (1 + (scenario.salesChange ?? 0) / 100);
  const costoVendido = ventas * input.costRate / 100;
  const expenses = EXPENSE_CATEGORIES.map(c => {
    const toDate = input.expenses[c.key] ?? 0;
    const fixed = FIXED_EXPENSES.includes(c.key);
    const reference = input.fixedReference?.[c.key] ?? 0;
    const projected = finished ? toDate : fixed ? Math.max(toDate, reference) : input.elapsedDays > 0 ? toDate / input.elapsedDays * input.days : toDate;
    const override = scenario.expenses?.[c.key];
    const value = override === null || override === undefined ? projected : override;
    return { key: c.key, label: c.label, operational: c.operational, fixed, toDate, projected, value, changed: value !== projected,
      missing: !finished && fixed && toDate === 0 };
  });
  const gastosOp = sum(expenses.filter(e => e.operational).map(e => e.value));
  const gastosNoOp = sum(expenses.filter(e => !e.operational).map(e => e.value));
  const utilidadBruta = ventas - costoVendido;
  const utilidadOperacional = utilidadBruta - gastosOp;
  const utilidadNeta = utilidadOperacional - gastosNoOp;
  const valueOf = (key: string) => expenses.find(e => e.key === key)!.value;
  return {
    ventas, baseSales, promedioVentaDia: ventas / input.days, costRate: input.costRate, costoVendido, expenses, gastosOp, gastosNoOp, totalGastos: gastosOp + gastosNoOp,
    utilidadBruta, utilidadOperacional, utilidadNeta,
    metrics: [
      metric('costoProduccion', 'Costo de producción', input.costRate),
      metric('arriendo', 'Participación arriendo', pct(valueOf('arriendo'), ventas)),
      metric('servicios', 'Participación servicios', pct(valueOf('servicios'), ventas)),
      metric('nomina', 'Participación nómina', pct(valueOf('nomina'), ventas)),
      metric('margenNeto', 'Margen neto', pct(utilidadNeta, ventas)),
      metric('margenOperacional', 'Margen operacional', pct(utilidadOperacional, ventas)),
    ] as Metric[],
  };
}
export type Forecast = ReturnType<typeof forecastMonth>;
