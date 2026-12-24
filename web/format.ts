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
