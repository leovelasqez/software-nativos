export function propertyOptions(numRuns = 100) {
  const seed = process.env.NATIVOS_PROPERTY_SEED;
  const path = process.env.NATIVOS_PROPERTY_PATH;
  return {
    numRuns,
    ...(seed === undefined ? {} : { seed: Number(seed) }),
    ...(path === undefined ? {} : { path }),
  };
}
