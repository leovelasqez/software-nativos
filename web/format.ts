export const formText = (data: FormData, name: string) => String(data.get(name) ?? '');
export const money = (value: string, maximumFractionDigits = 6) => new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits }).format(Number(value));
export const when = (value: number) => new Date(value).toLocaleString('es-CO', { timeZone: 'America/Bogota' });
export const unitLabel = (unit: string | undefined) => unit === 'unit' ? 'und.' : unit ?? '';
/** Un cajero entra a Administración solo si el dueño le dio permiso de registrar compras o administrar
 * inventario (decisión de Leo, 13-12-2026; antes, 8-12-2026, el cajero solo usaba Caja). */
export const cashierOperations = (actions: readonly string[] = []) => actions.includes('purchase.write') || actions.includes('inventory.manage');
export const adminAvailable = (user: { role: string; actions?: readonly string[] }) => user.role !== 'cashier' || cashierOperations(user.actions);
