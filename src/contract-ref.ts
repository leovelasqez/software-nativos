/** Inlines local `#/...` references (and drops `$defs`) so validators receive the same self-contained schemas the contracts describe. */
export function dereference<T>(value: T, root: object = value as object): T {
  if (Array.isArray(value)) return value.map(item => dereference(item, root)) as T;
  if (!value || typeof value !== 'object') return value;
  const ref = (value as { $ref?: unknown }).$ref;
  if (typeof ref === 'string' && ref.startsWith('#/')) {
    const target = ref.slice(2).split('/').reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], root);
    if (target === undefined) throw new Error(`contract_reference_missing:${ref}`);
    return dereference(target, root) as T;
  }
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== '$defs').map(([key, item]) => [key, dereference(item, root)])) as T;
}
