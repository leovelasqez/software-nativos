export const formText = (data: FormData, name: string) => String(data.get(name) ?? '');
// Crear un formateador cuesta mucho más que usarlo, y la Caja escribe cientos de precios en cada toque: se crea uno y se reutiliza.
const moneyFormats = new Map<number, Intl.NumberFormat>();
export function money(value: string, maximumFractionDigits = 6) {
  let format = moneyFormats.get(maximumFractionDigits);
  if (!format) moneyFormats.set(maximumFractionDigits, format = new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits }));
  return format.format(Number(value));
}
const dateTimeFormat = new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
// Una fecha dañada se muestra como tal; sin esto, format() lanza un error y dejaría la pantalla en blanco.
export const when = (value: number) => Number.isNaN(new Date(value).valueOf()) ? 'Fecha inválida' : dateTimeFormat.format(value);
export const unitLabel = (unit: string | undefined) => unit === 'unit' ? 'und.' : unit ?? '';
/** Un cajero entra a Administración solo si el dueño le dio permiso de registrar compras o administrar
 * inventario (decisión de Leo, 13-12-2026; antes, 8-12-2026, el cajero solo usaba Caja). */
export const cashierOperations = (actions: readonly string[] = []) => actions.includes('purchase.write') || actions.includes('inventory.manage');
export const adminAvailable = (user: { role: string; actions?: readonly string[] }) => user.role !== 'cashier' || cashierOperations(user.actions);
const percentFormat = new Intl.NumberFormat('es-CO', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const goalFormat = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 1 });
/** Porcentaje como se escribe en Colombia: "8,3 %". */
export const percent = (value: number) => `${percentFormat.format(value)} %`;
export const goalText = (metric: { comparison: string; target: number }) => `Meta: ${metric.comparison === 'lt' ? 'menor a' : 'mayor a'} ${goalFormat.format(metric.target)} %`;
/** Marcas redondas para el eje (0, 1, 2, 3 millones) en vez de partir el máximo en tercios. */
export function niceTicks(low: number, high: number, count = 4) {
  const raw = (high - low) / count; const base = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(n => n * base).find(n => n >= raw)!;
  const first = Math.floor(low / step), last = Math.ceil(high / step);
  return Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step);
}
