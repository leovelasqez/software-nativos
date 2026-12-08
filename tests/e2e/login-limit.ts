// Waiting time before retrying a login rejected with 429. It honors the server's Retry-After
// (seconds) and falls back to the full one-minute window when the header is absent or unusable.
export function loginRetryDelayMs(retryAfter: string | undefined): number {
  return Math.min(60, Math.max(1, Number(retryAfter) || 60)) * 1000;
}
