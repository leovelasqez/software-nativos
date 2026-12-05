import { insertCatalogRows } from './catalog-import-store.ts';
import { randomBytes, randomUUID } from 'node:crypto';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import type { Action } from '../contracts.ts';
import agentContract from '../../contracts/agent-api-v1.json' with { type: 'json' };
import importSchema from '../../contracts/agent-import-v1.schema.json' with { type: 'json' };
import { CatalogError, decimal, formatted, freezeRecipe, toBase } from '../catalog.ts';
import type { Item, Product, Recipe, RecipeLine, RecipeOption } from '../catalog.ts';
import { audit, publicUser, transaction } from './db.ts';
import { catalogReplay, saveCatalogResult, updateProductVersion } from './catalog-operations.ts';
import { checkInvoicePurchase, createSupplier, insertPurchase } from './purchase-operations.ts';
import type { InvoicePurchase } from './purchase-operations.ts';
import type { Actor, UserRow } from './db.ts';
import { ApiError, authenticate, authenticateAgent, hashPassword, notFound, requireAccess, requireAdmin, tokenHash } from './security.ts';
import { payloadHash } from '../pos-crypto.ts';
import { canonicalJson } from './canonical-json.ts';
import { purchaseConfirmSchema, purchasePreviewSchema, registerAgentMcp } from './agent-mcp.ts';

const permittedActions = new Set<Action>(['data.read', 'product.create', 'recipe.create', 'purchase.read', 'purchase.write', 'inventory.manage', 'product.price.write']);
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const purchaseBodyLimit = 256 * 1024;
const { AgentAccess: accessSchema, ProductPriceChange: priceChangeSchema, SupplierCreate: supplierCreateSchema } = agentContract.components.schemas;
type AgentAccess = { branchIds: string[]; actions: Action[]; reason: string };
type AgentInput = AgentAccess & { name: string };
type PriceChange = { branchId: string; operationId: string; productId: string; expectedVersion: number; price: string; reason: string };
type AgentSupplier = { branchId: string; operationId: string; name: string; nit: string; phone?: string };
type Query = { branchId?: string; after?: string; limit?: string; q?: string };
type ImportRow = { row: number; kind: 'initial' | 'entry' | 'adjustment_in' | 'adjustment_out'; itemId: string; warehouseId: string; quantity: string; unit: string; reason: string };
type InventoryImport = { kind: 'inventory'; operationId: string; branchId: string; reason: string; previewFingerprint?: string; rows: ImportRow[] };
type CatalogRow = { row: number; product: Omit<Product, 'id' | 'version' | 'activeRecipeVersion' | 'sellable'>; recipe: { name: string; instructions: string; lines: RecipeLine[]; options: RecipeOption[] } | null };
type CatalogImport = { kind: 'catalog'; operationId: string; branchId: string; reason: string; previewFingerprint?: string; rows: CatalogRow[] };
const importValidator = new Ajv2020({ strict: true, allErrors: true }).compile(importSchema);

function queryLimit(value: string | undefined) { const limit = Number(value ?? '50'); return Number.isInteger(limit) && limit >= 1 && limit <= 100 ? limit : null; }
function importFingerprint(value: { previewFingerprint?: string }) { const { previewFingerprint: _previewFingerprint, ...body } = value; return payloadHash(canonicalJson(body)); }
function purchaseFingerprint(actor: Actor, input: InvoicePurchase) {
  return payloadHash('agent.purchase:' + actor.user.id + ':' + canonicalJson(input));
}
async function agentRead(pool: Pool, request: Parameters<typeof authenticateAgent>[1],
  { compositeCursor = false, action = 'data.read' }: { compositeCursor?: boolean; action?: Action } = {}) {
  const query = request.query as Query; const limit = queryLimit(query.limit);
  const cursorParts = typeof query.after === 'string' ? query.after.split(':') : [];
  const validCursor = query.after === undefined || (cursorParts.length === (compositeCursor ? 2 : 1) && cursorParts.every(part => idPattern.test(part)));
  if (!limit || !query.branchId || !idPattern.test(query.branchId) || !validCursor || (query.q !== undefined && (typeof query.q !== 'string' || query.q.length > 100))) throw new ApiError(400, 'invalid_query', 'Revisa sucursal, cursor y límite.');
  const actor = await authenticateAgent(pool, request); requireAccess(actor, query.branchId, action);
  return { actor, query, limit };
}

async function validateCatalogImport(db: Pool | PoolClient, actor: Actor, value: unknown) {
  const errors: { row: number; field: string; code: string; message: string }[] = [];
  if (!importValidator(value) || !value || typeof value !== 'object' || (value as { kind?: unknown }).kind !== 'catalog') return { errors: [{ row: 0, field: 'body', code: 'invalid_schema', message: 'El lote no cumple el contrato de importación.' }], rows: [] as { row: number; product: Product; recipe: Recipe | null }[] };
  const input = value as CatalogImport; requireAccess(actor, input.branchId, 'product.create');
  if (input.rows.some(row => row.product.type === 'prepared')) requireAccess(actor, input.branchId, 'recipe.create');
  if (new Set(input.rows.map(row => row.row)).size !== input.rows.length) errors.push({ row: 0, field: 'row', code: 'duplicate_row', message: 'Cada número de fila debe ser único.' });
  const references = input.rows.map(row => row.product.reference.trim().toLowerCase());
  if (new Set(references).size !== references.length) errors.push({ row: 0, field: 'product.reference', code: 'duplicate_reference', message: 'El lote repite una referencia.' });
  const existing = new Set((await db.query('SELECT lower(reference) AS reference FROM catalog_products WHERE lower(reference)=ANY($1::text[])', [references])).rows.map(row => row.reference as string));
  const itemIds = [...new Set(input.rows.flatMap(row => row.recipe ? [...row.recipe.lines, ...row.recipe.options.map(option => option.line)].map(line => line.itemId) : []))];
  const items = new Map((await db.query<Item>('SELECT id,name,reference,kind,base_unit AS "baseUnit" FROM inventory_items WHERE id=ANY($1::text[])', [itemIds])).rows.map(item => [item.id, item]));
  const rows: { row: number; product: Product; recipe: Recipe | null }[] = [];
  for (const row of input.rows) {
    const product = row.product;
    if (existing.has(product.reference.trim().toLowerCase())) { errors.push({ row: row.row, field: 'product.reference', code: 'reference_exists', message: 'La referencia ya existe.' }); continue; }
    if (product.tax && (decimal(product.tax.rate) > decimal('100') || (product.tax.exempt && decimal(product.tax.rate) !== 0n))) { errors.push({ row: row.row, field: 'product.tax', code: 'invalid_tax', message: 'La tasa y exención no son consistentes.' }); continue; }
    const id = randomUUID(); const saved: Product = { ...product, id, name: product.name.trim(), reference: product.reference.trim(), category: product.category.trim(), presentation: product.presentation.trim(), description: product.description.trim(), unit: 'unit', version: 1, activeRecipeVersion: product.type === 'prepared' ? 1 : null, sellable: true };
    if (product.type === 'finished' && row.recipe !== null) { errors.push({ row: row.row, field: 'recipe', code: 'unexpected_recipe', message: 'Un producto terminado no lleva receta.' }); continue; }
    if (product.type === 'prepared' && row.recipe === null) { errors.push({ row: row.row, field: 'recipe', code: 'missing_recipe', message: 'Un producto preparado requiere receta activa.' }); continue; }
    try {
      const recipe = row.recipe === null ? null : freezeRecipe({ id: randomUUID(), productId: id, version: 1, name: row.recipe.name.trim(), instructions: row.recipe.instructions.trim(), state: 'active', lines: row.recipe.lines, options: row.recipe.options }, items);
      rows.push({ row: row.row, product: saved, recipe });
    } catch (error) { errors.push({ row: row.row, field: 'recipe', code: 'invalid_recipe', message: (error as Error).message }); }
  }
  return { errors, rows, input };
}
async function validateInventoryImport(db: Pool | PoolClient, actor: Actor, value: unknown) {
  const errors: { row: number; field: string; code: string; message: string }[] = [];
  if (!importValidator(value) || !value || typeof value !== 'object' || (value as { kind?: unknown }).kind !== 'inventory') return { errors: [{ row: 0, field: 'body', code: 'invalid_schema', message: 'El lote no cumple el contrato de importación.' }], rows: [] as (ImportRow & { baseQuantity: string })[] };
  const input = value as InventoryImport; requireAccess(actor, input.branchId, 'inventory.manage');
  if (new Set(input.rows.map(row => row.row)).size !== input.rows.length) errors.push({ row: 0, field: 'row', code: 'duplicate_row', message: 'Cada número de fila debe ser único.' });
  const itemIds = [...new Set(input.rows.map(row => row.itemId))]; const warehouseIds = [...new Set(input.rows.map(row => row.warehouseId))];
  const items = new Map((await db.query<Item>('SELECT id,name,reference,kind,base_unit AS "baseUnit" FROM inventory_items WHERE id=ANY($1::text[])', [itemIds])).rows.map(item => [item.id, item]));
  const warehouses = new Set((await db.query('SELECT id FROM warehouses WHERE branch_id=$1 AND id=ANY($2::text[])', [input.branchId, warehouseIds])).rows.map(row => row.id as string));
  const importedInitials = new Set<string>(); const rows: (ImportRow & { baseQuantity: string })[] = [];
  for (const row of input.rows) {
    const item = items.get(row.itemId); if (!item) { errors.push({ row: row.row, field: 'itemId', code: 'unknown_item', message: 'El artículo no existe.' }); continue; }
    if (!warehouses.has(row.warehouseId)) { errors.push({ row: row.row, field: 'warehouseId', code: 'branch_denied', message: 'La bodega no pertenece a la sucursal.' }); continue; }
    if (decimal(row.quantity) <= 0n) { errors.push({ row: row.row, field: 'quantity', code: 'invalid_quantity', message: 'La cantidad debe ser mayor que cero.' }); continue; }
    let baseQuantity: string;
    try { baseQuantity = toBase(row.quantity, row.unit, item.baseUnit, null); }
    catch { errors.push({ row: row.row, field: 'unit', code: 'invalid_unit', message: 'La unidad no es válida para el artículo.' }); continue; }
    if (row.kind === 'initial') {
      const key = `${row.warehouseId}:${row.itemId}`;
      if (importedInitials.has(key)) errors.push({ row: row.row, field: 'kind', code: 'duplicate_initial', message: 'El lote repite el inicial de artículo y bodega.' });
      importedInitials.add(key);
      if ((await db.query(`SELECT 1 FROM inventory_movements m WHERE m.item_id=$1 AND m.warehouse_id=$2 AND m.kind IN ('initial','import_initial') AND NOT EXISTS(SELECT 1 FROM inventory_movements r WHERE r.reverses_id=m.id)`, [row.itemId, row.warehouseId])).rowCount) errors.push({ row: row.row, field: 'kind', code: 'initial_exists', message: 'Ya existe un saldo inicial vigente.' });
    }
    rows.push({ ...row, baseQuantity });
  }
  return { errors, rows, input };
}

async function requireSharedPriceScope(db: PoolClient, branchIds: string[]) {
  const missing = await db.query('SELECT 1 FROM branches WHERE NOT (id=ANY($1::text[])) LIMIT 1', [branchIds]);
  if (missing.rowCount) throw new ApiError(403, 'shared_price_scope', 'Los precios son compartidos. Para cambiarlos, autoriza todas las sucursales.');
}

async function validateAgentAccess(db: PoolClient, actor: Actor, input: AgentAccess) {
  if (input.reason.trim().length < 3
    || !input.branchIds.length || new Set(input.branchIds).size !== input.branchIds.length || !input.branchIds.every(id => idPattern.test(id))
    || !input.actions.length || new Set(input.actions).size !== input.actions.length || !input.actions.every(action => permittedActions.has(action)))
    throw new ApiError(400, 'invalid_agent', 'Revisa las sucursales, los permisos y el motivo del agente.');
  if (input.branchIds.some(id => !actor.user.branch_ids.includes(id))) throw new ApiError(403, 'branch_denied', 'No puedes asignar otra sucursal.');
  const valid = await db.query('SELECT id FROM branches WHERE id=ANY($1::text[])', [input.branchIds]);
  if (valid.rowCount !== input.branchIds.length) throw new ApiError(400, 'invalid_branch', 'Sucursal no válida.');
  if (input.actions.includes('product.price.write')) await requireSharedPriceScope(db, input.branchIds);
}

export function registerAgents(app: FastifyInstance, pool: Pool) {
  registerAgentMcp(app, pool);
  async function mutate<T>(run: (client: PoolClient) => Promise<T>) {
    return transaction(pool, async c => { await c.query('SELECT pg_advisory_xact_lock(7301)'); return run(c); });
  }
  app.get('/api/agents', async req => {
    const actor = await authenticate(pool, req); requireAdmin(actor);
    const items = (await pool.query(`SELECT u.id,u.name,u.branch_ids AS "branchIds",u.actions,(u.active AND a.active) AS active,
      a.created_at AS "createdAt",a.rotated_at AS "rotatedAt" FROM app_users u JOIN agent_credentials a ON a.user_id=u.id
      WHERE u.kind='agent' AND u.branch_ids <@ $1::text[] ORDER BY a.created_at DESC,u.id`, [actor.user.branch_ids])).rows;
    return { items };
  });
  app.post('/api/agents/read-only', { schema: { body: { type: 'object', additionalProperties: false, properties: {
    name: { type: 'string', minLength: 2, maxLength: 100 }, branchIds: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$' } },
    reason: { type: 'string', minLength: 3, maxLength: 500 }
  }, required: ['name', 'branchIds', 'reason'] } } }, async (req, reply) => {
    // Creation stays in the same domain transaction, with actions fixed on the server.
    const input = req.body as Omit<AgentInput, 'actions'>;
    const response = await app.inject({ method: 'POST', url: '/api/agents', headers: { host: req.headers.host!, cookie: req.headers.cookie ?? '', 'x-nativos-request': '1' }, payload: { ...input, actions: ['data.read'] } });
    return reply.code(response.statusCode).send(response.json());
  });
  app.post('/api/agents', { schema: { body: { ...accessSchema,
    properties: { ...accessSchema.properties, name: { type: 'string', minLength: 2, maxLength: 100 } },
    required: [...accessSchema.required, 'name']
  } } }, async (req, reply) => {
    const input = req.body as AgentInput;
    const created = await mutate(async c => {
      const actor = await authenticate(c, req); requireAdmin(actor);
      if (input.name.trim().length < 2) throw new ApiError(400, 'invalid_agent', 'Revisa el nombre del agente.');
      await validateAgentAccess(c, actor, input);
      const id = randomUUID(); const token = randomBytes(32).toString('base64url');
      const user = (await c.query(`INSERT INTO app_users(id,name,login,password_hash,role,kind,branch_ids,actions)
        VALUES($1,$2,$3,$4,'owner','agent',$5,$6) RETURNING *`, [id, input.name.trim(), `agent-${id}`, await hashPassword(randomBytes(32).toString('base64url')), input.branchIds, input.actions])).rows[0];
      await c.query('INSERT INTO agent_credentials(user_id,token_hash,created_by) VALUES($1,$2,$3)', [id, tokenHash(token), actor.user.id]);
      await audit(c, actor, 'agent.created', input.reason.trim(), { after: { ...publicUser(user), kind: 'agent' } }, null, input.branchIds);
      return { id, name: user.name, branchIds: user.branch_ids, actions: user.actions, token };
    });
    return reply.code(201).send(created);
  });
  app.put('/api/agents/:id/access', { schema: {
    params: { type: 'object', additionalProperties: false, properties: { id: { type: 'string', pattern: '^[0-9a-f-]{36}$' } }, required: ['id'] },
    body: accessSchema
  } }, async req => mutate(async c => {
    const actor = await authenticate(c, req); requireAdmin(actor);
    const { id } = req.params as { id: string };
    const input = req.body as AgentAccess;
    const agent = (await c.query<UserRow>(`SELECT u.* FROM app_users u JOIN agent_credentials a ON a.user_id=u.id
      WHERE u.id=$1 AND u.kind='agent' AND u.active AND a.active FOR UPDATE OF u`, [id])).rows[0];
    if (!agent) throw notFound();
    if (agent.branch_ids.some(branchId => !actor.user.branch_ids.includes(branchId)))
      throw new ApiError(403, 'branch_denied', 'No puedes modificar un agente de otra sucursal.');
    await validateAgentAccess(c, actor, input);
    const before = { branchIds: agent.branch_ids, actions: agent.actions };
    const after = { branchIds: input.branchIds, actions: input.actions };
    await c.query('UPDATE app_users SET branch_ids=$2,actions=$3 WHERE id=$1', [id, after.branchIds, after.actions]);
    await audit(c, actor, 'agent.access_updated', input.reason.trim(), { agentId: id, before, after }, null, [...new Set([...before.branchIds, ...after.branchIds])]);
    return { id, ...after };
  }));
  app.patch('/api/agents/:id', { schema: { params: { type: 'object', additionalProperties: false, properties: { id: { type: 'string', pattern: '^[0-9a-f-]{36}$' } }, required: ['id'] }, body: { type: 'object', additionalProperties: false, properties: { active: { type: 'boolean' }, reason: { type: 'string', minLength: 3, maxLength: 500 } }, required: ['active', 'reason'] } } }, async req => mutate(async c => {
    const actor = await authenticate(c, req); requireAdmin(actor); const id = (req.params as { id: string }).id; const input = req.body as { active: boolean; reason: string };
    const row = (await c.query(`SELECT u.* FROM app_users u JOIN agent_credentials a ON a.user_id=u.id WHERE u.id=$1 AND u.kind='agent' FOR UPDATE`, [id])).rows[0];
    if (!row) throw new ApiError(404, 'not_found', 'No se encontró el agente.');
    if (row.branch_ids.some((branchId: string) => !actor.user.branch_ids.includes(branchId))) throw new ApiError(403, 'branch_denied', 'No puedes modificar un agente de otra sucursal.');
    await c.query('UPDATE agent_credentials SET active=$2 WHERE user_id=$1', [id, input.active]);
    await audit(c, actor, input.active ? 'agent.activated' : 'agent.revoked', input.reason.trim(), { agentId: id }, null, row.branch_ids);
    return { id, active: input.active };
  }));
  app.post('/api/agents/:id/rotate', { schema: { params: { type: 'object', additionalProperties: false, properties: { id: { type: 'string', pattern: '^[0-9a-f-]{36}$' } }, required: ['id'] }, body: { type: 'object', additionalProperties: false, properties: { reason: { type: 'string', minLength: 3, maxLength: 500 } }, required: ['reason'] } } }, async req => mutate(async c => {
    const actor = await authenticate(c, req); requireAdmin(actor); const id = (req.params as { id: string }).id; const input = req.body as { reason: string };
    const row = (await c.query(`SELECT u.* FROM app_users u JOIN agent_credentials a ON a.user_id=u.id WHERE u.id=$1 AND u.kind='agent' AND a.active FOR UPDATE`, [id])).rows[0];
    if (!row) throw new ApiError(404, 'not_found', 'No se encontró una credencial activa para el agente.');
    if (row.branch_ids.some((branchId: string) => !actor.user.branch_ids.includes(branchId))) throw new ApiError(403, 'branch_denied', 'No puedes modificar un agente de otra sucursal.');
    const token = randomBytes(32).toString('base64url');
    await c.query('UPDATE agent_credentials SET token_hash=$2,rotated_at=now() WHERE user_id=$1', [id, tokenHash(token)]);
    await audit(c, actor, 'agent.rotated', input.reason.trim(), { agentId: id }, null, row.branch_ids);
    return { id, token };
  }));
  app.get('/api/agent/v1/me', async req => {
    const actor = await authenticateAgent(pool, req);
    return { id: actor.user.id, name: actor.user.name, branchIds: actor.user.branch_ids, actions: actor.user.actions };
  });
  app.get('/api/agent/v1/context', async req => {
    const actor = await authenticateAgent(pool, req);
    const ids = actor.user.branch_ids;
    for (const branchId of ids) requireAccess(actor, branchId);
    const branches = (await pool.query(`SELECT b.id,b.name,(SELECT max(t.last_sync_at) FROM pos_terminals t JOIN devices d ON d.id=t.device_id WHERE d.branch_id=b.id) AS "lastSynchronizedAt",
      coalesce((SELECT json_agg(json_build_object('id',w.id,'name',w.name) ORDER BY w.name,w.id) FROM warehouses w WHERE w.branch_id=b.id),'[]'::json) AS warehouses
      FROM branches b WHERE b.id=ANY($1::text[]) ORDER BY b.name,b.id`, [ids])).rows;
    return { agent: { id: actor.user.id, name: actor.user.name }, generatedAt: new Date().toISOString(), branches };
  });
  app.get('/api/agent/v1/products', async req => {
    const { query, limit } = await agentRead(pool, req);
    const rows = (await pool.query(`SELECT p.id,v.data,p.active_recipe_version FROM catalog_products p JOIN product_versions v ON v.product_id=p.id AND v.version=p.current_version
      WHERE p.archived_at IS NULL AND p.id>$1 AND (v.data->>'name' ILIKE $2 OR p.reference ILIKE $2) ORDER BY p.id LIMIT $3`, [query.after ?? '', `%${query.q ?? ''}%`, limit + 1])).rows;
    const items = rows.slice(0, limit).map(row => ({ ...row.data, activeRecipeVersion: row.active_recipe_version, sellable: row.data.type === 'finished' || row.active_recipe_version !== null }));
    return { items, nextCursor: rows.length > limit ? items.at(-1)?.id ?? null : null };
  });
  app.post('/api/agent/v1/products/price', { schema: { body: priceChangeSchema } }, async req => mutate(async c => {
    const actor = await authenticateAgent(c, req);
    const input = req.body as PriceChange;
    requireAccess(actor, input.branchId, 'product.price.write');
    await requireSharedPriceScope(c, actor.user.branch_ids);
    const reason = input.reason.trim();
    if (reason.length < 3) throw new ApiError(400, 'invalid_input', 'Indica un motivo para el cambio de precio.');
    const fingerprint = payloadHash('agent.product.price:' + canonicalJson(input));
    const prior = await catalogReplay(c, input.operationId, actor.user.id, fingerprint);
    if (prior) return prior.response;
    const current = (await c.query<{ data: Product; current_version: number; active_recipe_version: number | null }>(`
      SELECT v.data,p.current_version,p.active_recipe_version
      FROM catalog_products p JOIN product_versions v ON v.product_id=p.id AND v.version=p.current_version
      WHERE p.id=$1 AND p.archived_at IS NULL FOR UPDATE OF p`, [input.productId])).rows[0];
    if (!current) throw notFound();
    if (current.current_version !== input.expectedVersion)
      throw new ApiError(409, 'version_conflict', 'El producto cambió. Consulta la versión actual antes de cambiar el precio.');
    const product: Product = {
      ...current.data, id: input.productId, price: input.price, version: current.current_version + 1,
      activeRecipeVersion: current.active_recipe_version,
      sellable: current.data.type === 'finished' || current.active_recipe_version !== null
    };
    await updateProductVersion(c, product);
    const result = { operationId: input.operationId, productId: product.id, previousPrice: current.data.price, price: product.price, version: product.version };
    await saveCatalogResult(c, input.operationId, actor.user.id, fingerprint, result);
    await audit(c, actor, 'agent.product_price_updated', reason, result, input.branchId);
    return result;
  }));
  app.get('/api/agent/v1/recipes', async req => {
    const { query, limit } = await agentRead(pool, req);
    const rows = (await pool.query(`SELECT r.id,r.data FROM recipe_versions r JOIN catalog_products p ON p.id=r.product_id AND p.active_recipe_version=r.version
      WHERE p.archived_at IS NULL AND r.id>$1 ORDER BY r.id LIMIT $2`, [query.after ?? '', limit + 1])).rows;
    const items = rows.slice(0, limit).map(row => ({ id: row.id, ...row.data }));
    return { items, nextCursor: rows.length > limit ? items.at(-1)?.id ?? null : null };
  });
  app.get('/api/agent/v1/inventory', async req => {
    const { query, limit } = await agentRead(pool, req, { compositeCursor: true });
    const rows = (await pool.query(`SELECT w.id AS "warehouseId",w.name AS warehouse,i.id AS "itemId",i.name,i.reference,i.base_unit AS "baseUnit",coalesce(sum(m.quantity),0)::numeric(30,6)::text AS quantity,minimums.minimum::text AS minimum
      FROM inventory_items i CROSS JOIN (SELECT id,name FROM warehouses WHERE branch_id=$1) w LEFT JOIN inventory_movements m ON m.item_id=i.id AND m.warehouse_id=w.id LEFT JOIN inventory_minimums minimums ON minimums.warehouse_id=w.id AND minimums.item_id=i.id
      WHERE i.archived_at IS NULL AND (w.id || ':' || i.id)>$2 GROUP BY w.id,w.name,i.id,i.name,i.reference,i.base_unit,minimums.minimum ORDER BY (w.id || ':' || i.id) LIMIT $3`, [query.branchId, query.after ?? '', limit + 1])).rows;
    const items = rows.slice(0, limit).map(row => ({ id: `${row.warehouseId}:${row.itemId}`, ...row }));
    return { items, nextCursor: rows.length > limit ? items.at(-1)?.id ?? null : null };
  });
  app.get('/api/agent/v1/movements', async req => {
    const { query, limit } = await agentRead(pool, req);
    const rows = (await pool.query(`SELECT m.id,m.item_id AS "itemId",m.warehouse_id AS "warehouseId",m.kind,m.quantity::text,m.reason,m.created_at AS "createdAt"
      FROM inventory_movements m JOIN warehouses w ON w.id=m.warehouse_id WHERE w.branch_id=$1 AND m.id>$2 ORDER BY m.id LIMIT $3`, [query.branchId, query.after ?? '', limit + 1])).rows;
    const items = rows.slice(0, limit).map(row => ({ ...row, createdAt: row.createdAt.toISOString() }));
    return { items, nextCursor: rows.length > limit ? items.at(-1)?.id ?? null : null };
  });
  app.get('/api/agent/v1/suppliers', async req => {
    const { query, limit } = await agentRead(pool, req, { action: 'purchase.read' });
    const search = query.q?.trim() ?? '';
    const nitDigits = /^[\d.\s-]+$/.test(search) ? search.replace(/\D/g, '') : '';
    const { rows } = await pool.query<{ id: string; name: string; nit: string | null; phone: string | null }>(`SELECT id,
      data->>'name' AS name,data->>'document' AS nit,data->>'contact' AS phone FROM suppliers
      WHERE branch_id=$1 AND id>$2 AND ($3='' OR strpos(lower(data->>'name'),lower($3))>0
        OR strpos(lower(data->>'document'),lower($3))>0
        OR ($4<>'' AND strpos(regexp_replace(data->>'document','[^0-9]','','g'),$4)>0))
      ORDER BY id LIMIT $5`, [query.branchId, query.after ?? '', search, nitDigits, limit + 1]);
    const items = rows.slice(0, limit);
    return { items, nextCursor: rows.length > limit ? items.at(-1)!.id : null };
  });
  app.post('/api/agent/v1/suppliers', { schema: { body: supplierCreateSchema } }, async req => mutate(async c => {
    const actor = await authenticateAgent(c, req);
    const input = req.body as AgentSupplier;
    requireAccess(actor, input.branchId, 'purchase.write');
    const document = input.nit.trim();
    if (!document) throw new ApiError(400, 'invalid_nit', 'Indica el NIT del proveedor.');
    const fingerprint = payloadHash('agent.supplier.create:' + canonicalJson(input));
    const prior = await catalogReplay(c, input.operationId, actor.user.id, fingerprint);
    if (prior) return prior.response;
    try {
      const supplier = await createSupplier(c, { branchId: input.branchId, name: input.name, document, contact: input.phone ?? '' });
      const result = { id: supplier.id, name: supplier.name, nit: supplier.document, phone: supplier.contact, operationId: input.operationId };
      await saveCatalogResult(c, input.operationId, actor.user.id, fingerprint, result);
      await audit(c, actor, 'agent.supplier_created', 'Registro de proveedor', {
        agentName: actor.user.name, supplierId: supplier.id, operationId: input.operationId
      }, input.branchId, [input.branchId]);
      return result;
    } catch (error) {
      if (error instanceof CatalogError) throw new ApiError(400, 'invalid_input', error.message);
      throw error;
    }
  }));
  app.post('/api/agent/v1/purchases/preview', { bodyLimit: purchaseBodyLimit, schema: { body: purchasePreviewSchema } }, async req => {
    const actor = await authenticateAgent(pool, req);
    const input = req.body as InvoicePurchase;
    requireAccess(actor, input.branchId, 'purchase.write');
    const checked = await checkInvoicePurchase(pool, input);
    return {
      valid: checked.invoice !== null, errors: checked.errors, totals: checked.totals, lines: checked.lines,
      ...(checked.expenseLines ? { expenseLines: checked.expenseLines } : {}),
      previewFingerprint: checked.invoice ? purchaseFingerprint(actor, input) : null
    };
  });
  app.post('/api/agent/v1/purchases', { bodyLimit: purchaseBodyLimit, schema: { body: purchaseConfirmSchema } }, async req => mutate(async c => {
    const actor = await authenticateAgent(c, req);
    const { previewFingerprint, ...input } = req.body as InvoicePurchase & { previewFingerprint: string };
    requireAccess(actor, input.branchId, 'purchase.write');
    const fingerprint = purchaseFingerprint(actor, input);
    if (previewFingerprint !== fingerprint) throw new ApiError(409, 'preview_mismatch', 'La confirmación no coincide con la vista previa actual.');
    const prior = await catalogReplay(c, input.operationId, actor.user.id, fingerprint);
    if (prior) return prior.response;
    const { invoice, lines, errors } = await checkInvoicePurchase(c, input);
    if (!invoice) throw new ApiError(422, errors[0]!.code, errors[0]!.message);
    const reason = 'Registro de factura de proveedor';
    const paidAmount = invoice.paymentStatus === 'paid' ? invoice.declaredTotal : '0';
    const purchase = await insertPurchase(c, actor.user.id, input, lines, paidAmount, reason, invoice);
    const result = { ...purchase, operationId: input.operationId, branchId: input.branchId };
    await saveCatalogResult(c, input.operationId, actor.user.id, fingerprint, result);
    await audit(c, actor, 'agent.purchase_registered', reason, {
      agentName: actor.user.name, purchaseId: purchase.id, operationId: input.operationId,
      invoiceNumber: invoice.invoiceNumber, paymentStatus: invoice.paymentStatus,
      ...(invoice.expenseLines ? { expenseLineCount: invoice.expenseLines.length } : {})
    }, input.branchId, [input.branchId]);
    return result;
  }));
  app.post('/api/agent/v1/imports/preview', { bodyLimit: 1_100_000 }, async req => {
    const actor = await authenticateAgent(pool, req); const checked = await validateInventoryImport(pool, actor, req.body);
    if (!checked.input) return { valid: false, errors: checked.errors };
    return { valid: checked.errors.length === 0, errors: checked.errors, previewFingerprint: importFingerprint(checked.input), rows: checked.rows.map(row => ({ row: row.row, baseQuantity: row.baseQuantity })) };
  });
  app.post('/api/agent/v1/imports/confirm', { bodyLimit: 1_100_000 }, async req => mutate(async c => {
    const actor = await authenticateAgent(c, req);
    if (!importValidator(req.body) || !req.body || typeof req.body !== 'object' || (req.body as { kind?: unknown }).kind !== 'inventory') throw new ApiError(422, 'invalid_import', 'El lote no cumple el contrato de importación.');
    const input = req.body as InventoryImport; requireAccess(actor, input.branchId, 'inventory.manage');
    const fingerprint = importFingerprint(input);
    if (input.previewFingerprint !== fingerprint) throw new ApiError(409, 'preview_mismatch', 'La confirmación no coincide con la vista previa actual.');
    const prior = await catalogReplay(c, input.operationId, actor.user.id, fingerprint, 'El identificador pertenece a otro lote.');
    if (prior) return prior.response;
    const checked = await validateInventoryImport(c, actor, input);
    if (checked.errors.length || !checked.input) throw new ApiError(422, 'invalid_import', 'Corrige las filas indicadas por la vista previa.');
    const importId = randomUUID();
    await c.query('INSERT INTO agent_inventory_imports(id,operation_id,actor_id,branch_id,data) VALUES($1,$2,$3,$4,$5)', [importId, checked.input.operationId, actor.user.id, checked.input.branchId, JSON.stringify({ reason: checked.input.reason, rows: checked.rows.map(({ baseQuantity, ...row }) => ({ ...row, baseQuantity })) })]);
    const movements = [] as { row: number; movementId: string; kind: string; baseQuantity: string }[];
    for (const row of checked.rows) {
      const kind = row.kind === 'initial' ? 'import_initial' : row.kind === 'entry' ? 'import_entry' : row.kind === 'adjustment_in' ? 'import_adjustment_in' : 'import_adjustment_out';
      const quantity = row.kind === 'adjustment_out' ? formatted(-decimal(row.baseQuantity)) : row.baseQuantity;
      const movementId = randomUUID();
      await c.query(`INSERT INTO inventory_movements(id,item_id,warehouse_id,kind,quantity,agent_import_id,reason,entry)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [movementId, row.itemId, row.warehouseId, kind, quantity, importId, row.reason, JSON.stringify({ importId, row: row.row, quantity: row.quantity, unit: row.unit })]);
      movements.push({ row: row.row, movementId, kind, baseQuantity: quantity });
    }
    const response = { importId, operationId: checked.input.operationId, movements };
    await saveCatalogResult(c, checked.input.operationId, actor.user.id, fingerprint, response);
    await audit(c, actor, 'agent.inventory_imported', checked.input.reason, { importId, operationId: checked.input.operationId, rows: movements.length }, checked.input.branchId, [checked.input.branchId]);
    return response;
  }));
  app.post('/api/agent/v1/imports/catalog/preview', { bodyLimit: 1_100_000 }, async req => {
    const actor = await authenticateAgent(pool, req); const checked = await validateCatalogImport(pool, actor, req.body);
    if (!checked.input) return { valid: false, errors: checked.errors };
    return { valid: checked.errors.length === 0, errors: checked.errors, previewFingerprint: importFingerprint(checked.input), rows: checked.rows.map(row => ({ row: row.row, productId: row.product.id, recipeId: row.recipe?.id ?? null, version: 1 })) };
  });
  app.post('/api/agent/v1/imports/catalog/confirm', { bodyLimit: 1_100_000 }, async req => mutate(async c => {
    const actor = await authenticateAgent(c, req);
    if (!importValidator(req.body) || !req.body || typeof req.body !== 'object' || (req.body as { kind?: unknown }).kind !== 'catalog') throw new ApiError(422, 'invalid_import', 'El lote no cumple el contrato de importación.');
    const input = req.body as CatalogImport; requireAccess(actor, input.branchId, 'product.create');
    if (input.rows.some(row => row.product.type === 'prepared')) requireAccess(actor, input.branchId, 'recipe.create');
    const fingerprint = importFingerprint(input);
    if (input.previewFingerprint !== fingerprint) throw new ApiError(409, 'preview_mismatch', 'La confirmación no coincide con la vista previa actual.');
    const prior = await catalogReplay(c, input.operationId, actor.user.id, fingerprint, 'El identificador pertenece a otro lote.');
    if (prior) return prior.response;
    const checked = await validateCatalogImport(c, actor, input);
    if (checked.errors.length || !checked.input) throw new ApiError(422, 'invalid_import', 'Corrige las filas indicadas por la vista previa.');
    const importId = randomUUID();
    await c.query('INSERT INTO agent_catalog_imports(id,operation_id,actor_id,branch_id,data) VALUES($1,$2,$3,$4,$5)', [importId, input.operationId, actor.user.id, input.branchId, JSON.stringify({ reason: input.reason, rows: checked.rows.map(row => ({ row: row.row, productId: row.product.id, recipeId: row.recipe?.id ?? null })) })]);
    const products = await insertCatalogRows(c, checked.rows);
    const response = { importId, operationId: input.operationId, products };
    await saveCatalogResult(c, input.operationId, actor.user.id, fingerprint, response);
    await audit(c, actor, 'agent.catalog_imported', input.reason, { importId, operationId: input.operationId, rows: products.length }, input.branchId, [input.branchId]);
    return response;
  }));
}
