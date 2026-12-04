import type { PoolClient } from 'pg';
import type { Product } from '../catalog.ts';
import { ApiError } from './security.ts';

export async function catalogReplay(client: PoolClient, id: string, actorId: string, fingerprint: string, conflictMessage = 'La operación pertenece a otro contenido.') {
  const { rows: [prior] } = await client.query<{ actor_id: string; fingerprint: string; response: unknown }>(
    'SELECT actor_id,fingerprint,response FROM catalog_operations WHERE id=$1', [id]);
  if (prior && (prior.actor_id !== actorId || prior.fingerprint !== fingerprint)) {
    throw new ApiError(409, 'operation_conflict', conflictMessage);
  }
  return prior;
}

export async function saveCatalogResult(client: PoolClient, id: string, actorId: string, fingerprint: string, response: unknown) {
  await client.query('INSERT INTO catalog_operations(id,actor_id,fingerprint,response) VALUES($1,$2,$3,$4)',
    [id, actorId, fingerprint, JSON.stringify(response)]);
}

export async function updateProductVersion(client: PoolClient, product: Product, reference?: string) {
  await client.query('UPDATE catalog_products SET current_version=$2,reference=coalesce($3,reference) WHERE id=$1',
    [product.id, product.version, reference ?? null]);
  await client.query('INSERT INTO product_versions(product_id,version,data) VALUES($1,$2,$3)',
    [product.id, product.version, JSON.stringify(product)]);
}
