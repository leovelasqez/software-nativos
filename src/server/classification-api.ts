import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { audit, transaction } from './db.ts';
import type { Actor } from './db.ts';
import { ApiError, authenticate, notFound, requireAccess } from './security.ts';
import { COST_CATEGORIES, EXPENSE_CATEGORIES, categoryText, costCategoryKeys, expenseCategoryFor, expenseCategoryKeys } from '../classification.ts';
import { decimal, formatted } from '../catalog.ts';
import { convertedCashOutflowSql } from './purchase-operations.ts';

// Fase 1 de la calculadora de proyecciones (Leo, 14-12-2026): el dueño clasifica lo que quedó sin categoría fija.
// Los costos y la utilidad son solo del Dueño, igual que el resto de costos (cost.read / cost.write).

const idSchema = { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9_:-]{0,127}$' };
const nullable = (keys: string[]) => ({ anyOf: [{ enum: keys }, { type: 'null' }] });
const write = (body: object) => ({ schema: { body: { type: 'object', additionalProperties: false, ...body } } });

function ownerOf(actor: Actor, branches: string[], action: 'cost.read' | 'cost.write') {
  if (actor.user.role !== 'owner') throw new ApiError(403, 'cost_denied', 'La clasificación de costos y gastos es solo para el dueño.');
  for (const branch of branches) requireAccess(actor, branch, action);
}

export async function classificationSummary(db: Pool | PoolClient, branches: string[]) {
  const aliases = new Map((await db.query<{ alias: string; category: string }>('SELECT alias,category FROM expense_category_aliases')).rows.map(r => [r.alias, r.category]));
  const lines = (await db.query<{ category: string; lineTotal: string }>(`
    SELECT e.line->>'category' AS category,e.line->>'lineTotal' AS "lineTotal" FROM purchases p
    CROSS JOIN LATERAL jsonb_array_elements(coalesce(p.data->'expenseLines','[]'::jsonb)) AS e(line)
    WHERE p.branch_id=ANY($1::text[]) AND NOT EXISTS(SELECT 1 FROM purchase_voids v WHERE v.purchase_id=p.id)
    ORDER BY p.created_at,p.id`, [branches])).rows;
  const groups = new Map<string, { text: string; lines: number; total: bigint }>();
  for (const line of lines) {
    if (expenseCategoryFor(line.category)) continue;
    const alias = categoryText(line.category);
    const group = groups.get(alias) ?? { text: line.category, lines: 0, total: 0n };
    group.lines += 1; group.total += decimal(line.lineTotal); groups.set(alias, group);
  }
  const freeTextCategories = [...groups.entries()].map(([alias, g]) => ({ text: g.text, lines: g.lines, total: formatted(g.total), category: aliases.get(alias) ?? null }))
    .sort((a, b) => Number(a.category !== null) - Number(b.category !== null) || a.text.localeCompare(b.text, 'es'));
  // Gastos de la Caja sin categoría elegida en la Caja: los anteriores a esta fase y los de Cajas sin recargar.
  // Las salidas de una compra pagada con la caja ya se clasifican por la compra; los gastos corregidos no cuentan.
  const cashExpenses = (await db.query(`SELECT m.id,m.branch_id AS "branchId",b.name AS "branchName",m.amount::text,m.reason,m.occurred_at AS "occurredAt",u.name AS "actorName",c.category
    FROM pos_cash_movements m JOIN branches b ON b.id=m.branch_id JOIN app_users u ON u.id=m.actor_id
    LEFT JOIN cash_movement_categories c ON c.movement_id=m.id
    WHERE m.branch_id=ANY($1::text[]) AND m.class='expense' AND m.data->>'category' IS NULL AND coalesce(m.data->>'source','')<>'purchase'
      AND NOT EXISTS(SELECT 1 FROM pos_cash_movements r WHERE r.reverses_id=m.id) AND NOT ${convertedCashOutflowSql('m')}
    ORDER BY (c.category IS NULL) DESC,m.occurred_at DESC,m.id LIMIT 500`, [branches])).rows
    .map(row => ({ ...row, occurredAt: (row.occurredAt as Date).toISOString(), category: row.category ?? null }));
  const items = (await db.query(`SELECT i.id,i.name,i.reference,i.kind,i.archived_at IS NOT NULL AS archived,c.category FROM inventory_items i
    LEFT JOIN inventory_item_cost_categories c ON c.item_id=i.id ORDER BY (c.category IS NULL) DESC,(i.archived_at IS NOT NULL),lower(i.name),i.id`)).rows
    .map(row => ({ ...row, category: row.category ?? null }));
  return {
    expenseCategories: EXPENSE_CATEGORIES, costCategories: COST_CATEGORIES, freeTextCategories, cashExpenses, items,
    pending: { freeTextCategories: freeTextCategories.filter(c => !c.category).length, cashExpenses: cashExpenses.filter(c => !c.category).length, items: items.filter(i => !i.category).length },
  };
}

export function registerClassification(app: FastifyInstance, pool: Pool) {
  async function mutate(req: Parameters<typeof authenticate>[1], run: (c: PoolClient, actor: Actor) => Promise<object>) {
    return transaction(pool, async c => {
      await c.query('SELECT pg_advisory_xact_lock(7301)');
      return run(c, await authenticate(c, req));
    });
  }
  app.get('/api/classification', { schema: { querystring: { type: 'object', additionalProperties: false, required: ['branchId'], properties: { branchId: idSchema } } } }, async req => {
    const actor = await authenticate(pool, req); const { branchId } = req.query as { branchId: string };
    const branches = branchId === 'all' ? actor.user.branch_ids : [branchId];
    ownerOf(actor, branches, 'cost.read');
    return classificationSummary(pool, branches);
  });
  app.put('/api/classification/expense-aliases', write({ required: ['text', 'category'], properties: { text: { type: 'string', minLength: 1, maxLength: 120 }, category: nullable(expenseCategoryKeys) } }), req => mutate(req, async (c, actor) => {
    const b = req.body as { text: string; category: string | null }; const alias = categoryText(b.text);
    ownerOf(actor, actor.user.branch_ids, 'cost.write');
    if (!alias || expenseCategoryFor(b.text)) throw new ApiError(422, 'invalid_alias', 'Esa categoría ya es una de las categorías fijas.');
    if (b.category === null) await c.query('DELETE FROM expense_category_aliases WHERE alias=$1', [alias]);
    else await c.query(`INSERT INTO expense_category_aliases(alias,category,actor_id) VALUES($1,$2,$3)
      ON CONFLICT (alias) DO UPDATE SET category=EXCLUDED.category,actor_id=EXCLUDED.actor_id,updated_at=now()`, [alias, b.category, actor.user.id]);
    await audit(c, actor, 'classification.expense_alias', 'Clasificación de categoría de gasto', { text: b.text, category: b.category });
    return { text: b.text, category: b.category };
  }));
  app.put('/api/classification/cash-movements/:id', { schema: { params: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: idSchema } },
    body: { type: 'object', additionalProperties: false, required: ['category'], properties: { category: nullable(expenseCategoryKeys) } } } }, req => mutate(req, async (c, actor) => {
    const { id } = req.params as { id: string }; const { category } = req.body as { category: string | null };
    const movement = (await c.query(`SELECT branch_id,class,data FROM pos_cash_movements WHERE id=$1`, [id])).rows[0];
    if (!movement || !actor.user.branch_ids.includes(movement.branch_id)) throw notFound();
    ownerOf(actor, [movement.branch_id], 'cost.write');
    if (movement.class !== 'expense' || movement.data?.source === 'purchase' || movement.data?.category)
      throw new ApiError(422, 'not_classifiable', 'Este movimiento no es un gasto de caja sin categoría.');
    if (category === null) await c.query('DELETE FROM cash_movement_categories WHERE movement_id=$1', [id]);
    else await c.query(`INSERT INTO cash_movement_categories(movement_id,category,actor_id) VALUES($1,$2,$3)
      ON CONFLICT (movement_id) DO UPDATE SET category=EXCLUDED.category,actor_id=EXCLUDED.actor_id,updated_at=now()`, [id, category, actor.user.id]);
    await audit(c, actor, 'classification.cash_movement', 'Clasificación de gasto de caja', { movementId: id, category }, movement.branch_id, [movement.branch_id]);
    return { id, category };
  }));
  // Tipo de costo de un artículo, para el detalle de Inventario.
  app.get('/api/classification/items/:id', { schema: { params: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: idSchema } } } }, async req => {
    const actor = await authenticate(pool, req); const { id } = req.params as { id: string };
    ownerOf(actor, actor.user.branch_ids, 'cost.read');
    const row = (await pool.query<{ category: string | null }>('SELECT c.category FROM inventory_items i LEFT JOIN inventory_item_cost_categories c ON c.item_id=i.id WHERE i.id=$1', [id])).rows[0];
    if (!row) throw notFound();
    return { id, category: row.category };
  });
  app.put('/api/classification/items/:id', { schema: { params: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: idSchema } },
    body: { type: 'object', additionalProperties: false, required: ['category'], properties: { category: nullable(costCategoryKeys) } } } }, req => mutate(req, async (c, actor) => {
    const { id } = req.params as { id: string }; const { category } = req.body as { category: string | null };
    ownerOf(actor, actor.user.branch_ids, 'cost.write');
    if (!(await c.query('SELECT 1 FROM inventory_items WHERE id=$1', [id])).rowCount) throw notFound();
    if (category === null) await c.query('DELETE FROM inventory_item_cost_categories WHERE item_id=$1', [id]);
    else await c.query(`INSERT INTO inventory_item_cost_categories(item_id,category,actor_id) VALUES($1,$2,$3)
      ON CONFLICT (item_id) DO UPDATE SET category=EXCLUDED.category,actor_id=EXCLUDED.actor_id,updated_at=now()`, [id, category, actor.user.id]);
    await audit(c, actor, 'classification.item_cost', 'Clasificación de tipo de costo', { itemId: id, category });
    return { id, category };
  }));
}
