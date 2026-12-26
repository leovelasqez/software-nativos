import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { audit, transaction } from './db.ts';
import { catalogReplay, saveCatalogResult, updateProductVersion } from './catalog-operations.ts';
import { createCatalogPurchase, createSupplier, openCashShifts, reusableCashOutflowSql, voidPurchase } from './purchase-operations.ts';
import type { CatalogPurchase, SupplierInput } from './purchase-operations.ts';
import type { Actor } from './db.ts';
import { authenticate, requireAccess, requireSupervisor, ApiError, notFound } from './security.ts';
import { routeSchema } from './api-contract.ts';
import { CatalogError, decimal, formatted, freezeRecipe, toBase, recipeCost } from '../catalog.ts';
import type { Item, Product, Recipe } from '../catalog.ts';
import { payloadHash } from '../pos-crypto.ts';
import { signedDecimal } from '../pos-domain.ts';
import { canonicalJson } from './canonical-json.ts';
import type { Action } from '../contracts.ts';

interface Common { branchId: string; operationId: string; reason: string }
interface Query { branchId: string; after?: string; limit?: string; q?: string; order?: string; before?: string; itemId?: string }
type Params = { id: string; productId: string };
function page<T>(rows: T[], limit: number, key: (row: T) => string) {
  return { items: rows.slice(0, limit), nextCursor: rows.length > limit ? key(rows[limit - 1]!) : null };
}
function auditSafe(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(auditSafe);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !['unitCost', 'cost', 'margin'].includes(key)).map(([key, item]) => [key, auditSafe(item)]));
}
const itemSelect = 'SELECT id,name,reference,kind,base_unit AS "baseUnit" FROM inventory_items';
const movementSelect = `SELECT id,item_id AS "itemId",warehouse_id AS "warehouseId",kind,quantity::text,
  -- La forma de captura (cantidad, unidad, conversión) es lo único de entry que expone el contrato;
  -- compras, traslados, conteos y consumos guardan ahí también sus referencias internas.
  CASE WHEN entry ? 'quantity' AND entry ? 'unit' THEN jsonb_build_object('quantity',entry->>'quantity','unit',entry->>'unit',
    'conversion',CASE WHEN jsonb_typeof(entry->'conversion')='object' THEN jsonb_build_object('factor',entry->'conversion'->>'factor','source',entry->'conversion'->>'source') END) END AS entry,sale_id AS "saleId",purchase_id AS "purchaseId",transfer_event_id AS "transferEventId",count_id AS "countId",internal_consumption_id AS "internalConsumptionId","reverses_id" AS "reversesId",reason,created_at AS "createdAt" FROM inventory_movements`;
const costReconciliationSelect = `SELECT id,item_id AS "itemId",warehouse_id AS "warehouseId",unit_cost::text AS "unitCost",effective_from::text AS "effectiveFrom",reason,created_at AS "createdAt" FROM inventory_cost_reconciliations`;
function validateNames(value: unknown) {
  if (!value || typeof value !== 'object') return;
  for (const [key, v] of Object.entries(value)) {
    if (['name', 'reference', 'category', 'presentation', 'label', 'reason'].includes(key) && typeof v === 'string' && v.trim().length < (key === 'reason' ? 3 : 2)) throw new CatalogError('Completa los nombres, referencias y motivo sin usar espacios de relleno.');
    if (typeof v === 'object') validateNames(v);
  }
}
/** Siguiente referencia libre con la misma forma: "MP-213" → "MP-214"; sin número al final, "PAN" → "PAN-2". */
export function nextReference(reference: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map(r => r.toLowerCase()));
  const [, prefix, digits] = /^(.*?)(\d{1,9})$/.exec(reference) ?? [undefined, reference + '-', '1'];
  for (let n = Number(digits) + 1; ; n++) {
    const candidate = prefix + String(n).padStart(digits!.length, '0');
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}
/** Rechaza una referencia repetida diciendo qué registro la usa. Va dentro de la transacción serializada (7301). */
async function requireFreeReference(c: PoolClient, table: 'inventory_items' | 'catalog_products', reference: string, exceptId = '') {
  const owner = (await c.query<{ name: string; archived: boolean }>(table === 'inventory_items'
    ? 'SELECT name,archived_at IS NOT NULL AS archived FROM inventory_items WHERE lower(reference)=lower($1) AND id<>$2'
    : `SELECT v.data->>'name' AS name,p.archived_at IS NOT NULL AS archived FROM catalog_products p
        JOIN product_versions v ON v.product_id=p.id AND v.version=p.current_version WHERE lower(p.reference)=lower($1) AND p.id<>$2`, [reference, exceptId])).rows[0];
  if (!owner) return;
  const taken = (await c.query<{ reference: string }>('SELECT reference FROM inventory_items UNION SELECT reference FROM catalog_products')).rows.map(r => r.reference);
  throw new ApiError(409, 'reference_exists', `La referencia ${reference} ya la usa «${owner.name}»${owner.archived ? ' (archivado)' : ''}. Usa otra; por ejemplo, ${nextReference(reference, taken)} está libre.`);
}
function publicProduct(row: { data: Product; active_recipe_version: number | null }): Product {
  return { ...row.data, activeRecipeVersion: row.active_recipe_version, sellable: row.data.type === 'finished' || row.active_recipe_version !== null };
}
function costAccess(actor: Actor, branch: string, action: 'cost.read' | 'cost.write') {
  requireAccess(actor, branch, action);
  if (actor.user.role !== 'owner') throw new ApiError(403, 'cost_denied', 'Costos disponibles solo para el dueño.');
}
/** Costo vigente por unidad base de cada artículo en una bodega (también lo usan las proyecciones). */
export async function warehouseCosts(db: Pool | PoolClient, warehouseId: string, after = '', limit = 101) {
  // Current cost per base unit: the newest of the owner's reconciliation and the last purchase price
  // (by effective/purchase date, then registration time); the initial inventory cost is only a fallback.
  // A purchase whose inventory entry was reversed no longer sets the cost.
  return (await db.query(`SELECT i.id AS "itemId",coalesce(latest.unit_cost,initial.unit_cost)::text AS "unitCost" FROM inventory_items i
    LEFT JOIN LATERAL (SELECT c.unit_cost FROM (
        SELECT r.unit_cost,r.effective_from AS day,r.created_at,r.id FROM inventory_cost_reconciliations r
          WHERE r.warehouse_id=$1 AND r.item_id=i.id AND r.effective_from<=CURRENT_DATE
        UNION ALL
        SELECT round(l.line_total/l.base_quantity,6),p.purchased_on,p.created_at,l.id FROM purchase_lines l JOIN purchases p ON p.id=l.purchase_id
          WHERE p.warehouse_id=$1 AND l.item_id=i.id AND p.purchased_on<=CURRENT_DATE
            AND NOT EXISTS(SELECT 1 FROM inventory_movements pm JOIN inventory_movements rv ON rv.reverses_id=pm.id WHERE pm.purchase_id=p.id AND pm.item_id=l.item_id)
      ) c ORDER BY c.day DESC,c.created_at DESC,c.id DESC LIMIT 1) latest ON true
    LEFT JOIN LATERAL (SELECT m.unit_cost FROM inventory_movements m
      WHERE m.item_id=i.id AND m.warehouse_id=$1 AND m.kind='initial' AND NOT EXISTS(SELECT 1 FROM inventory_movements reversal WHERE reversal.reverses_id=m.id)
      ORDER BY m.created_at DESC,m.id DESC LIMIT 1) initial ON true
    WHERE i.archived_at IS NULL AND i.id>$2 ORDER BY i.id LIMIT $3`, [warehouseId, after, limit])).rows as { itemId: string; unitCost: string | null }[];
}

export function registerCatalog(app: FastifyInstance, pool: Pool) {
  async function read(req: FastifyRequest, action: Action = 'data.read') {
    const q = req.query as Query; const actor = await authenticate(pool, req); requireAccess(actor, q.branchId, action);
    return { q, actor, limit: Number(q.limit ?? 50), after: q.after ?? '' };
  }
  async function warehouse(db: Pool | PoolClient, id: string, branchId: string) {
    if (!(await db.query('SELECT 1 FROM warehouses WHERE id=$1 AND branch_id=$2', [id, branchId])).rowCount) throw notFound();
  }
  async function mutate(req: FastifyRequest, action: Action, run: (c: PoolClient, actor: Actor) => Promise<object>) {
    try {
      return await transaction(pool, async c => {
        await c.query('SELECT pg_advisory_xact_lock(7301)');
        const actor = await authenticate(c, req); const body = req.body as Common;
        requireAccess(actor, body.branchId, action);
        validateNames(body);
        const fingerprint = payloadHash(req.method + req.url + canonicalJson(body));
        const old = await catalogReplay(c, body.operationId, actor.user.id, fingerprint, 'El identificador ya pertenece a otra operación.');
        if (old) return old.response;
        const response = await run(c, actor);
        await saveCatalogResult(c, body.operationId, actor.user.id, fingerprint, response);
        await audit(c, actor, 'catalog.' + req.method.toLowerCase() + '.' + req.routeOptions.url, body.reason,
          { operationId: body.operationId, result: auditSafe(response) }, body.branchId);
        return response;
      });
    } catch (e) { if (e instanceof CatalogError) throw new ApiError(400, 'catalog_invalid', e.message); throw e; }
  }
  app.get('/api/products', { schema: routeSchema('/api/products', 'get') }, async req => {
    const { q, limit, after } = await read(req);
    const rows = (await pool.query(`SELECT v.data,p.active_recipe_version FROM catalog_products p JOIN product_versions v ON v.product_id=p.id AND v.version=p.current_version
      WHERE p.archived_at IS NULL AND p.id>$1 AND (v.data->>'name' ILIKE $2 OR p.reference ILIKE $2) ORDER BY p.id LIMIT $3`, [after, '%' + (q.q ?? '') + '%', limit + 1])).rows.map(publicProduct);
    return page(rows, limit, p => p.id);
  });
  app.get('/api/products/archived', { schema: routeSchema('/api/products/archived', 'get') }, async req => {
    const { limit, after } = await read(req);
    const rows = (await pool.query(`SELECT p.id,p.reference,p.current_version AS version,p.archived_at AS "archivedAt",v.data->>'name' AS name
      FROM catalog_products p JOIN product_versions v ON v.product_id=p.id AND v.version=p.current_version
      WHERE p.archived_at IS NOT NULL AND p.id>$1 ORDER BY p.id LIMIT $2`, [after, limit + 1])).rows;
    return page(rows, limit, p => p.id);
  });
  async function saveProduct(req: FastifyRequest, edit: boolean) {
    return mutate(req, 'product.create', async c => {
      const body = req.body as Common & Product & { expectedVersion: number };
      const id = edit ? (req.params as Params).id : randomUUID();
      const old = edit ? (await c.query('SELECT * FROM catalog_products WHERE id=$1', [id])).rows[0] : null;
      if (edit && !old) throw notFound();
      if (old && old.current_version !== body.expectedVersion) throw new ApiError(409, 'version_conflict', 'El producto cambió. Recarga antes de editar.');
      if (body.tax && (Number(body.tax.rate) > 100 || body.tax.exempt && Number(body.tax.rate) !== 0)) throw new CatalogError('Revisa la tasa de impuesto y la exención.');
      const value: Product = { id, name: body.name.trim(), reference: body.reference.trim(), category: body.category.trim(), unit: body.unit,
        type: old?.kind ?? body.type, presentation: body.presentation.trim(), price: body.price, tax: body.tax,
        description: body.description, version: old ? old.current_version + 1 : 1, activeRecipeVersion: old?.active_recipe_version ?? null,
        sellable: (old?.kind ?? body.type) === 'finished' || old?.active_recipe_version != null };
      await requireFreeReference(c, 'catalog_products', value.reference, id);
      if (value.type === 'finished') await requireFreeReference(c, 'inventory_items', value.reference, id);
      if (edit) await updateProductVersion(c, value, value.reference);
      else {
        await c.query('INSERT INTO catalog_products(id,reference,kind,current_version) VALUES($1,$2,$3,1)', [id, value.reference, value.type]);
        await c.query('INSERT INTO product_versions(product_id,version,data) VALUES($1,$2,$3)', [id, value.version, JSON.stringify(value)]);
      }
      if (value.type === 'finished') {
        if (edit) await c.query('UPDATE inventory_items SET name=$2,reference=$3 WHERE id=$1', [id, value.name, value.reference]);
        else await c.query("INSERT INTO inventory_items(id,name,reference,kind,base_unit) VALUES($1,$2,$3,'finished','unit')", [id, value.name, value.reference]);
      }
      return value;
    });
  }
  app.post('/api/products', { schema: routeSchema('/api/products', 'post') }, req => saveProduct(req, false));
  app.put('/api/products/:id', { schema: routeSchema('/api/products/{id}', 'put') }, req => saveProduct(req, true));
  async function transitionProduct(req: FastifyRequest, archived: boolean) {
    return mutate(req, 'product.create', async c => {
      const body = req.body as Common & { expectedVersion: number }; const id = (req.params as Params).id;
      const product = (await c.query('SELECT id,current_version,kind,archived_at FROM catalog_products WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!product) throw notFound();
      if (product.current_version !== body.expectedVersion) throw new ApiError(409, 'version_conflict', 'El producto cambió. Recarga antes de modificar su estado.');
      if ((product.archived_at !== null) === archived) return { id, archived };
      await c.query('UPDATE catalog_products SET archived_at=$2 WHERE id=$1', [id, archived ? new Date() : null]);
      if (product.kind === 'finished') await c.query('UPDATE inventory_items SET archived_at=$2 WHERE id=$1', [id, archived ? new Date() : null]);
      return { id, archived };
    });
  }
  app.post('/api/products/:id/archive', { schema: routeSchema('/api/products/{id}/archive', 'post') }, req => transitionProduct(req, true));
  app.post('/api/products/:id/restore', { schema: routeSchema('/api/products/{id}/restore', 'post') }, req => transitionProduct(req, false));
  app.get('/api/products/:id/versions', { schema: routeSchema('/api/products/{id}/versions', 'get') }, async req => {
    const { limit, after } = await read(req);
    const rows = (await pool.query('SELECT data FROM product_versions WHERE product_id=$1 AND version>$2 ORDER BY version LIMIT $3', [(req.params as Params).id, /^\d+$/.test(after) ? after : '0', limit + 1])).rows.map(r => r.data as Product);
    return page(rows, limit, p => String(p.version));
  });
  app.get('/api/items', { schema: routeSchema('/api/items', 'get') }, async req => {
    const { limit, after } = await read(req);
    return page((await pool.query<Item>(itemSelect + ' WHERE archived_at IS NULL AND id>$1 ORDER BY id LIMIT $2', [after, limit + 1])).rows, limit, i => i.id);
  });
  app.post('/api/items', { schema: routeSchema('/api/items', 'post') }, req => mutate(req, 'inventory.manage', async c => {
    const b = req.body as Common & Item; const id = randomUUID();
    await requireFreeReference(c, 'inventory_items', b.reference.trim());
    await c.query('INSERT INTO inventory_items(id,name,reference,kind,base_unit) VALUES($1,$2,$3,$4,$5)', [id, b.name.trim(), b.reference.trim(), b.kind, b.baseUnit]);
    return (await c.query(itemSelect + ' WHERE id=$1', [id])).rows[0];
  }));
  app.get('/api/products/:id/recipes', { schema: routeSchema('/api/products/{id}/recipes', 'get') }, async req => {
    const { limit, after } = await read(req);
    const rows = (await pool.query('SELECT data FROM recipe_versions WHERE product_id=$1 AND version>$2 ORDER BY version LIMIT $3', [(req.params as Params).id, /^\d+$/.test(after) ? after : '0', limit + 1])).rows.map(r => r.data as Recipe);
    return page(rows, limit, r => String(r.version));
  });
  app.post('/api/products/:id/recipes', { schema: routeSchema('/api/products/{id}/recipes', 'post') }, req => mutate(req, 'recipe.create', async c => {
    const body = req.body as Common & Recipe & { expectedActiveVersion: number }; const productId = (req.params as Params).id;
    const product = (await c.query('SELECT * FROM catalog_products WHERE id=$1', [productId])).rows[0];
    if (!product) throw notFound(); if (product.kind !== 'prepared') throw new CatalogError('Solo los productos preparados tienen receta.');
    if (body.state === 'active' && (product.active_recipe_version ?? 0) !== body.expectedActiveVersion) throw new ApiError(409, 'recipe_conflict', 'La receta activa cambió. Recarga antes de publicar.');
    const version = Number((await c.query('SELECT coalesce(max(version),0)+1 AS v FROM recipe_versions WHERE product_id=$1', [productId])).rows[0].v);
    const ids = [...body.lines, ...body.options.map(o => o.line)].map(l => l.itemId);
    const items = new Map((await c.query<Item>(itemSelect + ' WHERE id=ANY($1::text[])', [ids])).rows.map(i => [i.id, i]));
    const recipe = freezeRecipe({ id: randomUUID(), productId, version, name: body.name.trim(), instructions: body.instructions, state: body.state, lines: body.lines, options: body.options }, items);
    await c.query('INSERT INTO recipe_versions(id,product_id,version,data) VALUES($1,$2,$3,$4)', [recipe.id, productId, version, JSON.stringify(recipe)]);
    if (recipe.state === 'active') await c.query('UPDATE catalog_products SET active_recipe_version=$2 WHERE id=$1', [productId, version]);
    return recipe;
  }));
  app.get('/api/warehouses/:id/stock', { schema: routeSchema('/api/warehouses/{id}/stock', 'get') }, async req => {
    const { q, limit, after } = await read(req); const id = (req.params as Params).id; await warehouse(pool, id, q.branchId);
    const rows = (await pool.query(`SELECT i.id AS "itemId",i.name,i.reference,i.base_unit AS "baseUnit",coalesce(s.quantity,0)::text AS quantity,
      coalesce(m.minimum,0)::text AS minimum, (m.minimum IS NOT NULL AND coalesce(s.quantity,0)<=m.minimum) AS low,
      EXISTS(SELECT 1 FROM inventory_movements im WHERE im.warehouse_id=$1 AND im.item_id=i.id AND im.kind='initial'
        AND NOT EXISTS(SELECT 1 FROM inventory_movements r WHERE r.reverses_id=im.id)) AS "initialActive" FROM inventory_items i
      LEFT JOIN inventory_balances s ON s.item_id=i.id AND s.warehouse_id=$1
      LEFT JOIN inventory_minimums m ON m.item_id=i.id AND m.warehouse_id=$1 WHERE i.archived_at IS NULL AND i.id>$2 ORDER BY i.id LIMIT $3`, [id, after, limit + 1])).rows;
    return page(rows, limit, r => r.itemId);
  });
  app.get('/api/warehouses/:id/movements', { schema: routeSchema('/api/warehouses/{id}/movements', 'get') }, async req => {
    const { q, limit, after } = await read(req); const id = (req.params as Params).id; await warehouse(pool, id, q.branchId);
    if (q.order === 'recent') {
      // Newest first, keyset cursor "<created_at in µs>_<id>" so large histories load one page at a time.
      const [micros, beforeId] = q.before ? [q.before.slice(0, q.before.indexOf('_')), q.before.slice(q.before.indexOf('_') + 1)] : [null, null];
      const rows = (await pool.query(`SELECT m.*,EXISTS(SELECT 1 FROM inventory_movements r WHERE r.reverses_id=m.id) AS reversed,
          (extract(epoch FROM m."createdAt") * 1000000)::bigint::text AS cursor_micros
        FROM (${movementSelect} WHERE warehouse_id=$1 AND ($2::bigint IS NULL OR (created_at,id) < (to_timestamp(0) + $2::bigint * interval '1 microsecond',$3::text))
          AND ($5::text IS NULL OR item_id=$5) ORDER BY created_at DESC,id DESC LIMIT $4) m ORDER BY m."createdAt" DESC,m.id DESC`, [id, micros, beforeId, limit + 1, q.itemId ?? null])).rows;
      const items = rows.slice(0, limit).map(({ cursor_micros: _, ...row }) => row);
      return { items, nextCursor: rows.length > limit ? `${rows[limit - 1].cursor_micros}_${rows[limit - 1].id}` : null };
    }
    return page((await pool.query(movementSelect + ' WHERE warehouse_id=$1 AND id>$2 ORDER BY id LIMIT $3', [id, after, limit + 1])).rows, limit, r => r.id);
  });
  app.post('/api/warehouses/:id/initial', { schema: routeSchema('/api/warehouses/{id}/initial', 'post') }, req => mutate(req, 'inventory.manage', async (c, actor) => {
    const b = req.body as Common & { itemId: string; quantity: string; unit: string; conversion: { factor: string; source: string } | null; unitCost: string | null };
    const warehouseId = (req.params as Params).id; await warehouse(c, warehouseId, b.branchId);
    if (b.unitCost !== null) costAccess(actor, b.branchId, 'cost.write');
    const item = (await c.query<Item>(itemSelect + ' WHERE id=$1', [b.itemId])).rows[0]; if (!item) throw notFound();
    if ((await c.query(`SELECT 1 FROM inventory_movements m WHERE item_id=$1 AND warehouse_id=$2 AND kind IN ('initial','import_initial')
      AND NOT EXISTS(SELECT 1 FROM inventory_movements r WHERE r.reverses_id=m.id)`, [b.itemId, warehouseId])).rowCount) throw new ApiError(409, 'initial_exists', 'Ya existe un inicial vigente. Revierte el anterior para corregirlo.');
    const quantity = toBase(b.quantity, b.unit, item.baseUnit, b.conversion); const id = randomUUID();
    await c.query(`INSERT INTO inventory_movements(id,item_id,warehouse_id,kind,quantity,unit_cost,reason,entry) VALUES($1,$2,$3,'initial',$4,$5,$6,$7)`, [id, item.id, warehouseId, quantity, b.unitCost, b.reason, JSON.stringify({ quantity: b.quantity, unit: b.unit, conversion: b.conversion })]);
    return (await c.query(movementSelect + ' WHERE id=$1', [id])).rows[0];
  }));
  app.post('/api/warehouses/:id/reversals', { schema: routeSchema('/api/warehouses/{id}/reversals', 'post') }, req => mutate(req, 'inventory.manage', async (c, actor) => {
    requireSupervisor(actor); const b = req.body as Common & { movementId: string }; const warehouseId = (req.params as Params).id; await warehouse(c, warehouseId, b.branchId);
    const old = (await c.query("SELECT * FROM inventory_movements WHERE id=$1 AND warehouse_id=$2 AND kind IN ('initial','import_initial')", [b.movementId, warehouseId])).rows[0]; if (!old) throw notFound();
    if ((await c.query('SELECT 1 FROM inventory_movements WHERE reverses_id=$1', [old.id])).rowCount) throw new ApiError(409, 'already_reversed', 'El movimiento ya fue revertido.');
    const id = randomUUID();
    await c.query(`INSERT INTO inventory_movements(id,item_id,warehouse_id,kind,quantity,reverses_id,reason) VALUES($1,$2,$3,'reversal',-$4::numeric,$5,$6)`, [id, old.item_id, warehouseId, old.quantity, old.id, b.reason]);
    return (await c.query(movementSelect + ' WHERE id=$1', [id])).rows[0];
  }));
  app.put('/api/warehouses/:id/minimum', { schema: routeSchema('/api/warehouses/{id}/minimum', 'put') }, req => mutate(req, 'inventory.manage', async c => {
    const b = req.body as Common & { itemId: string; minimum: string }; const warehouseId = (req.params as Params).id; await warehouse(c, warehouseId, b.branchId);
    await c.query('INSERT INTO inventory_minimums(warehouse_id,item_id,minimum) VALUES($1,$2,$3) ON CONFLICT(warehouse_id,item_id) DO UPDATE SET minimum=$3', [warehouseId, b.itemId, b.minimum]);
    return { ok: true };
  }));
  // REQ-003-02 / AC-003-09. Purchases are intentionally online-only and do not
  // calculate average cost: DEC-005 remains unresolved.
  app.get('/api/suppliers', async req => {
    const { q, limit, after } = await read(req, 'purchase.read');
    const rows = (await pool.query(`SELECT id,data,created_at AS "createdAt" FROM suppliers
      WHERE branch_id=$1 AND id>$2 AND data->>'name' ILIKE $3 ORDER BY id LIMIT $4`, [q.branchId, after, '%' + (q.q ?? '') + '%', limit + 1])).rows
      .map(r => ({ id: r.id, ...r.data, createdAt: r.createdAt }));
    return page(rows, limit, r => r.id);
  });
  app.post('/api/suppliers', async req => mutate(req, 'purchase.write', c => createSupplier(c, req.body as SupplierInput)));
  app.get('/api/purchases', async req => {
    const { q, limit, after } = await read(req, 'purchase.read');
    const rows = (await pool.query(`SELECT p.id,p.warehouse_id AS "warehouseId",p.supplier_id AS "supplierId",s.data->>'name' AS "supplierName",
      p.paid_amount::text AS "paidAmount",p.payment_method AS "paymentMethod",p.purchased_on::text AS "purchasedOn",p.created_at AS "createdAt",p.data,
      CASE WHEN v.id IS NULL THEN NULL ELSE jsonb_build_object('reason',v.reason,'voidedAt',v.created_at,'actorName',u.name) END AS voided,
      CASE WHEN v.id IS NULL THEN NULL ELSE (SELECT m.id FROM pos_cash_movements m WHERE m.id=coalesce(p.data->>'cashMovementId',p.data->>'recordedCashMovementId')
        AND ${reusableCashOutflowSql('m')}) END AS "reusableCashMovementId"
      FROM purchases p JOIN suppliers s ON s.id=p.supplier_id
      LEFT JOIN purchase_voids v ON v.purchase_id=p.id LEFT JOIN app_users u ON u.id=v.actor_id
      WHERE p.branch_id=$1 AND p.id>$2
        AND p.data->>'paymentStatus' IS DISTINCT FROM 'pending' ORDER BY p.id LIMIT $3`, [q.branchId, after, limit + 1])).rows
      .map(r => ({ ...r, ...r.data }));
    return page(rows, limit, r => r.id);
  });
  app.post('/api/purchases', async req => mutate(req, 'purchase.write', (c, actor) => createCatalogPurchase(c, actor, req.body as CatalogPurchase)));
  // Turnos abiertos de la sucursal para pagar una compra con el efectivo de la caja.
  app.get('/api/purchases/cash-shifts', async req => {
    const { q, actor } = await read(req, 'purchase.write'); requireAccess(actor, q.branchId, 'cash.movement');
    return { items: await openCashShifts(pool, q.branchId) };
  });
  app.post('/api/purchases/:id/void', async req => mutate(req, 'purchase.write', (c, actor) =>
    (requireSupervisor(actor), voidPurchase(c, actor.user.id, { ...(req.body as Common), purchaseId: (req.params as Params).id }))));
  app.get('/api/transfers', async req => {
    const { q, limit, after } = await read(req, 'inventory.manage');
    const rows = (await pool.query(`SELECT t.id,t.source_warehouse_id AS "sourceWarehouseId",t.target_warehouse_id AS "targetWarehouseId",t.data,t.created_at AS "createdAt",
      exists(SELECT 1 FROM inventory_transfer_events e WHERE e.transfer_id=t.id AND e.kind='dispatch') AS dispatched,
      coalesce((SELECT sum(l.base_quantity) FROM inventory_transfer_lines l WHERE l.transfer_id=t.id),0)::text AS "requestedQuantity",
      coalesce((SELECT sum(el.base_quantity) FROM inventory_transfer_event_lines el JOIN inventory_transfer_events e ON e.id=el.event_id WHERE e.transfer_id=t.id AND e.kind='receipt'),0)::text AS "receivedQuantity"
      FROM inventory_transfers t JOIN warehouses s ON s.id=t.source_warehouse_id WHERE s.branch_id=$1 AND t.id>$2 ORDER BY t.id LIMIT $3`, [q.branchId, after, limit + 1])).rows;
    return page(rows, limit, r => r.id);
  });
  app.get('/api/transfers/:id', async req => {
    const { q, actor } = await read(req, 'inventory.manage'); const id = (req.params as Params).id;
    const transfer = (await pool.query(`SELECT t.id,t.source_warehouse_id AS "sourceWarehouseId",t.target_warehouse_id AS "targetWarehouseId",t.created_at AS "createdAt",t.data,
      exists(SELECT 1 FROM inventory_transfer_events e WHERE e.transfer_id=t.id AND e.kind='dispatch') AS dispatched
      FROM inventory_transfers t JOIN warehouses s ON s.id=t.source_warehouse_id WHERE t.id=$1 AND s.branch_id=$2`, [id, q.branchId])).rows[0]; if (!transfer) throw notFound();
    const target = (await pool.query<{ branch_id: string }>('SELECT branch_id FROM warehouses WHERE id=$1', [transfer.targetWarehouseId])).rows[0]; if (!target) throw notFound(); requireAccess(actor, target.branch_id, 'inventory.manage');
    const lines = (await pool.query(`SELECT l.id,l.item_id AS "itemId",l.base_quantity::text AS "baseQuantity",l.entry,
      coalesce((SELECT sum(el.base_quantity) FROM inventory_transfer_event_lines el JOIN inventory_transfer_events e ON e.id=el.event_id WHERE el.line_id=l.id AND e.kind='receipt'),0)::text AS "receivedQuantity"
      FROM inventory_transfer_lines l WHERE l.transfer_id=$1 ORDER BY l.id`, [id])).rows;
    return { ...transfer, lines };
  });
  app.post('/api/transfers', async req => mutate(req, 'inventory.manage', async (c, actor) => {
    const b = req.body as Common & { sourceWarehouseId: string; targetWarehouseId: string; lines: { itemId: string; quantity: string; unit: string; conversion: { factor: string; source: string } | null }[] };
    if (!Array.isArray(b.lines) || !b.lines.length || b.lines.length > 100 || new Set(b.lines.map(l => l.itemId)).size !== b.lines.length) throw new CatalogError('Incluye artículos distintos para el traslado.');
    await warehouse(c, b.sourceWarehouseId, b.branchId);
    const target = (await c.query<{ branch_id: string }>('SELECT branch_id FROM warehouses WHERE id=$1', [b.targetWarehouseId])).rows[0]; if (!target) throw notFound();
    requireAccess(actor, target.branch_id, 'inventory.manage');
    if (b.sourceWarehouseId === b.targetWarehouseId) throw new CatalogError('El origen y destino del traslado deben ser distintos.');
    const items = new Map((await c.query<Item>(itemSelect + ' WHERE id=ANY($1::text[])', [b.lines.map(l => l.itemId)])).rows.map(i => [i.id, i]));
    const lines = b.lines.map(line => { const item = items.get(line.itemId); if (!item) throw new CatalogError('Selecciona un artículo de inventario.'); const baseQuantity = toBase(line.quantity, line.unit, item.baseUnit, line.conversion); if (decimal(baseQuantity) <= 0n) throw new CatalogError('La cantidad debe ser mayor que cero.'); return { ...line, baseQuantity }; });
    const id = randomUUID(); await c.query('INSERT INTO inventory_transfers(id,source_warehouse_id,target_warehouse_id,actor_id,data) VALUES($1,$2,$3,$4,$5)', [id, b.sourceWarehouseId, b.targetWarehouseId, actor.user.id, JSON.stringify({ reason: b.reason })]);
    const persisted = lines.map(line => ({ ...line, id: randomUUID() }));
    for (const line of persisted) await c.query('INSERT INTO inventory_transfer_lines(id,transfer_id,item_id,base_quantity,entry) VALUES($1,$2,$3,$4,$5)', [line.id, id, line.itemId, line.baseQuantity, JSON.stringify({ quantity: line.quantity, unit: line.unit, conversion: line.conversion })]);
    return { id, sourceWarehouseId: b.sourceWarehouseId, targetWarehouseId: b.targetWarehouseId, lines: persisted.map(({ id, itemId, quantity, unit, baseQuantity }) => ({ id, itemId, quantity, unit, baseQuantity })), state: 'draft' };
  }));
  app.post('/api/transfers/:id/dispatch', async req => mutate(req, 'inventory.manage', async (c, actor) => {
    const b = req.body as Common; const transfer = (await c.query(`SELECT t.*,s.branch_id AS source_branch FROM inventory_transfers t JOIN warehouses s ON s.id=t.source_warehouse_id WHERE t.id=$1`, [(req.params as Params).id])).rows[0]; if (!transfer) throw notFound();
    requireAccess(actor, transfer.source_branch, 'inventory.manage'); if ((await c.query("SELECT 1 FROM inventory_transfer_events WHERE transfer_id=$1 AND kind='dispatch'", [transfer.id])).rowCount) throw new ApiError(409, 'already_dispatched', 'El traslado ya fue despachado.');
    const lines = (await c.query('SELECT * FROM inventory_transfer_lines WHERE transfer_id=$1 ORDER BY id', [transfer.id])).rows; const eventId = randomUUID();
    await c.query("INSERT INTO inventory_transfer_events(id,transfer_id,kind,actor_id) VALUES($1,$2,'dispatch',$3)", [eventId, transfer.id, actor.user.id]);
    for (const line of lines) { await c.query('INSERT INTO inventory_transfer_event_lines(event_id,line_id,base_quantity) VALUES($1,$2,$3)', [eventId, line.id, line.base_quantity]); await c.query(`INSERT INTO inventory_movements(id,item_id,warehouse_id,kind,quantity,transfer_event_id,reason,entry) VALUES($1,$2,$3,'transfer_dispatch',-$4::numeric,$5,$6,$7)`, [randomUUID(), line.item_id, transfer.source_warehouse_id, line.base_quantity, eventId, b.reason, JSON.stringify({ transferId: transfer.id, lineId: line.id })]); }
    return { id: transfer.id, state: 'dispatched', eventId };
  }));
  app.post('/api/transfers/:id/receive', async req => mutate(req, 'inventory.manage', async (c, actor) => {
    const b = req.body as Common & { lines: { lineId: string; quantity: string }[] }; const transfer = (await c.query(`SELECT t.*,d.branch_id AS target_branch FROM inventory_transfers t JOIN warehouses d ON d.id=t.target_warehouse_id WHERE t.id=$1`, [(req.params as Params).id])).rows[0]; if (!transfer) throw notFound();
    requireAccess(actor, transfer.target_branch, 'inventory.manage'); if (!(await c.query("SELECT 1 FROM inventory_transfer_events WHERE transfer_id=$1 AND kind='dispatch'", [transfer.id])).rowCount) throw new ApiError(409, 'not_dispatched', 'Despacha el traslado antes de recibirlo.');
    if (!Array.isArray(b.lines) || !b.lines.length || new Set(b.lines.map(l => l.lineId)).size !== b.lines.length) throw new CatalogError('Incluye las cantidades recibidas por línea.');
    const expected = new Map((await c.query('SELECT id,item_id,base_quantity FROM inventory_transfer_lines WHERE transfer_id=$1', [transfer.id])).rows.map(r => [r.id, r]));
    const prior = await c.query(`SELECT el.line_id,coalesce(sum(el.base_quantity),0)::text AS quantity FROM inventory_transfer_event_lines el JOIN inventory_transfer_events e ON e.id=el.event_id WHERE e.transfer_id=$1 AND e.kind='receipt' GROUP BY el.line_id`, [transfer.id]); const received = new Map(prior.rows.map(r => [r.line_id, decimal(r.quantity)]));
    const lines = b.lines.map(line => { const original = expected.get(line.lineId); if (!original || decimal(line.quantity) <= 0n) throw new CatalogError('La línea o cantidad recibida no es válida.'); if ((received.get(line.lineId) ?? 0n) + decimal(line.quantity) > decimal(original.base_quantity)) throw new CatalogError('La recepción excede lo despachado.'); return { ...line, original }; });
    const eventId = randomUUID(); await c.query("INSERT INTO inventory_transfer_events(id,transfer_id,kind,actor_id) VALUES($1,$2,'receipt',$3)", [eventId, transfer.id, actor.user.id]);
    for (const line of lines) { await c.query('INSERT INTO inventory_transfer_event_lines(event_id,line_id,base_quantity) VALUES($1,$2,$3)', [eventId, line.lineId, line.quantity]); await c.query(`INSERT INTO inventory_movements(id,item_id,warehouse_id,kind,quantity,transfer_event_id,reason,entry) VALUES($1,$2,$3,'transfer_receipt',$4,$5,$6,$7)`, [randomUUID(), line.original.item_id, transfer.target_warehouse_id, line.quantity, eventId, b.reason, JSON.stringify({ transferId: transfer.id, lineId: line.lineId })]); }
    return { id: transfer.id, state: 'dispatched', eventId, received: lines.map(l => ({ lineId: l.lineId, quantity: l.quantity })) };
  }));
  app.post('/api/warehouses/:id/counts', async req => mutate(req, 'inventory.manage', async (c, actor) => {
    const b = req.body as Common & { lines: { itemId: string; quantity: string; unit: string; conversion: { factor: string; source: string } | null }[] };
    const warehouseId = (req.params as Params).id; await warehouse(c, warehouseId, b.branchId);
    if (!Array.isArray(b.lines) || !b.lines.length || b.lines.length > 500 || new Set(b.lines.map(l => l.itemId)).size !== b.lines.length) throw new CatalogError('Incluye artículos distintos para el conteo.');
    const items = new Map((await c.query<Item>(itemSelect + ' WHERE id=ANY($1::text[])', [b.lines.map(l => l.itemId)])).rows.map(i => [i.id, i]));
    const stock = new Map((await c.query<{ item_id: string; quantity: string }>('SELECT item_id,quantity::text AS quantity FROM inventory_balances WHERE warehouse_id=$1 AND item_id=ANY($2::text[])', [warehouseId, b.lines.map(l => l.itemId)])).rows.map(r => [r.item_id, r.quantity]));
    const lines = b.lines.map(line => { const item = items.get(line.itemId); if (!item) throw notFound(); const actualQuantity = toBase(line.quantity, line.unit, item.baseUnit, line.conversion); if (decimal(actualQuantity) < 0n) throw new CatalogError('La cantidad contada no puede ser negativa.'); const expectedQuantity = stock.get(item.id) ?? '0'; const differenceAtomic = decimal(actualQuantity) - signedDecimal(expectedQuantity); return { ...line, expectedQuantity, actualQuantity, differenceAtomic, difference: formatted(differenceAtomic) }; });
    const id = randomUUID(); await c.query('INSERT INTO inventory_counts(id,warehouse_id,actor_id,data) VALUES($1,$2,$3,$4)', [id, warehouseId, actor.user.id, JSON.stringify({ reason: b.reason })]);
    for (const line of lines) { const lineId = randomUUID(); await c.query('INSERT INTO inventory_count_lines(id,count_id,item_id,expected_quantity,actual_quantity,difference,entry) VALUES($1,$2,$3,$4,$5,$6,$7)', [lineId, id, line.itemId, line.expectedQuantity, line.actualQuantity, line.difference, JSON.stringify({ quantity: line.quantity, unit: line.unit, conversion: line.conversion })]); if (line.differenceAtomic !== 0n) await c.query(`INSERT INTO inventory_movements(id,item_id,warehouse_id,kind,quantity,count_id,reason,entry) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [randomUUID(), line.itemId, warehouseId, line.differenceAtomic > 0n ? 'adjustment_in' : 'adjustment_out', line.difference, id, b.reason, JSON.stringify({ countId: id, lineId })]); }
    return { id, warehouseId, lines: lines.map(({ itemId, expectedQuantity, actualQuantity, difference }) => ({ itemId, expectedQuantity, actualQuantity, difference })) };
  }));
  app.post('/api/warehouses/:id/internal-consumptions', async req => mutate(req, 'inventory.manage', async (c, actor) => {
    const b = req.body as Common & { lines: { itemId: string; quantity: string; unit: string; conversion: { factor: string; source: string } | null }[] }; const warehouseId = (req.params as Params).id; await warehouse(c, warehouseId, b.branchId);
    if (!Array.isArray(b.lines) || !b.lines.length || b.lines.length > 100 || new Set(b.lines.map(l => l.itemId)).size !== b.lines.length) throw new CatalogError('Incluye artículos distintos para el consumo interno.');
    const items = new Map((await c.query<Item>(itemSelect + ' WHERE id=ANY($1::text[])', [b.lines.map(l => l.itemId)])).rows.map(i => [i.id, i]));
    const lines = b.lines.map(line => { const item = items.get(line.itemId); if (!item) throw new CatalogError('Selecciona un artículo de inventario.'); const baseQuantity = toBase(line.quantity, line.unit, item.baseUnit, line.conversion); if (decimal(baseQuantity) <= 0n) throw new CatalogError('La cantidad debe ser mayor que cero.'); return { ...line, baseQuantity }; });
    const id = randomUUID(); await c.query('INSERT INTO inventory_internal_consumptions(id,warehouse_id,actor_id,data) VALUES($1,$2,$3,$4)', [id, warehouseId, actor.user.id, JSON.stringify({ reason: b.reason })]);
    for (const line of lines) { const lineId = randomUUID(); await c.query('INSERT INTO inventory_internal_consumption_lines(id,consumption_id,item_id,base_quantity,entry) VALUES($1,$2,$3,$4,$5)', [lineId, id, line.itemId, line.baseQuantity, JSON.stringify({ quantity: line.quantity, unit: line.unit, conversion: line.conversion })]); await c.query(`INSERT INTO inventory_movements(id,item_id,warehouse_id,kind,quantity,internal_consumption_id,reason,entry) VALUES($1,$2,$3,'internal_consumption',-$4::numeric,$5,$6,$7)`, [randomUUID(), line.itemId, warehouseId, line.baseQuantity, id, b.reason, JSON.stringify({ consumptionId: id, lineId })]); }
    return { id, warehouseId, lines: lines.map(({ itemId, baseQuantity }) => ({ itemId, baseQuantity })) };
  }));
  const costs = (warehouseId: string, after = '', limit = 101) => warehouseCosts(pool, warehouseId, after, limit);
  app.get('/api/warehouses/:id/costs', { schema: routeSchema('/api/warehouses/{id}/costs', 'get') }, async req => {
    const { q, actor, after, limit } = await read(req); costAccess(actor, q.branchId, 'cost.read'); const id = (req.params as Params).id;
    await warehouse(pool, id, q.branchId); return page(await costs(id, after, limit + 1), limit, r => r.itemId);
  });
  app.get('/api/warehouses/:id/cost-reconciliations', { schema: routeSchema('/api/warehouses/{id}/cost-reconciliations', 'get') }, async req => {
    const { q, actor, after, limit } = await read(req); costAccess(actor, q.branchId, 'cost.read'); const id = (req.params as Params).id;
    await warehouse(pool, id, q.branchId);
    const rows = (await pool.query(costReconciliationSelect + ' WHERE warehouse_id=$1 AND id>$2 ORDER BY id LIMIT $3', [id, after, limit + 1])).rows;
    return page(rows, limit, r => r.id);
  });
  app.post('/api/warehouses/:id/cost-reconciliations', { schema: routeSchema('/api/warehouses/{id}/cost-reconciliations', 'post') }, req => mutate(req, 'cost.write', async (c, actor) => {
    const b = req.body as Common & { itemId: string; unitCost: string; effectiveFrom: string }; const warehouseId = (req.params as Params).id;
    costAccess(actor, b.branchId, 'cost.write'); await warehouse(c, warehouseId, b.branchId); decimal(b.unitCost);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.effectiveFrom ?? '')) throw new CatalogError('La fecha efectiva no es válida.');
    if (!(await c.query('SELECT 1 FROM inventory_items WHERE id=$1 AND archived_at IS NULL', [b.itemId])).rowCount) throw notFound();
    const id = randomUUID();
    await c.query('INSERT INTO inventory_cost_reconciliations(id,warehouse_id,item_id,actor_id,unit_cost,effective_from,reason) VALUES($1,$2,$3,$4,$5,$6,$7)', [id, warehouseId, b.itemId, actor.user.id, b.unitCost, b.effectiveFrom, b.reason]);
    return (await c.query(costReconciliationSelect + ' WHERE id=$1', [id])).rows[0];
  }));
  app.get('/api/warehouses/:id/recipe-cost/:productId', { schema: routeSchema('/api/warehouses/{id}/recipe-cost/{productId}', 'get') }, async req => {
    const { q, actor } = await read(req); costAccess(actor, q.branchId, 'cost.read'); const { id, productId } = req.params as Params;
    await warehouse(pool, id, q.branchId);
    const recipe = (await pool.query('SELECT r.data FROM recipe_versions r JOIN catalog_products p ON p.id=r.product_id AND p.active_recipe_version=r.version WHERE p.id=$1', [productId])).rows[0]?.data as Recipe | undefined;
    if (!recipe) throw notFound();
    const rows = await costs(id, '', 10000);
    try { return { cost: recipeCost(recipe, new Map(rows.map(r => [r.itemId, r.unitCost]))), recipeVersion: recipe.version }; }
    catch (e) { if (e instanceof CatalogError) return { cost: null, recipeVersion: recipe.version }; throw e; }
  });
}
