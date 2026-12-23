import type { PoolClient } from 'pg';
import type { Snapshot } from '../pos-domain.ts';
import type { Customer } from '../orders-domain.ts';
import type { LoyaltyCache } from '../loyalty.ts';
import { payloadHash } from '../pos-crypto.ts';
import { loyaltyCache } from './loyalty-api.ts';
import { notFound } from './security.ts';

// Cada Caja consulta su catálogo cada 15 s y casi nunca ha cambiado. Volver a leer productos, recetas, clientes y
// turnos en cada consulta movía varios GB al día entre la base y el servidor para responder "sin cambios".

type Terminal = { device_id: string; branch_id: string; last_sequence: string; last_operation_id: string | null };
type Shared = Pick<Snapshot, 'products' | 'recipes'> & Partial<Pick<Snapshot, 'sellers' | 'commissions'>>;

/** Lo guardado en memoria se comparte entre solicitudes: congelado, ninguna puede alterar los precios de otra. */
function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); for (const item of Object.values(value)) freeze(item); }
  return value;
}
function remember<T>(cache: Map<string, T>, limit: number, key: string, value: T) {
  cache.delete(key); cache.set(key, value);
  if (cache.size > limit) cache.delete(cache.keys().next().value!);
}

// La parte compartida se identifica por su contenido y es inmutable: una copia en memoria nunca queda desactualizada.
const sharedCatalogs = new Map<string, Shared>();
const MAX_SHARED_CATALOGS = 6;

/** Catálogos completos de una caja, en cualquier orden; equivale a leer pos_full_snapshots. */
export async function loadSnapshots(c: PoolClient, deviceId: string, ids: string[]): Promise<Snapshot[]> {
  if (!ids.length) return [];
  const rows = (await c.query<{ data: Snapshot; catalog_id: string | null }>('SELECT data,catalog_id FROM pos_snapshots WHERE device_id=$1 AND id=ANY($2::text[])', [deviceId, ids])).rows;
  const wanted = [...new Set(rows.flatMap(row => row.catalog_id ?? []))];
  const found = new Map(wanted.flatMap(id => { const shared = sharedCatalogs.get(id); return shared ? [[id, shared] as const] : []; }));
  const missing = wanted.filter(id => !found.has(id));
  if (missing.length) for (const row of (await c.query<{ id: string; data: Shared }>('SELECT id,data FROM pos_snapshot_catalogs WHERE id=ANY($1::text[])', [missing])).rows) found.set(row.id, freeze(row.data));
  for (const [id, shared] of found) remember(sharedCatalogs, MAX_SHARED_CATALOGS, id, shared);
  return rows.map(row => ({ ...row.data, ...(row.catalog_id === null ? {} : found.get(row.catalog_id)!) }));
}

type Versions = { warehouse: string; catalog: string; stock: string; sellers: string; commissions: string; customers: string; loyalty: string };
/** Huella barata de todo lo que recibe la Caja. xmin cambia con cada escritura de la fila, aunque conserve id y versión. */
async function currentVersions(c: PoolClient, branchId: string): Promise<Versions> {
  const row = (await c.query<Versions>(`SELECT w.id AS warehouse,
    (SELECT md5(coalesce(string_agg(concat_ws(':',p.id,p.current_version,coalesce(p.active_recipe_version,0),p.archived_at IS NULL,v.xmin,coalesce(r.xmin::text,'-')),',' ORDER BY p.id),''))
      FROM catalog_products p LEFT JOIN product_versions v ON v.product_id=p.id AND v.version=p.current_version
      LEFT JOIN recipe_versions r ON r.product_id=p.id AND r.version=p.active_recipe_version) AS catalog,
    (SELECT md5(coalesce(string_agg(i.id||':'||coalesce(b.quantity,0)::text,',' ORDER BY i.id),''))
      FROM inventory_items i LEFT JOIN inventory_balances b ON b.item_id=i.id AND b.warehouse_id=w.id) AS stock,
    (SELECT md5(coalesce(string_agg(concat_ws(':',s.id,s.current_version,v.xmin),',' ORDER BY s.id),''))
      FROM sellers s JOIN seller_versions v ON v.seller_id=s.id AND v.version=s.current_version WHERE s.active AND $1=ANY(s.branch_ids)) AS sellers,
    (SELECT md5(coalesce(string_agg(concat_ws(':',p.product_id,p.current_version,v.xmin),',' ORDER BY p.product_id),''))
      FROM product_commissions p JOIN product_commission_versions v ON v.product_id=p.product_id AND v.version=p.current_version) AS commissions,
    (SELECT md5(coalesce(string_agg(id||':'||xmin::text,',' ORDER BY id),'')) FROM customers) AS customers,
    (SELECT md5(coalesce(string_agg(id||':'||xmin::text,',' ORDER BY id),'')) FROM loyalty_rules)
      ||(SELECT md5(coalesce(string_agg(concat_ws(':',customer_id,balance,xmin),',' ORDER BY customer_id),'')) FROM loyalty_members) AS loyalty
    FROM warehouses w WHERE w.branch_id=$1 AND w.is_default`, [branchId])).rows[0];
  if (!row) throw notFound();
  return row;
}

export type CatalogState = { digest: string; content?: { snapshot: Snapshot; customers: Customer[]; loyalty: LoyaltyCache } };

/** Lector del catálogo vigente de una base. La huella solo identifica contenido dentro de esa base: una instancia por aplicación. */
export function catalogReader() {
  const digests = new Map<string, { snapshotId: string; digest: string }>();
  const MAX_DIGESTS = 200;
  let content: { version: string; products: Snapshot['products']; recipes: Snapshot['recipes'] } | null = null;

  async function productsAndRecipes(c: PoolClient, version: string) {
    if (content?.version === version) return content;
    const products = (await c.query(`SELECT v.data,p.active_recipe_version FROM catalog_products p JOIN product_versions v ON v.product_id=p.id AND v.version=p.current_version WHERE p.archived_at IS NULL ORDER BY p.id`)).rows
      .map(r => ({ ...r.data, activeRecipeVersion: r.active_recipe_version, sellable: r.data.type === 'finished' || r.active_recipe_version !== null }));
    const recipes = (await c.query('SELECT r.data FROM recipe_versions r JOIN catalog_products p ON p.id=r.product_id AND p.active_recipe_version=r.version ORDER BY r.product_id')).rows.map(r => r.data);
    return content = freeze({ version, products, recipes });
  }

  async function snapshot(c: PoolClient, device: Terminal, versions: Versions, sellerSupport: boolean): Promise<Snapshot> {
    const { products, recipes } = await productsAndRecipes(c, versions.catalog);
    const stock = (await c.query(`SELECT i.id AS "itemId",coalesce(b.quantity,0)::text AS quantity FROM inventory_items i LEFT JOIN inventory_balances b ON b.item_id=i.id AND b.warehouse_id=$1 ORDER BY i.id`, [versions.warehouse])).rows;
    let attribution: Partial<Pick<Snapshot, 'sellers' | 'commissions'>> = {};
    if (sellerSupport) {
      const sellers = (await c.query(`SELECT v.data FROM sellers s JOIN seller_versions v ON v.seller_id=s.id AND v.version=s.current_version
        WHERE s.active AND $1=ANY(s.branch_ids) ORDER BY s.id`, [device.branch_id])).rows.map(row => row.data);
      const commissions = (await c.query(`SELECT v.data FROM product_commissions p JOIN product_commission_versions v
        ON v.product_id=p.product_id AND v.version=p.current_version ORDER BY p.product_id`)).rows.map(row => row.data);
      attribution = { sellers, commissions };
    }
    const id = payloadHash(JSON.stringify({ deviceId: device.device_id, warehouseId: versions.warehouse, sequence: device.last_sequence, operationId: device.last_operation_id, products, recipes, stock, ...attribution }));
    // El id resume todo el contenido: si ya existe, solo falta saber cuándo se creó.
    const existing = (await c.query<{ createdAtMs: number }>(`SELECT data->'createdAtMs' AS "createdAtMs" FROM pos_snapshots WHERE id=$1`, [id])).rows[0];
    const own = { id, createdAtMs: existing?.createdAtMs ?? Date.now(), branchId: device.branch_id, deviceId: device.device_id, warehouseId: versions.warehouse, serverSequence: Number(device.last_sequence), serverOperationId: device.last_operation_id, stock };
    const shared = { products, recipes, ...attribution };
    if (!existing) {
      // Solo las existencias cambian con cada venta: lo demás se guarda una vez y se vuelve a unir en pos_full_snapshots.
      const text = JSON.stringify(shared), catalogId = payloadHash(text);
      if (!(await c.query('SELECT 1 FROM pos_snapshot_catalogs WHERE id=$1', [catalogId])).rowCount) await c.query('INSERT INTO pos_snapshot_catalogs(id,data) VALUES($1,$2)', [catalogId, text]);
      await c.query('INSERT INTO pos_snapshots(id,device_id,data,catalog_id) VALUES($1,$2,$3,$4)', [id, device.device_id, JSON.stringify(own), catalogId]);
    }
    return { ...own, ...shared };
  }

  /**
   * Digest del catálogo vigente; con contenido solo si la Caja todavía no lo tiene.
   * En una transacción de solo lectura devuelve null cuando hace falta calcularlo o guardar un catálogo nuevo.
   */
  return async function catalogState(c: PoolClient, device: Terminal, sellerSupport: boolean, knownDigest: string | undefined, readOnly: boolean): Promise<CatalogState | null> {
    const versions = await currentVersions(c, device.branch_id);
    const key = JSON.stringify([device.device_id, device.last_sequence, device.last_operation_id, sellerSupport, versions]);
    const cached = digests.get(key);
    // El catálogo debe seguir guardado: el servidor lo necesita para aceptar las ventas que lo citan.
    if (cached && cached.digest === knownDigest && (await c.query('SELECT 1 FROM pos_snapshots WHERE id=$1', [cached.snapshotId])).rowCount) return { digest: cached.digest };
    if (readOnly) return null;
    const current = await snapshot(c, device, versions, sellerSupport);
    const customers = (await c.query('SELECT data FROM customers ORDER BY id')).rows.map(r => r.data), loyalty = await loyaltyCache(c);
    // asOfMs cambia en cada consulta y no forma parte del digest.
    const digest = payloadHash(JSON.stringify({ snapshotId: current.id, customers, loyalty: { rule: loyalty.rule, members: loyalty.members } }));
    remember(digests, MAX_DIGESTS, key, { snapshotId: current.id, digest });
    return digest === knownDigest ? { digest } : { digest, content: { snapshot: current, customers, loyalty } };
  };
}
