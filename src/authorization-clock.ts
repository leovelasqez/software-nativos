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
