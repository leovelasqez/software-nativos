/** Shared clock tolerance without loading runtime schema validators into calculation/UI modules. */
export const MAX_CLOCK_SKEW_MS = 5_000;
export const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const validTime = (value: unknown): value is number => typeof value === 'number'
  && Number.isSafeInteger(value) && value >= 0;
export const isWithinGrantClock = (occurredAtMs: unknown, validatedAtMs: unknown): boolean =>
  validTime(occurredAtMs) && validTime(validatedAtMs)
  && occurredAtMs + MAX_CLOCK_SKEW_MS >= validatedAtMs;

/**
 * Desfase entre la hora del servidor (validatedAtMs del acceso firmado) y la del equipo al recibirlo.
 * Un PC con la hora atrasada o adelantada no debe bloquear la Caja: los controles offline comparan
 * contra la hora del servidor estimada, y solo un retroceso posterior a la validación se rechaza.
 */
export const clockOffset = (validatedAtMs: number, receivedAtMs: number): number =>
  validTime(validatedAtMs) && validTime(receivedAtMs) ? validatedAtMs - receivedAtMs : 0;
export const serverClock = (localNowMs: number, offsetMs: number | undefined): number => {
  const value = localNowMs + (Number.isSafeInteger(offsetMs) ? offsetMs! : 0);
  return Number.isSafeInteger(value) && value >= 0 ? value : localNowMs;
};

/** Adelanto que se acepta tal cual en la hora de una operación recibida. */
export const MAX_FUTURE_MS = 300_000;
/**
 * El reloj de un PC puede adelantarse después de validar el acceso (Windows lo corrige, o alguien lo cambia). Una hora
 * futura solo prueba que ese reloj estaba mal: la operación ocurrió antes de llegar. Se registra como máximo cinco minutos
 * después de recibirla, en lugar de rechazarla, porque el rechazo trababa la fila de la Caja hasta que pasara esa hora.
 * Es un tope y no un reemplazo por la hora de llegada para conservar el orden: una venta nunca queda antes de su apertura.
 */
export const receivedTime = (occurredAtMs: number, nowMs: number): number => Math.min(occurredAtMs, nowMs + MAX_FUTURE_MS);
