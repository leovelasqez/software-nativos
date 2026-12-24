/** NATIVOS_PROPERTY_SCALE multiplica los casos de cada propiedad (fuzzing semanal); sin ella, los de siempre. */
export const propertyScale = Math.max(1, Number(process.env.NATIVOS_PROPERTY_SCALE) || 1);
export function propertyOptions(numRuns = 100) {
  const seed = process.env.NATIVOS_PROPERTY_SEED;
  const path = process.env.NATIVOS_PROPERTY_PATH;
  return {
    numRuns: numRuns * propertyScale,
    ...(seed === undefined ? {} : { seed: Number(seed) }),
    ...(path === undefined ? {} : { path }),
  };
}
