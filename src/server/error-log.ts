export type ErrorLogRequest = { method: string; url: string; routeOptions?: { url?: string | undefined } };

// Builds the line written for an unexpected server error. It names the route pattern instead of the
// requested URL, so query strings and identifiers stay out of the log, and it never includes the body.
export function internalErrorLog(error: unknown, req: ErrorLogRequest) {
  const e = (error ?? {}) as { name?: unknown; code?: unknown; message?: unknown; stack?: unknown };
  const text = (value: unknown, max: number) => typeof value === 'string' ? value.slice(0, max) : undefined;
  const stack = text(e.stack, 4000)?.split('\n').slice(1, 7).map(line => line.trim());
  return JSON.stringify({
    event: 'http.internal_error',
    method: req.method,
    route: req.routeOptions?.url ?? req.url.split('?')[0],
    name: text(e.name, 100) ?? typeof error,
    ...(typeof e.code === 'string' ? { code: e.code.slice(0, 50) } : {}),
    message: text(e.message, 300) ?? 'unknown_error',
    ...(stack?.length ? { stack } : {}),
  });
}
