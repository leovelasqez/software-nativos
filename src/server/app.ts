import { registerExcelImport } from './excel-import-api.ts';
import { registerLoyalty } from './loyalty-api.ts';
import { registerClassification } from './classification-api.ts';
import { registerProjections } from './projections-api.ts';
import Fastify from 'fastify';
import { registerCustomers } from './customers-api.ts';
import { registerSellers } from './sellers-api.ts';
import { registerPos } from './pos-api.ts';
import { registerCatalog } from './catalog-api.ts';
import { registerReports } from './reports-api.ts';
import { registerAlegraHistory } from './alegra-history-api.ts';
import { registerDashboard } from './dashboard-api.ts';
import { registerBackups } from './backup-api.ts';
import { registerAgents } from './agent-api.ts';
import { MCP_PATH, READ_ONLY_MCP_PATH } from './agent-mcp.ts';
import { registerNotifications } from './notifications-api.ts';
import { whatsappConfig } from './whatsapp.ts';
import type { WhatsAppConfig, SendTransport } from './whatsapp.ts';
import type { FastifyRequest, FastifyReply } from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import serveStatic from '@fastify/static';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Pool, PoolClient, PoolConfig } from 'pg';
import { defaultActions } from '../authorization.ts';
import type { Action, Role } from '../contracts.ts';
import { transaction, audit, publicUser } from './db.ts';
import type { Actor, UserRow } from './db.ts';
import { ApiError, authenticate, requireAccess, requireAdmin, notFound,
  hashPassword, verifyPassword, matchesSetupToken, newSession, SESSION_MS } from './security.ts';
import { routeSchema } from './api-contract.ts';
import { internalErrorLog } from './error-log.ts';
import { registerCompression } from './compression.ts';
import { registerPromptClose } from './connections.ts';

interface UserInput { name: string; login: string; password: string; role: Role; branchIds: string[]; actions?: Action[]; active?: boolean; reason: string }
interface ResourceInput { name: string; reason: string; active: boolean; isDefault: boolean; printerModel: string | null }
type Params = { id: string; resourceId: string };
export interface AppOptions { pool: Pool; origin: string; setupToken?: string; staticRoot?: string; backupDirectory?: string; backupRestoreDatabase?: string; backupRestoreConnection?: PoolConfig; whatsapp?: WhatsAppConfig; notificationTransport?: SendTransport; notificationScheduler?: boolean; projectionClock?: () => Date }

export async function createApp({ pool, origin, setupToken, staticRoot, backupDirectory, backupRestoreDatabase, backupRestoreConnection, whatsapp = whatsappConfig(), notificationTransport, notificationScheduler = true, projectionClock }: AppOptions) {
  const allowed = new URL(origin);
  const localSetup = allowed.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(allowed.hostname);
  const setupTokenRequired = setupToken !== undefined || !localSetup;
  const app = Fastify({ logger: false, bodyLimit: 32 * 1024, ajv: { customOptions: { removeAdditional: false, coerceTypes: false } } });
  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  registerCompression(app);
  registerPromptClose(app);
  registerCatalog(app, pool);
  registerExcelImport(app, pool);
  registerReports(app, pool);
  registerAlegraHistory(app, pool);
  registerDashboard(app, pool);
  registerBackups(app, pool, backupDirectory, backupRestoreDatabase, backupRestoreConnection);
  registerAgents(app, pool);
  registerNotifications(app, pool, whatsapp, notificationTransport, notificationScheduler);
  registerPos(app, pool, whatsapp);
  registerCustomers(app, pool);
  registerSellers(app, pool);
  registerLoyalty(app, pool);
  registerClassification(app, pool);
  registerProjections(app, pool, projectionClock);
  const dummyHash = await hashPassword(randomBytes(32).toString('hex'));
  app.addHook('onRequest', async (req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff').header('Referrer-Policy', 'no-referrer')
      .header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const healthRequest = req.method === 'GET' && req.url === '/health';
    if (!healthRequest && req.headers.host !== allowed.host) throw new ApiError(403, 'invalid_host', 'Origen no permitido.');
    if (req.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
    if (req.headers.origin && req.headers.origin !== origin) throw new ApiError(403, 'invalid_origin', 'Origen no permitido.');
    // DELETE on these stateless endpoints is authenticated and returns 405 without changing data.
    const bearerMcp = ['POST', 'DELETE'].includes(req.method) && [MCP_PATH, READ_ONLY_MCP_PATH].includes(req.url.split('?')[0]!);
    const whatsappWebhook = req.method === 'POST' && req.url.split('?')[0] === '/api/whatsapp/webhook';
    if (!bearerMcp && !whatsappWebhook && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers['x-nativos-request'] !== '1')
      throw new ApiError(403, 'csrf_required', 'Solicitud no permitida. Recarga la aplicación.');
  });
  app.setErrorHandler((error, _req, reply) => {
    const e = error as { validation?: unknown; code?: string; constraint?: string; statusCode?: number; message?: string };
    if (_req.url === '/api/pos/sync' && error instanceof ApiError)
      console.warn(JSON.stringify({ event: 'pos.sync.rejected', code: error.code, status: error.statusCode }));
    if (e.validation) return reply.code(400).send({ code: 'invalid_input', message: 'Revisa los campos y sus formatos.' });
    if (error instanceof ApiError) return reply.code(error.statusCode).send({ code: error.code, message: error.message });
    if (e.code === '23505') return reply.code(409).send({ code: 'conflict', message: e.constraint === 'one_active_register' ? 'El local ya tiene una caja activa.' : 'Ya existe un registro con esos datos. Revisa el nombre o la referencia.' });
    if (e.code === '23503' || e.code === '23514') return reply.code(400).send({ code: 'invalid_reference', message: 'Revisa las referencias y los permisos.' });
    if (e.statusCode === 429) return reply.code(429).send({ code: 'rate_limited', message: 'Demasiados intentos. Espera un minuto.' });
    if (e.statusCode && e.statusCode < 500) return reply.code(e.statusCode).send({ code: 'invalid_request', message: 'Solicitud inválida.' });
    console.error(internalErrorLog(error, _req));
    return reply.code(500).send({ code: 'internal_error', message: 'No se pudo completar la operación. Intenta de nuevo.' });
  });
  function sessionCookie(reply: FastifyReply, token: string) {
    reply.setCookie('nativos_session', token, { httpOnly: true, sameSite: 'strict',
      path: '/', secure: allowed.protocol === 'https:', maxAge: SESSION_MS / 1000 });
  }
  app.get('/health', async () => {
    await pool.query('SELECT 1');
    return { ok: true };
  });
  async function mutate<T>(req: FastifyRequest, run: (c: PoolClient, actor: Actor) => Promise<T>) {
    return transaction(pool, async c => {
      await c.query('SELECT pg_advisory_xact_lock(7301)');
      const actor = await authenticate(c, req); requireAdmin(actor);
      return run(c, actor);
    });
  }
  async function branchesWithoutAdmin(c: PoolClient) {
    return (await c.query<{ id: string }>(`SELECT b.id FROM branches b WHERE NOT EXISTS (SELECT 1 FROM app_users u
      WHERE u.kind='human' AND u.active AND u.role='owner' AND 'settings.manage'=ANY(u.actions) AND b.id=ANY(u.branch_ids))`)).rows.map(r => r.id);
  }
  async function validateUser(c: PoolClient, actor: Actor, input: { role: Role; branchIds: string[]; actions: Action[] }) {
    if (input.branchIds.some(id => !actor.user.branch_ids.includes(id))) throw new ApiError(403, 'branch_denied', 'No puedes asignar otra sucursal.');
    const valid = await c.query('SELECT id FROM branches WHERE id=ANY($1::text[])', [input.branchIds]);
    if (valid.rowCount !== input.branchIds.length) throw new ApiError(400, 'invalid_branch', 'Sucursal no válida.');
    if (input.role !== 'owner' && input.actions.some(a => a.startsWith('cost.') || a === 'loyalty.adjust'))
      throw new ApiError(400, 'exclusive_permission', 'Costos y ajustes de puntos son exclusivos del dueño.');
  }
  app.get('/api/status', { schema: routeSchema('/api/status', 'get') }, async () => {
    const result = await pool.query('SELECT 1 FROM app_users LIMIT 1');
    const setupRequired = result.rowCount === 0;
    return { setupRequired, ...(setupRequired && setupTokenRequired ? { setupTokenRequired: true } : {}) };
  });
  app.post('/api/setup', { schema: routeSchema('/api/setup', 'post'), config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = req.body as Pick<UserInput, 'name' | 'login' | 'password'> & { setupToken?: string };
    if (setupTokenRequired && !matchesSetupToken(setupToken, body.setupToken))
      throw new ApiError(403, 'setup_forbidden', 'La clave de instalación no es válida o la configuración inicial no está habilitada.');
    const session = await transaction(pool, async c => {
      await c.query('SELECT pg_advisory_xact_lock(7301)');
      if ((await c.query('SELECT 1 FROM app_users LIMIT 1')).rowCount) throw new ApiError(409, 'already_configured', 'El dueño inicial ya está configurado.');
      const ids = (await c.query<{ id: string }>('SELECT id FROM branches ORDER BY id')).rows.map(r => r.id);
      const user = (await c.query<UserRow>(`INSERT INTO app_users(id,name,login,password_hash,role,branch_ids,actions)
        VALUES($1,$2,$3,$4,'owner',$5,$6) RETURNING *`, [randomUUID(), body.name.trim(), body.login.toLowerCase(),
        await hashPassword(body.password), ids, defaultActions('owner')])).rows[0]!;
      const session = await newSession(c, user.id);
      await audit(c, { user, ...session }, 'setup.completed', 'Configuración inicial', { after: publicUser(user) });
      return session;
    });
    sessionCookie(reply, session.token); return reply.code(201).send({ ok: true, actorId: session.actorId });
  });
  app.post('/api/login', { schema: routeSchema('/api/login', 'post'), config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = req.body as { login: string; password: string }; const login = body.login.toLowerCase();
    // Comprobar la contraseña tarda a propósito (scrypt). Se hace antes de tomar el bloqueo general para que un inicio
    // de sesión no detenga los cobros; dentro solo se vuelve a comprobar si la contraseña cambió entre tanto.
    const blocked = (await pool.query('SELECT 1 FROM login_attempts WHERE login=$1 AND blocked_until>now()', [login])).rowCount;
    const checkedHash = blocked ? null
      : (await pool.query<{ password_hash: string }>("SELECT password_hash FROM app_users WHERE login=$1 AND kind='human'", [login])).rows[0]?.password_hash ?? dummyHash;
    const checked = checkedHash !== null && await verifyPassword(body.password, checkedHash);
    const session = await transaction(pool, async c => {
      await c.query('SELECT pg_advisory_xact_lock(7301)');
      const attempts = (await c.query<{ failures: number; blocked_until: Date | null }>('SELECT * FROM login_attempts WHERE login=$1', [login])).rows[0];
      if (attempts?.blocked_until && attempts.blocked_until.getTime() > Date.now()) return null;
      const user = (await c.query<UserRow>("SELECT * FROM app_users WHERE login=$1 AND kind='human'", [login])).rows[0];
      const currentHash = user?.password_hash ?? dummyHash;
      const valid = currentHash === checkedHash ? checked : await verifyPassword(body.password, currentHash);
      if (!user || !user.active || !valid) {
        const count = attempts?.blocked_until ? 1 : (attempts?.failures ?? 0) + 1;
        await c.query(`INSERT INTO login_attempts(login,failures,blocked_until) VALUES($1,$2,$3)
          ON CONFLICT(login) DO UPDATE SET failures=$2,blocked_until=$3`, [login, count, count >= 5 ? new Date(Date.now() + 15 * 60_000) : null]);
        return null;
      }
      await c.query('DELETE FROM login_attempts WHERE login=$1', [login]);
      const session = await newSession(c, user.id);
      await audit(c, { user, ...session }, 'session.login', 'Inicio de sesión', {});
      return session;
    });
    if (!session) throw new ApiError(401, 'invalid_credentials', 'No fue posible iniciar sesión. Revisa tus credenciales o espera si hubo varios intentos.');
    sessionCookie(reply, session.token); return { ok: true, actorId: session.actorId };
  });
  app.post('/api/logout', { schema: routeSchema('/api/logout', 'post') }, async (req, reply) => {
    await transaction(pool, async c => {
      const actor = await authenticate(c, req);
      await c.query('DELETE FROM sessions WHERE token_hash=$1', [actor.tokenHash]);
      await audit(c, actor, 'session.logout', 'Cierre de sesión', {});
    });
    reply.clearCookie('nativos_session', { path: '/' }); return { ok: true };
  });
  app.get('/api/me', { schema: routeSchema('/api/me', 'get') }, async req => {
    const actor = await authenticate(pool, req);
    const branches = (await pool.query('SELECT id,name FROM branches WHERE id=ANY($1::text[]) ORDER BY name', [actor.user.branch_ids])).rows;
    return { user: publicUser(actor.user), branches, deviceId: actor.deviceId };
  });
  app.get('/api/users', { schema: routeSchema('/api/users', 'get') }, async req => {
    const actor = await authenticate(pool, req); requireAdmin(actor);
    const users = await pool.query<UserRow>("SELECT id,name,login,role,active,branch_ids,actions FROM app_users WHERE kind='human' AND branch_ids <@ $1::text[] ORDER BY name,id", [actor.user.branch_ids]);
    return { items: users.rows.map(publicUser) };
  });
  app.post('/api/users', { schema: routeSchema('/api/users', 'post') }, async (req, reply) => {
    const body = req.body as UserInput;
    const value = await mutate(req, async (c, actor) => {
      const actions = body.actions ?? defaultActions(body.role);
      await validateUser(c, actor, { ...body, actions });
      const user = (await c.query<UserRow>(`INSERT INTO app_users(id,name,login,password_hash,role,branch_ids,actions)
        VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [randomUUID(), body.name.trim(), body.login.toLowerCase(),
        await hashPassword(body.password), body.role, body.branchIds, actions])).rows[0]!;
      await audit(c, actor, 'user.created', body.reason, { after: publicUser(user) }, null, user.branch_ids);
      return publicUser(user);
    });
    return reply.code(201).send(value);
  });
  app.patch('/api/users/:id', { schema: routeSchema('/api/users/{id}', 'patch') }, async req => {
    const body = req.body as Partial<UserInput> & { reason: string };
    return mutate(req, async (c, actor) => {
      const old = (await c.query<UserRow>("SELECT * FROM app_users WHERE id=$1 AND kind='human' AND branch_ids <@ $2::text[] FOR UPDATE",
        [(req.params as Params).id, actor.user.branch_ids])).rows[0];
      if (!old) throw notFound();
      const role = body.role ?? old.role;
      const actions = body.actions ?? (role !== old.role ? defaultActions(role) : old.actions);
      const branchIds = body.branchIds ?? old.branch_ids;
      await validateUser(c, actor, { role, branchIds, actions });
      const orphanedBefore = new Set(await branchesWithoutAdmin(c));
      const user = (await c.query<UserRow>(`UPDATE app_users SET name=$2,login=$3,password_hash=$4,role=$5,active=$6,branch_ids=$7,actions=$8
        WHERE id=$1 RETURNING *`, [old.id, body.name?.trim() ?? old.name, body.login?.toLowerCase() ?? old.login,
        body.password ? await hashPassword(body.password) : old.password_hash, role, body.active ?? old.active, branchIds, actions])).rows[0]!;
      if (!(await c.query("SELECT 1 FROM app_users WHERE active AND kind='human' AND role='owner' AND 'settings.manage'=ANY(actions)")).rowCount)
        throw new ApiError(409, 'last_admin', 'Debe quedar al menos un dueño activo con administración.');
      // INV-20: a branch is only visible to the owners listed on it; losing its last one leaves it unmanageable.
      if ((await branchesWithoutAdmin(c)).some(id => !orphanedBefore.has(id)))
        throw new ApiError(409, 'branch_without_admin', 'Cada sucursal debe conservar al menos un dueño activo con administración.');
      await c.query('DELETE FROM sessions WHERE user_id=$1', [user.id]);
      await audit(c, actor, 'user.updated', body.reason, { before: publicUser(old), after: publicUser(user), passwordChanged: Boolean(body.password) },
        null, [...new Set([...old.branch_ids, ...user.branch_ids])]);
      return publicUser(user);
    });
  });
  app.get('/api/branches', { schema: routeSchema('/api/branches', 'get') }, async req => {
    const actor = await authenticate(pool, req);
    return { items: (await pool.query('SELECT id,name FROM branches WHERE id=ANY($1::text[]) ORDER BY name', [actor.user.branch_ids])).rows };
  });
  app.get('/api/branches/:id', { schema: routeSchema('/api/branches/{id}', 'get') }, async req => {
    const actor = await authenticate(pool, req); const { id } = req.params as Params; requireAccess(actor, id);
    const branch = (await pool.query('SELECT id,name FROM branches WHERE id=$1', [id])).rows[0];
    if (!branch) throw notFound();
    const warehouses = (await pool.query('SELECT id,branch_id AS "branchId",name,is_default AS "isDefault" FROM warehouses WHERE branch_id=$1 ORDER BY name', [id])).rows;
    const devices = (await pool.query('SELECT id,branch_id AS "branchId",name,active,printer_model AS "printerModel" FROM devices WHERE branch_id=$1 ORDER BY name', [id])).rows;
    return { branch, warehouses, devices };
  });
  app.post('/api/branches', { schema: routeSchema('/api/branches', 'post') }, async (req, reply) => {
    const body = req.body as { name: string; reason: string };
    const branch = await mutate(req, async (c, actor) => {
      const branch = (await c.query('INSERT INTO branches(id,name) VALUES($1,$2) RETURNING *', [randomUUID(), body.name.trim()])).rows[0];
      await c.query('INSERT INTO warehouses(id,branch_id,name,is_default) VALUES($1,$2,$3,true)', [randomUUID(), branch.id, 'Bodega de venta']);
      await c.query('INSERT INTO devices(id,branch_id,name,active) VALUES($1,$2,$3,true)', [randomUUID(), branch.id, `Caja ${branch.name}`]);
      await c.query('UPDATE app_users SET branch_ids=array_append(branch_ids,$2) WHERE id=$1', [actor.user.id, branch.id]);
      await audit(c, actor, 'branch.created', body.reason, { after: branch }, branch.id, [branch.id]); return branch;
    }); return reply.code(201).send(branch);
  });
  app.patch('/api/branches/:id', { schema: routeSchema('/api/branches/{id}', 'patch') }, async req => {
    const body = req.body as { name: string; reason: string };
    return mutate(req, async (c, actor) => {
      const { id } = req.params as Params; requireAccess(actor, id, 'settings.manage');
      const before = (await c.query('SELECT * FROM branches WHERE id=$1', [id])).rows[0]; if (!before) throw notFound();
      const branch = (await c.query('UPDATE branches SET name=$2 WHERE id=$1 RETURNING *', [id, body.name.trim()])).rows[0];
      await audit(c, actor, 'branch.updated', body.reason, { before, after: branch }, id, [id]); return branch;
    });
  });
  for (const kind of ['warehouses', 'devices'] as const) {
    for (const method of ['post', 'patch'] as const) {
      const editing = method === 'patch';
      const specPath = `/api/branches/{id}/${kind}${editing ? '/{resourceId}' : ''}`;
      const path = `/api/branches/:id/${kind}${editing ? '/:resourceId' : ''}`;
      app.route({ method: method.toUpperCase() as 'POST' | 'PATCH', url: path, schema: routeSchema(specPath, method), handler: async (req, reply) => {
        const body = req.body as Partial<ResourceInput> & { reason: string };
        const value = await mutate(req, async (c, actor) => {
          const { id, resourceId } = req.params as Params; requireAccess(actor, id, 'settings.manage');
          if (!(await c.query('SELECT 1 FROM branches WHERE id=$1', [id])).rowCount) throw notFound();
          // Identifiers below come from fixed enums, never user input.
          const columns = kind === 'warehouses' ? 'id,branch_id AS "branchId",name,is_default AS "isDefault"'
            : 'id,branch_id AS "branchId",name,active,printer_model AS "printerModel"';
          const before = editing ? (await c.query(`SELECT ${columns} FROM ${kind} WHERE id=$1 AND branch_id=$2`, [resourceId, id])).rows[0] : null;
          if (editing && !before) throw notFound();
          const key = editing ? resourceId : randomUUID();
          let result;
          let previousDefaultWarehouseId: string | null = null;
          if (kind === 'warehouses') {
            const isDefault = body.isDefault ?? before?.isDefault ?? false;
            if (before?.isDefault && !isDefault) throw new ApiError(409, 'default_required', 'Selecciona otra bodega de venta antes de quitar esta asignación.');
            if (isDefault) {
              previousDefaultWarehouseId = (await c.query<{ id: string }>('SELECT id FROM warehouses WHERE branch_id=$1 AND is_default', [id])).rows[0]?.id ?? null;
              await c.query('UPDATE warehouses SET is_default=false WHERE branch_id=$1', [id]);
            }
            result = editing ? await c.query(`UPDATE warehouses SET name=$3,is_default=$4 WHERE id=$1 AND branch_id=$2 RETURNING ${columns}`, [key, id, body.name?.trim() ?? before.name, isDefault])
              : await c.query(`INSERT INTO warehouses(id,branch_id,name,is_default) VALUES($1,$2,$3,$4) RETURNING ${columns}`, [key, id, body.name!.trim(), isDefault]);
          } else {
            const model = body.printerModel === undefined ? before?.printerModel ?? null : body.printerModel;
            result = editing ? await c.query(`UPDATE devices SET name=$3,active=$4,printer_model=$5 WHERE id=$1 AND branch_id=$2 RETURNING ${columns}`, [key, id, body.name?.trim() ?? before.name, body.active ?? before.active, model])
              : await c.query(`INSERT INTO devices(id,branch_id,name,active,printer_model) VALUES($1,$2,$3,$4,$5) RETURNING ${columns}`, [key, id, body.name!.trim(), body.active!, model]);
          }
          const after = result.rows[0];
          await audit(c, actor, `${kind}.${editing ? 'updated' : 'created'}`, body.reason,
            { before, after, ...(kind === 'warehouses' ? { previousDefaultWarehouseId } : {}) }, id, [id]); return after;
        });
        return reply.code(editing ? 200 : 201).send(value);
      } });
    }
  }
  // UX-1312-05: grupos de la Auditoría por tarea (patrones LIKE sobre audit_events.action).
  const auditGroups = { sales: ['sale.%', 'order.%', 'shift.%', 'cash.%', 'pos.%', 'customer.%', 'loyalty.%', 'catalog.post./api/customers%', 'catalog.post./api/loyalty%'],
    inventory: ['catalog.%/api/warehouses%', 'catalog.%/api/transfers%', 'catalog.%/api/purchases%', 'catalog.%/api/suppliers%', 'agent.inventory_imported', 'agent.purchase_registered', 'agent.supplier_created'],
    catalog: ['catalog.%/api/products%', 'catalog.%/api/items%', 'catalog.excel_imported', 'agent.catalog_imported', 'agent.product_price_updated', 'seller.%', 'classification.%', 'projection.%'],
    access: ['session.%', 'user.%', 'setup.%', 'agent.created', 'agent.rotated', 'agent.access_updated'],
    settings: ['branch.%', 'warehouses.%', 'devices.%', 'backup.%', 'alegra_history.%', 'notification%', 'whatsapp%'] };
  app.get('/api/audit', { schema: routeSchema('/api/audit', 'get') }, async req => {
    const actor = await authenticate(pool, req); requireAdmin(actor);
    const q = req.query as { branchId?: string; before?: string; limit?: string; group?: keyof typeof auditGroups };
    if (q.branchId) requireAccess(actor, q.branchId, 'settings.manage');
    const limit = Number(q.limit ?? '30');
    // El orden usa a.id (número): "ORDER BY id" tomaría la columna id::text y dejaría #999 por encima de #1000.
    const result = await pool.query(`SELECT a.id::text,a.actor_id AS "actorId",u.name AS "actorName",a.actor_kind AS "actorKind",a.device_id AS "deviceId",
      a.branch_id AS "branchId",a.operation_id AS "operationId",a.action,a.occurred_at AS "occurredAt",a.received_at AS "receivedAt",a.reason,a.changes
      FROM audit_events a LEFT JOIN app_users u ON u.id=a.actor_id WHERE a.scope_branch_ids <@ $1::text[] AND ($2::text IS NULL OR a.branch_id=$2)
      AND ($3::bigint IS NULL OR a.id<$3::bigint) AND ($5::text[] IS NULL OR a.action LIKE ANY($5::text[])) ORDER BY a.id DESC LIMIT $4`,
      [actor.user.branch_ids, q.branchId ?? null, q.before ?? null, limit + 1, q.group ? auditGroups[q.group] : null]);
    const items = result.rows.slice(0, limit).map(row => ({ ...row, occurredAt: row.occurredAt.toISOString(), receivedAt: row.receivedAt.toISOString() }));
    return { items, nextCursor: result.rows.length > limit ? items.at(-1)?.id ?? null : null };
  });
  if (staticRoot) {
    // scripts/build-offline.ts deja junto a cada archivo de assets su versión .br y .gz; los demás se sirven del original.
    await app.register(serveStatic, { root: staticRoot, preCompressed: true, setHeaders: (response, sentPath) => {
      const path = sentPath.replace(/\.(br|gz)$/, '');
      if (path.endsWith('.html') || path.endsWith('sw.js')) response.header('Cache-Control', 'no-store');
      // Vite fingerprints every file under assets/, so a cached copy can never go stale.
      else if (/[\\/]assets[\\/][^\\/]+-[A-Za-z0-9_-]{8}\.(js|css|woff2?|svg|png)$/.test(path)) response.header('Cache-Control', 'public, max-age=31536000, immutable');
    } });
    app.get('/caja', (_req,reply)=>reply.sendFile('pos.html'));
    app.setNotFoundHandler((req, reply) => req.url.startsWith('/api/') ? reply.code(404).send({ code: 'not_found', message: 'Ruta no disponible.' }) : reply.sendFile('index.html'));
  }
  return app;
}
