export const formText = (data: FormData, name: string) => String(data.get(name) ?? '');
export const money = (value: string, maximumFractionDigits = 6) => new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits }).format(Number(value));
export const when = (value: number) => new Date(value).toLocaleString('es-CO', { timeZone: 'America/Bogota' });
export const unitLabel = (unit: string | undefined) => unit === 'unit' ? 'und.' : unit ?? '';
/** Administración no está disponible para el rol cajero: solo usa Caja (decisión de Leo, 8-12-2026). */
export const adminAvailable = (role: string) => role !== 'cashier';
