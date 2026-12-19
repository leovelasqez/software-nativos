import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import fc from 'fast-check';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { startLocalPostgres, freePort } from '../../scripts/local-postgres.ts';
import { createApp } from '../../src/server/app.ts';
import { migrate } from '../../src/server/db.ts';
import { READ_ONLY_MCP_PATH, MCP_PATH } from '../../src/server/agent-mcp.ts';
import { propertyOptions } from '../property-options.ts';

// SDK 1.32.1's client .d.ts redeclares sessionId with explicit undefined, conflicting
// with exactOptionalPropertyTypes. Load its real runtime with the minimal transport
// contract used by this test; keep strict checking enabled for all project sources.
const { StreamableHTTPClientTransport } = createRequire(import.meta.url)('@modelcontextprotocol/sdk/client/streamableHttp.js') as {
  StreamableHTTPClientTransport: new (url: URL, options: { requestInit: RequestInit }) => Transport;
};

test('AC-010-05/06/07 — conexión MCP HTTP real de consulta y administración protegida', { timeout: 180_000 }, async t => {
  const db = await startLocalPostgres(resolve('.local/agent-mcp-' + randomUUID()), { password: randomBytes(32).toString('hex') });
  const port = await freePort(); const origin = `http://127.0.0.1:${port}`;
  const app = await createApp({ pool: db.pool, origin });
  const clients: Client[] = [];
  try {
    await migrate(db.pool); await app.listen({ port, host: '127.0.0.1' });
    const setup = await app.inject({ method: 'POST', url: '/api/setup', headers: { host: `127.0.0.1:${port}`, 'x-nativos-request': '1' }, payload: { name: 'Dueño MCP', login: 'mcp-owner', password: randomBytes(24).toString('base64url') } });
    assert.equal(setup.statusCode, 201, setup.body);
    const ownerId = setup.json().actorId as string;
    const admin = { host: `127.0.0.1:${port}`, cookie: `nativos_session=${setup.cookies[0]!.value}`, 'x-nativos-request': '1' };
    const create = await app.inject({ method: 'POST', url: '/api/agents/read-only', headers: admin, payload: { name: 'MCP Centro', branchIds: ['centro'], reason: 'Consulta sintética MCP' } });
    assert.equal(create.statusCode, 201, create.body);
    const agent = create.json() as { id: string; token: string; actions: string[] };
    assert.deepEqual(agent.actions, ['data.read']);
    await db.pool.query("INSERT INTO inventory_items(id,name,reference,kind,base_unit) VALUES('mcp-a','Insumo A','mcp-a','raw','unit'),('mcp-b','Insumo B','mcp-b','raw','unit')");
    await db.pool.query("INSERT INTO inventory_movements(id,item_id,warehouse_id,kind,quantity,reason) VALUES('mcp-stock','mcp-a','centro-venta','initial','7','Cantidad sintética')");
    await db.pool.query("INSERT INTO pos_shifts(id,device_id,branch_id,actor_id,opening_cash,opened_at) VALUES('mcp-shift','centro-caja','centro',$1,0,'2026-10-15T12:00:00Z')", [ownerId]);
    const sale = { id: 'mcp-sale', customer: { id: 'mcp-customer' }, lines: [{ productId: 'mcp-product' }], products: '1000', discount: '0', tipPaid: '0', shippingPaid: '0', cashApplied: '1000', payments: [{ method: 'cash', applied: '1000' }] };
    await db.pool.query("INSERT INTO pos_sales(id,order_id,shift_id,device_id,branch_id,actor_id,receipt_number,data,cash_applied,occurred_at,review_required) VALUES('mcp-sale','mcp-order','mcp-shift','centro-caja','centro',$1,'mcp-receipt',$2,'1000','2026-10-15T13:00:00Z',false)", [ownerId, JSON.stringify(sale)]);
    async function connect(token: string, path = READ_ONLY_MCP_PATH) {
      const client = new Client({ name: 'nativos-acceptance', version: '1.0.0' }); clients.push(client);
      await client.connect(new StreamableHTTPClientTransport(new URL(origin + path), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
      return client;
    }
    const client = await connect(agent.token);
    const parse = (result: Awaited<ReturnType<Client['callTool']>>) => {
      const content = result.content as { type: string; text: string }[];
      return JSON.parse(content[0]!.text);
    };
    await t.test('AC-010-05: SDK inicializa, notifica y descubre consultas con esquemas completos', async () => {
      const { tools } = await client.listTools();
      assert.equal(tools.length, 6); assert.ok(tools.every(tool => tool.annotations?.readOnlyHint));
      assert.ok(!tools.some(tool => tool.name.includes('import')));
      const report = tools.find(tool => tool.name === 'nativos_report_get')!;
      assert.ok(report.inputSchema.properties?.from); assert.ok(report.inputSchema.properties?.limit);
      const context = parse(await client.callTool({ name: 'nativos_context_get', arguments: {} }));
      assert.deepEqual(context.branches.map((branch: { id: string }) => branch.id), ['centro']);
      assert.equal(context.branches[0].lastSynchronizedAt, null); assert.ok(context.branches[0].warehouses.every((warehouse: { id: string }) => warehouse.id.startsWith('centro')));
      const first = parse(await client.callTool({ name: 'nativos_inventory_list', arguments: { branchId: 'centro', limit: 1 } }));
      assert.equal(first.items.length, 1); assert.ok(first.nextCursor);
      const second = parse(await client.callTool({ name: 'nativos_inventory_list', arguments: { branchId: 'centro', limit: '1', after: first.nextCursor } }));
      assert.notEqual(second.items[0].id, first.items[0].id); assert.doesNotMatch(JSON.stringify(first), /cost|token|hash/i);
      for (const name of ['nativos_products_list', 'nativos_recipes_list', 'nativos_movements_list']) assert.notEqual((await client.callTool({ name, arguments: { branchId: 'centro' } })).isError, true);
    });
    await t.test('AC-010-05: informes filtran fechas de Colombia, producto, cliente y medio', async () => {
      const args = { branchId: 'centro', kind: 'sales', from: '2026-10-15', to: '2026-10-15', productId: 'mcp-product', customerId: 'mcp-customer', paymentMethod: 'cash', limit: 1 };
      const report = parse(await client.callTool({ name: 'nativos_report_get', arguments: args }));
      assert.equal(report.items.length, 1); assert.equal(report.items[0].id, 'mcp-sale'); assert.equal(report.context.from, args.from);
      assert.equal(report.context.lastSynchronizedAt.centro, null);
      const empty = parse(await client.callTool({ name: 'nativos_report_get', arguments: { ...args, from: '2026-10-14', to: '2026-10-14' } }));
      assert.equal(empty.items.length, 0);
      // Ventas por producto: el producto vendido ese día cuenta la venta; el día anterior sale sin ventas.
      const byProduct = parse(await client.callTool({ name: 'nativos_report_get', arguments: { branchId: 'centro', kind: 'products', from: args.from, to: args.to, productId: 'mcp-product' } }));
      assert.deepEqual(byProduct.items.map((row: { id: string; saleCount: number }) => [row.id, row.saleCount]), [['mcp-product', 1]]);
      const quietDay = parse(await client.callTool({ name: 'nativos_report_get', arguments: { branchId: 'centro', kind: 'products', from: '2026-10-14', to: '2026-10-14', status: 'sold' } }));
      assert.equal(quietDay.summary.sold, 0); assert.deepEqual(quietDay.items, []);
      const all = parse(await client.callTool({ name: 'nativos_report_get', arguments: { branchId: 'all', kind: 'sales' } }));
      assert.deepEqual(all.context.branchIds, ['centro']);
      for (const arguments_ of [{ ...args, from: '2026-02-30' }, { ...args, sql: 'SELECT 1' }, { ...args, limit: 101 }, { ...args, supplierId: 'supplier' }])
        assert.equal((await client.callTool({ name: 'nativos_report_get', arguments: arguments_ })).isError, true);
    });
    await t.test('AC-010-06: sucursal, compras y escritura denegadas sin efectos comerciales', async () => {
      const before = (await db.pool.query('SELECT count(*) FROM inventory_movements')).rows[0].count;
      assert.equal((await client.callTool({ name: 'nativos_inventory_list', arguments: { branchId: 'milan' } })).isError, true);
      assert.equal((await client.callTool({ name: 'nativos_report_get', arguments: { branchId: 'centro', kind: 'purchases' } })).isError, true);
      assert.equal((await client.callTool({ name: 'nativos_inventory_import_confirm', arguments: {} })).isError, true);
      const privileged = await app.inject({ method: 'POST', url: '/api/agents', headers: admin, payload: { name: 'MCP amplio', branchIds: ['centro'], actions: ['data.read', 'inventory.manage'], reason: 'Verificación de endpoint de consulta' } });
      const wide = await connect(privileged.json().token);
      assert.equal((await wide.listTools()).tools.length, 6);
      assert.equal((await wide.callTool({ name: 'nativos_inventory_import_confirm', arguments: { previewFingerprint: 'x' } })).isError, true);
      const legacy = await connect(privileged.json().token, MCP_PATH);
      assert.ok((await legacy.listTools()).tools.some(tool => tool.name === 'nativos_inventory_import_confirm'));
      // Regresión 98fdc7c: las herramientas de importación se publicaban con un esquema vacío y cualquier
      // argumento llegaba a la API. Para todo lote al que le falte un campo obligatorio o que traiga uno
      // desconocido, MCP responde invalid_arguments sin registrar nada.
      const template = { kind: 'inventory', operationId: randomUUID(), branchId: 'centro', reason: 'Ajuste sintético',
        rows: [{ row: 2, kind: 'entry', itemId: 'mcp-a', warehouseId: 'centro-venta', quantity: '1', unit: 'unit', reason: 'Entrada sintética' }],
        previewFingerprint: 'a'.repeat(64) };
      const imports = async () => (await db.pool.query('SELECT count(*) FROM agent_inventory_imports')).rows[0].count;
      const importsBefore = await imports();
      await fc.assert(fc.asyncProperty(
        fc.constantFrom('nativos_inventory_import_preview', 'nativos_inventory_import_confirm'),
        fc.subarray(['kind', 'operationId', 'branchId', 'reason', 'rows', 'previewFingerprint'] as const),
        fc.option(fc.tuple(fc.stringMatching(/^[a-zA-Z]{1,12}$/).filter(key => !Object.hasOwn(template, key)), fc.jsonValue()), { nil: null }),
        async (name, removed, extra) => {
          const args: Record<string, unknown> = { ...template };
          if (name.endsWith('preview')) delete args.previewFingerprint;
          for (const key of removed) delete args[key];
          if (extra) args[extra[0]] = extra[1];
          const lacksRequired = removed.some(key => key !== 'previewFingerprint' || name.endsWith('confirm'));
          fc.pre(lacksRequired || extra !== null);
          // Un valor con clave "__proto__" lo rechaza Fastify antes de llegar a MCP (400 invalid_request): también sin efectos.
          let result;
          try { result = await legacy.callTool({ name, arguments: args }); }
          catch (error) { if (JSON.stringify(extra?.[1] ?? null).includes('"__proto__"')) { assert.match(String(error), /invalid_request/); return; } throw error; }
          assert.equal(result.isError, true);
          assert.equal(parse(result).code, 'invalid_arguments');
        }), propertyOptions(40));
      assert.equal(await imports(), importsBefore);
      assert.equal((await db.pool.query('SELECT count(*) FROM inventory_movements')).rows[0].count, before);
    });
    await t.test('AC-010-05/07: Bearer obligatorio, origen/host/CSRF protegidos y secretos ausentes', async () => {
      const list = await app.inject({ method: 'GET', url: '/api/agents', headers: admin });
      assert.equal(list.statusCode, 200); assert.ok(list.json().items.some((item: { id: string }) => item.id === agent.id));
      assert.doesNotMatch(list.body, /token|hash|password/i);
      assert.equal((await app.inject({ method: 'POST', url: '/api/agents/read-only', headers: admin, payload: { name: 'No', branchIds: ['centro'], actions: ['inventory.manage'], reason: 'Intento' } })).statusCode, 400);
      const rpc = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
      const bearer = { host: admin.host, authorization: `Bearer ${agent.token}`, accept: 'application/json, text/event-stream' };
      for (const path of [MCP_PATH, READ_ONLY_MCP_PATH]) {
        assert.equal((await app.inject({ method: 'POST', url: path, headers: { ...admin, accept: bearer.accept }, payload: rpc })).statusCode, 401);
        assert.equal((await app.inject({ method: 'POST', url: path, headers: { ...bearer, origin: 'https://otro.example' }, payload: rpc })).statusCode, 403);
        assert.equal((await app.inject({ method: 'POST', url: path, headers: { ...bearer, host: 'otro.example' }, payload: rpc })).statusCode, 403);
        assert.equal((await app.inject({ method: 'GET', url: path, headers: bearer })).statusCode, 405);
        assert.equal((await app.inject({ method: 'DELETE', url: path, headers: bearer })).statusCode, 405);
      }
      assert.equal((await app.inject({ method: 'POST', url: '/api/logout', headers: { host: admin.host, cookie: admin.cookie }, payload: {} })).statusCode, 403);
      const password = randomBytes(24).toString('base64url');
      const cashier = await app.inject({ method: 'POST', url: '/api/users', headers: admin, payload: { name: 'Cajero MCP', login: 'mcp-cashier', password, role: 'cashier', branchIds: ['centro'], reason: 'Prueba sintética de permisos' } });
      assert.equal(cashier.statusCode, 201, cashier.body);
      const login = await app.inject({ method: 'POST', url: '/api/login', headers: admin, payload: { login: 'mcp-cashier', password } });
      const cashierHeaders = { ...admin, cookie: `nativos_session=${login.cookies[0]!.value}` };
      assert.equal((await app.inject({ method: 'GET', url: '/api/agents', headers: cashierHeaders })).statusCode, 403);
      assert.equal((await app.inject({ method: 'POST', url: '/api/agents/read-only', headers: cashierHeaders, payload: { name: 'No permitido', branchIds: ['centro'], reason: 'Prueba' } })).statusCode, 403);
      const access = { branchIds: ['centro'], actions: ['data.read', 'inventory.manage'], reason: 'Prueba de permisos' };
      const editAgent = (headers: typeof admin) => app.inject({ method: 'PUT', url: `/api/agents/${agent.id}/access`, headers, payload: access });
      assert.equal((await editAgent(cashierHeaders)).statusCode, 403);
      await db.pool.query("UPDATE app_users SET branch_ids=ARRAY['milan'] WHERE id=$1", [ownerId]);
      assert.equal((await app.inject({ method: 'GET', url: '/api/agents', headers: admin })).json().items.length, 0);
      assert.equal((await app.inject({ method: 'POST', url: `/api/agents/${agent.id}/rotate`, headers: admin, payload: { reason: 'Fuera de alcance' } })).statusCode, 403);
      assert.equal((await editAgent(admin)).statusCode, 403);
      await db.pool.query("UPDATE app_users SET branch_ids=ARRAY['centro','milan'] WHERE id=$1", [ownerId]);
    });
    await t.test('el dueño concede y retira escritura por MCP con lotes idempotentes y precio versionado', async () => {
      const writable = await connect(agent.token, MCP_PATH);
      const call = (name: string, args: Record<string, unknown>) => writable.callTool({ name, arguments: args });
      const url = `/api/agents/${agent.id}/access`;
      const updateAccess = (branchIds: string[], actions: string[]) => app.inject({ method: 'PUT', url, headers: admin,
        payload: { branchIds, actions, reason: 'Cambio sintético de permisos' } });
      const actions = ['data.read', 'inventory.manage', 'product.create', 'recipe.create', 'product.price.write'];
      const writeTool = 'nativos_product_price_update';
      assert.equal((await writable.listTools()).tools.length, 6);
      assert.equal(parse(await call(writeTool, {})).code, 'forbidden');
      const tooNarrow = await updateAccess(['centro'], actions);
      assert.equal(tooNarrow.statusCode, 403);
      assert.equal(tooNarrow.json().code, 'shared_price_scope');
      assert.equal((await updateAccess(['centro', 'milan'], [...actions, 'settings.manage'])).statusCode, 400);
      const granted = await updateAccess(['centro', 'milan'], actions);
      assert.equal(granted.statusCode, 200, granted.body);
      assert.doesNotMatch(granted.body, /token|hash|password/i);
      const { tools } = await writable.listTools();
      assert.ok(tools.find(tool => tool.name === writeTool)?.inputSchema.properties?.expectedVersion);
      assert.ok(tools.find(tool => tool.name === 'nativos_inventory_import_confirm')?.inputSchema.required?.includes('previewFingerprint'));
      assert.equal((await client.listTools()).tools.length, 6);
      assert.equal(parse(await client.callTool({ name: writeTool, arguments: {} })).code, 'forbidden');

      const inventory = { kind: 'inventory', operationId: randomUUID(), branchId: 'centro', reason: 'Ajuste sintético',
        rows: [{ row: 2, kind: 'adjustment_out', itemId: 'mcp-a', warehouseId: 'centro-venta', quantity: '2', unit: 'unit', reason: 'Diferencia de conteo' }] };
      const wrongWarehouse = { ...inventory, rows: [{ ...inventory.rows[0], warehouseId: 'milan-venta' }] };
      assert.equal(parse(await call('nativos_inventory_import_preview', wrongWarehouse)).errors[0].code, 'branch_denied');
      const preview = parse(await call('nativos_inventory_import_preview', inventory));
      assert.equal(preview.valid, true);
      assert.equal((await db.pool.query('SELECT count(*) FROM agent_inventory_imports')).rows[0].count, '0');
      assert.equal(parse(await call('nativos_inventory_import_confirm', inventory)).code, 'invalid_arguments');
      const confirmation = { ...inventory, previewFingerprint: preview.previewFingerprint };
      const imported = parse(await call('nativos_inventory_import_confirm', confirmation));
      assert.equal(imported.movements[0].baseQuantity, '-2');
      assert.deepEqual(parse(await call('nativos_inventory_import_confirm', confirmation)), imported);
      const stock = parse(await call('nativos_inventory_list', { branchId: 'centro' }));
      assert.equal(stock.items.find((item: { id: string }) => item.id === 'centro-venta:mcp-a').quantity, '5.000000');

      const catalog = { kind: 'catalog', operationId: randomUUID(), branchId: 'centro', reason: 'Migración de prueba',
        rows: [{ row: 2, product: { name: 'Bebida MCP', reference: 'mcp-drink', category: 'Bebidas', presentation: 'Vaso', type: 'prepared', price: '3500', tax: null, description: 'Producto sintético' },
          recipe: { name: 'Receta MCP', instructions: '', lines: [{ id: 'base', itemId: 'mcp-a', quantity: '1', unit: 'unit', conversion: null, kind: 'ingredient' }], options: [] } }] };
      const catalogPreview = parse(await call('nativos_catalog_import_preview', catalog));
      assert.equal(catalogPreview.valid, true);
      const migrated = parse(await call('nativos_catalog_import_confirm', { ...catalog, previewFingerprint: catalogPreview.previewFingerprint }));
      const productId = migrated.products[0].productId as string;
      const price = { operationId: randomUUID(), branchId: 'centro', productId, expectedVersion: 1, price: '4200', reason: 'Cambio de precio sintético' };
      assert.equal(parse(await call(writeTool, { ...price, price: -1 })).code, 'invalid_arguments');
      const changed = parse(await call(writeTool, price));
      assert.deepEqual(changed, { operationId: price.operationId, productId, previousPrice: '3500', price: '4200', version: 2 });
      assert.deepEqual(parse(await call(writeTool, price)), changed);
      assert.equal(parse(await call(writeTool, { ...price, price: '4300' })).code, 'operation_conflict');
      assert.equal(parse(await call(writeTool, { ...price, operationId: randomUUID() })).code, 'version_conflict');
      const product = parse(await call('nativos_products_list', { branchId: 'milan', q: 'mcp-drink' })).items[0];
      assert.equal(product.price, '4200');
      assert.equal(product.activeRecipeVersion, 1);
      assert.equal(product.sellable, true);
      const versions = await db.pool.query("SELECT version,data->>'price' AS price FROM product_versions WHERE product_id=$1 ORDER BY version", [productId]);
      assert.deepEqual(versions.rows, [{ version: 1, price: '3500' }, { version: 2, price: '4200' }]);
      const audited = await db.pool.query("SELECT actor_kind,actor_id,reason,changes FROM audit_events WHERE action='agent.product_price_updated'");
      assert.deepEqual(audited.rows, [{ actor_kind: 'agent', actor_id: agent.id, reason: price.reason, changes: changed }]);

      await db.pool.query("INSERT INTO branches(id,name) VALUES('mcp-other','Sucursal sintética adicional')");
      try {
        const denied = parse(await call(writeTool, { ...price, expectedVersion: 2, operationId: randomUUID() }));
        assert.equal(denied.code, 'shared_price_scope');
      } finally { await db.pool.query("DELETE FROM branches WHERE id='mcp-other'"); }
      assert.equal((await updateAccess(['centro'], ['data.read'])).statusCode, 200);
      assert.equal((await writable.listTools()).tools.length, 6);
      assert.equal(parse(await call(writeTool, price)).code, 'forbidden');
    });
    await t.test('proveedores y compras se registran solo en el MCP completo con los permisos de la sucursal', async t => {
      const writable = await connect(agent.token, MCP_PATH);
      const call = (name: string, args: Record<string, unknown>) => writable.callTool({ name, arguments: args });
      const updateAccess = async (actions: string[]) => {
        const response = await app.inject({ method: 'PUT', url: `/api/agents/${agent.id}/access`, headers: admin,
          payload: { branchIds: ['centro'], actions, reason: 'Prueba sintética de compras' } });
        assert.equal(response.statusCode, 200, response.body);
      };
      const headers = { host: admin.host, authorization: `Bearer ${agent.token}`, 'x-nativos-request': '1' };
      const post = (url: string, payload: object) => app.inject({ method: 'POST', url, headers, payload });
      const paths = { suppliers: '/api/agent/v1/suppliers', preview: '/api/agent/v1/purchases/preview', confirm: '/api/agent/v1/purchases' };
      const names = { suppliers: 'nativos_suppliers_list', create: 'nativos_supplier_create', preview: 'nativos_purchase_preview', confirm: 'nativos_purchase_confirm' };
      const supplierArgs = { branchId: 'centro', operationId: randomUUID(), name: 'Insumos Sintéticos', nit: '900.123.456-7', phone: '3001234567' };
      const purchase = {
        branchId: 'centro', operationId: randomUUID(), warehouseId: 'centro-venta', supplierId: 'no-registrado',
        invoiceNumber: ' FV-001 ', purchasedOn: '2026-10-15', paymentMethod: 'transferencia', paymentStatus: 'paid',
        currency: 'COP', notes: 'Anotación privada de la factura sintética', total: '8.01',
        lines: [
          { itemId: 'mcp-purchase-raw', quantity: '2.500001', unitPrice: '2.000001', lineTotal: '5' },
          { itemId: 'mcp-purchase-finished', quantity: '1', unitPrice: '3', lineTotal: '3.01' }
        ]
      };
      const confirmArgs = { ...purchase, previewFingerprint: '0'.repeat(64) };
      const listArgs = { branchId: 'centro' };
      const getSuppliers = () => app.inject({ method: 'GET', url: paths.suppliers + '?branchId=centro', headers });
      assert.equal((await getSuppliers()).statusCode, 403);
      for (const [name, args] of [[names.suppliers, listArgs], [names.create, supplierArgs], [names.preview, purchase], [names.confirm, confirmArgs]] as const) {
        const denied = await call(name, args);
        assert.equal(denied.isError, true);
        assert.equal(parse(denied).code, 'forbidden');
      }
      await updateAccess(['purchase.read']);
      assert.deepEqual((await writable.listTools()).tools.map(tool => tool.name), [names.suppliers]);
      assert.equal((await getSuppliers()).statusCode, 200);
      for (const [path, args] of [[paths.suppliers, supplierArgs], [paths.preview, purchase], [paths.confirm, confirmArgs]] as const) {
        const denied = await post(path, args);
        assert.equal(denied.statusCode, 403, denied.body);
        assert.equal(denied.json().code, 'forbidden');
      }
      await updateAccess(['data.read', 'purchase.read', 'purchase.write']);
      assert.equal((await writable.listTools()).tools.filter(tool => Object.values(names).includes(tool.name)).length, 4);
      assert.ok((await writable.listTools()).tools.find(tool => tool.name === names.confirm)?.inputSchema.required?.includes('previewFingerprint'));
      assert.equal((await client.listTools()).tools.length, 6);
      for (const name of Object.values(names)) {
        const denied = await client.callTool({ name, arguments: {} });
        assert.equal(denied.isError, true);
        assert.equal(parse(denied).code, 'forbidden');
      }

      const stockForRawItem = async () => {
        const stock = parse(await call('nativos_inventory_list', listArgs));
        return stock.items.find((item: { id: string }) => item.id === 'centro-venta:mcp-purchase-raw').quantity;
      };
      await db.pool.query(`INSERT INTO inventory_items(id,name,reference,kind,base_unit) VALUES
        ('mcp-purchase-raw','Insumo de compra','mcp-purchase-raw','raw','g'),
        ('mcp-purchase-finished','Producto de compra','mcp-purchase-finished','finished','unit')`);
      assert.equal((await post(paths.suppliers, { ...supplierArgs, branchId: 'milan' })).statusCode, 403);
      assert.equal(parse(await call(names.suppliers, { branchId: 'milan' })).code, 'forbidden');
      const supplier = parse(await call(names.create, supplierArgs));
      assert.deepEqual(supplier, { id: supplier.id, operationId: supplierArgs.operationId, name: supplierArgs.name, nit: supplierArgs.nit, phone: supplierArgs.phone });
      assert.deepEqual(parse(await call(names.create, supplierArgs)), supplier);
      assert.equal(parse(await call(names.create, { ...supplierArgs, name: 'Nombre distinto' })).code, 'operation_conflict');
      for (const q of ['sintéticos', '9001234567']) {
        const found = parse(await call(names.suppliers, { ...listArgs, q }));
        assert.deepEqual(found.items, [{ id: supplier.id, name: supplier.name, nit: supplier.nit, phone: supplier.phone }]);
      }
      const existing = await app.inject({ method: 'POST', url: '/api/suppliers', headers: admin, payload: {
        branchId: 'centro', operationId: randomUUID(), name: 'Proveedor creado en la web', document: '800010203-4', reason: 'Alta sintética de proveedor'
      } });
      assert.equal(existing.statusCode, 200, existing.body);
      const page = parse(await call(names.suppliers, { ...listArgs, limit: 1 }));
      const next = parse(await call(names.suppliers, { ...listArgs, limit: 1, after: page.nextCursor }));
      assert.deepEqual(new Set([page.items[0].id, next.items[0].id]), new Set([supplier.id, existing.json().id]));
      assert.equal(next.nextCursor, null);

      purchase.supplierId = supplier.id;
      assert.equal((await post(paths.preview, { ...purchase, branchId: 'milan' })).statusCode, 403);
      const wrongReferences = parse(await call(names.preview, { ...purchase, warehouseId: 'milan-venta', supplierId: 'no-registrado', purchasedOn: '2026-02-30' }));
      assert.equal(wrongReferences.valid, false);
      assert.equal(wrongReferences.previewFingerprint, null);
      assert.deepEqual(wrongReferences.errors.map((error: { code: string }) => error.code), ['invalid_date', 'invalid_warehouse', 'invalid_supplier']);
      const wrongLines = parse(await call(names.preview, { ...purchase, total: '13.01', lines: [
        { ...purchase.lines[0], quantity: '0' }, { ...purchase.lines[1], unitPrice: '-1' },
        { itemId: 'no-registrado', quantity: '1', unitPrice: '5', lineTotal: '5' }
      ] }));
      assert.equal(wrongLines.valid, false);
      assert.deepEqual(wrongLines.errors.map((error: { line: number; code: string }) => [error.line, error.code]), [[1, 'invalid_line'], [2, 'invalid_line'], [3, 'invalid_item']]);
      const wrongTotal = parse(await call(names.preview, { ...purchase, total: '8.02', lines: [
        purchase.lines[0], { ...purchase.lines[1], lineTotal: '4' }
      ] }));
      assert.deepEqual(wrongTotal.errors.map((error: { line: number; code: string }) => [error.line, error.code]), [[2, 'line_total_mismatch'], [0, 'total_mismatch']]);
      assert.equal(parse(await call(names.preview, { ...purchase, currency: 'USD' })).code, 'invalid_arguments');

      const duplicateArgs = { ...purchase, operationId: randomUUID(), invoiceNumber: 'fv-001' };
      const duplicatePreview = parse(await call(names.preview, duplicateArgs));
      const preview = parse(await call(names.preview, purchase));
      assert.equal(duplicatePreview.valid, true);
      assert.equal(preview.valid, true);
      assert.match(preview.previewFingerprint, /^[a-f0-9]{64}$/);
      assert.deepEqual(preview.errors, []);
      assert.deepEqual(preview.totals, { currency: 'COP', total: '8.000005', declaredTotal: '8.01', declaredLinesTotal: '8.01' });
      assert.equal(preview.lines[0].unit, 'g');
      assert.equal((await db.pool.query('SELECT count(*) FROM purchases')).rows[0].count, '0');
      assert.equal(await stockForRawItem(), '0.000000');
      assert.equal(parse(await call(names.confirm, purchase)).code, 'invalid_arguments');
      const confirmation = { ...purchase, previewFingerprint: preview.previewFingerprint };
      assert.equal(parse(await call(names.confirm, { ...confirmation, notes: 'Edición después de la vista previa' })).code, 'preview_mismatch');
      const [confirmed, replay] = (await Promise.all([call(names.confirm, confirmation), call(names.confirm, confirmation)])).map(parse);
      assert.deepEqual(replay, confirmed);
      assert.equal(confirmed.operationId, purchase.operationId);
      assert.equal(confirmed.invoiceNumber, 'FV-001');
      assert.equal(confirmed.paidAmount, purchase.total);
      assert.equal(confirmed.notes, purchase.notes);
      assert.equal(await stockForRawItem(), '2.500001');
      const duplicate = await post(paths.confirm, { ...duplicateArgs, previewFingerprint: duplicatePreview.previewFingerprint });
      assert.equal(duplicate.statusCode, 409, duplicate.body);
      assert.equal(duplicate.json().code, 'duplicate_invoice');
      assert.equal(parse(await call(names.preview, duplicateArgs)).code, 'duplicate_invoice');
      const operationConflict = { ...purchase, invoiceNumber: 'FV-002' };
      const conflictPreview = parse(await call(names.preview, operationConflict));
      assert.equal(parse(await call(names.confirm, { ...operationConflict, previewFingerprint: conflictPreview.previewFingerprint })).code, 'operation_conflict');

      const pending = { ...purchase, operationId: randomUUID(), supplierId: existing.json().id, paymentStatus: 'pending' };
      const pendingPreview = parse(await call(names.preview, pending));
      assert.equal(pendingPreview.valid, true);
      const pendingResult = parse(await call(names.confirm, { ...pending, previewFingerprint: pendingPreview.previewFingerprint }));
      assert.equal(pendingResult.paymentStatus, 'pending');
      assert.equal(pendingResult.declaredTotal, purchase.total);
      assert.equal(pendingResult.paidAmount, '0');
      assert.equal(await stockForRawItem(), '5.000002');
      const stored = await db.pool.query(`SELECT p.paid_amount::text,p.purchased_on::text,l.unit_price::text,l.line_total::text,
        p.data->>'paymentStatus' AS status FROM purchases p JOIN purchase_lines l ON p.id=l.purchase_id
        WHERE l.item_id='mcp-purchase-raw' ORDER BY p.paid_amount`);
      assert.deepEqual(stored.rows, [
        { paid_amount: '0.000000', purchased_on: purchase.purchasedOn, unit_price: '2.000001', line_total: '5.000005', status: 'pending' },
        { paid_amount: '8.010000', purchased_on: purchase.purchasedOn, unit_price: '2.000001', line_total: '5.000005', status: 'paid' }
      ]);
      const shown = await app.inject({ method: 'GET', url: '/api/purchases?branchId=centro', headers: admin });
      assert.deepEqual(shown.json().items.map((item: { id: string }) => item.id), [confirmed.id]);
      const readOnlyReport = parse(await client.callTool({ name: 'nativos_report_get', arguments: { ...listArgs, kind: 'purchases' } }));
      assert.equal(readOnlyReport.items.find((item: { id: string }) => item.id === pendingResult.id).paidAmount, '0.000000');
      const readOnlyMovements = parse(await client.callTool({ name: 'nativos_movements_list', arguments: listArgs }));
      assert.equal(readOnlyMovements.items.filter((item: { kind: string }) => item.kind === 'purchase').length, 4);
      assert.doesNotMatch(JSON.stringify([readOnlyReport, readOnlyMovements]), /unitPrice|lineTotal|unitCost|Anotación privada/);
      const events = await db.pool.query(`SELECT action,actor_id,actor_kind,branch_id,changes FROM audit_events
        WHERE action IN ('agent.supplier_created','agent.purchase_registered') ORDER BY id`);
      assert.deepEqual(events.rows.map(row => [row.action, row.actor_id, row.actor_kind, row.branch_id, row.changes.agentName, row.changes.operationId]), [
        ['agent.supplier_created', agent.id, 'agent', 'centro', 'MCP Centro', supplierArgs.operationId],
        ['agent.purchase_registered', agent.id, 'agent', 'centro', 'MCP Centro', purchase.operationId],
        ['agent.purchase_registered', agent.id, 'agent', 'centro', 'MCP Centro', pending.operationId]
      ]);
      await t.test('gastos puros y facturas mixtas comparten registro y deduplicación', async () => {
        const expense = {
          branchId: 'centro', operationId: randomUUID(), supplierId: supplier.id, invoiceNumber: 'SERV-001',
          purchasedOn: '2026-10-15', paymentMethod: 'transferencia', paymentStatus: 'pending', currency: 'COP', total: '1200',
          expenseLines: [{ concept: 'Arrendamiento de octubre', category: 'Arriendo', lineTotal: '1200' }]
        };
        const badExpense = parse(await call(names.preview, { ...expense, expenseLines: [{ concept: ' ', category: ' ', lineTotal: '0' }] }));
        assert.equal(badExpense.valid, false);
        assert.deepEqual(badExpense.errors.map((error: { line: number; code: string }) => [error.line, error.code]), [
          [1, 'invalid_expense_concept'], [1, 'invalid_expense_category'], [1, 'invalid_line_total']
        ]);
        const expensePreview = parse(await call(names.preview, expense));
        assert.equal(expensePreview.valid, true);
        assert.equal(expensePreview.totals.inventoryTotal, '0');
        assert.equal(expensePreview.totals.expenseTotal, '1200');
        const expenseConfirmation = { ...expense, previewFingerprint: expensePreview.previewFingerprint };
        const registeredExpense = parse(await call(names.confirm, expenseConfirmation));
        assert.equal(registeredExpense.warehouseId, null);
        assert.equal(registeredExpense.paidAmount, '0');
        assert.deepEqual(registeredExpense.lines, []);
        assert.deepEqual(registeredExpense.expenseLines, expense.expenseLines);
        assert.deepEqual(parse(await call(names.confirm, expenseConfirmation)), registeredExpense);
        assert.equal(await stockForRawItem(), '5.000002');

        const mixed = {
          ...expense, operationId: randomUUID(), invoiceNumber: 'MIX-001', purchasedOn: '2026-10-16', paymentStatus: 'paid', total: '105',
          expenseLines: [{ concept: 'Arriendo de equipo', category: ' arriendo ', lineTotal: '30' },
            { concept: 'Mantenimiento', category: 'Servicios', lineTotal: '70' }],
          lines: [purchase.lines[0]!]
        };
        const missingWarehouse = parse(await call(names.preview, mixed));
        assert.equal(missingWarehouse.errors[0].code, 'warehouse_required');
        const mixedArgs = { ...mixed, warehouseId: purchase.warehouseId };
        const mixedPreview = parse(await call(names.preview, mixedArgs));
        assert.equal(mixedPreview.valid, true);
        assert.deepEqual(mixedPreview.totals, {
          currency: 'COP', total: '105.000005', declaredTotal: '105', declaredLinesTotal: '105', inventoryTotal: '5.000005', expenseTotal: '100'
        });
        const registeredMixed = parse(await call(names.confirm, { ...mixedArgs, previewFingerprint: mixedPreview.previewFingerprint }));
        assert.equal(registeredMixed.paidAmount, '105');
        assert.equal(await stockForRawItem(), '7.500003');
        const movements = await db.pool.query('SELECT purchase_id AS id FROM inventory_movements WHERE purchase_id=ANY($1::text[])',
          [[registeredExpense.id, registeredMixed.id]]);
        assert.deepEqual(movements.rows, [{ id: registeredMixed.id }]);
        assert.equal(parse(await call(names.preview, { ...mixedArgs, operationId: randomUUID(), invoiceNumber: expense.invoiceNumber })).code, 'duplicate_invoice');
        const mixedHistory = await app.inject({ method: 'GET', url: '/api/purchases?branchId=centro', headers: admin });
        assert.equal(mixedHistory.json().items.find((item: { id: string }) => item.id === registeredMixed.id).expenseLines[0].category, 'arriendo');

        const expenseReportPath = '/api/reports/expenses?branchId=centro';
        const expenseReportResponse = await app.inject({ method: 'GET', url: expenseReportPath, headers: admin });
        assert.equal(expenseReportResponse.statusCode, 200, expenseReportResponse.body);
        const expenseReport = expenseReportResponse.json() as { totals: Record<string, string>; items: { id: string; category: string }[] };
        assert.deepEqual(expenseReport.totals, { amount: '1300', paidAmount: '100', pendingAmount: '1200' });
        assert.deepEqual(expenseReport.items.map(({ id: _id, ...item }) => item).sort((a, b) => a.category.localeCompare(b.category)), [
          { branchId: 'centro', category: 'Arriendo', amount: '1230', paidAmount: '30', pendingAmount: '1200', entries: [
            // Detalle por gasto (Leo, 17-12-2026): lo más reciente primero.
            { purchasedOn: '2026-10-16', supplier: 'Insumos Sintéticos', concept: 'Arriendo de equipo', paymentMethod: 'transferencia', paymentStatus: 'paid', lineTotal: '30' },
            { purchasedOn: '2026-10-15', supplier: 'Insumos Sintéticos', concept: 'Arrendamiento de octubre', paymentMethod: 'transferencia', paymentStatus: 'pending', lineTotal: '1200' }] },
          { branchId: 'centro', category: 'Servicios', amount: '70', paidAmount: '70', pendingAmount: '0', entries: [
            { purchasedOn: '2026-10-16', supplier: 'Insumos Sintéticos', concept: 'Mantenimiento', paymentMethod: 'transferencia', paymentStatus: 'paid', lineTotal: '70' }] }
        ]);
        const dailyReport = (await app.inject({ method: 'GET', url: expenseReportPath + '&from=2026-10-16&to=2026-10-16', headers: admin })).json();
        assert.deepEqual(dailyReport.totals, { amount: '100', paidAmount: '100', pendingAmount: '0' });
        assert.equal((await app.inject({ method: 'GET', url: '/api/reports/expenses/export?branchId=centro', headers: admin })).statusCode, 200);
        assert.equal((await app.inject({ method: 'GET', url: expenseReportPath, headers })).statusCode, 401);
        assert.equal((await app.inject({ method: 'GET', url: '/api/agent/v1/reports/expenses?branchId=centro', headers })).statusCode, 404);
        const publicReport = parse(await client.callTool({ name: 'nativos_report_get', arguments: { ...listArgs, kind: 'purchases' } }));
        assert.ok(!publicReport.items.some((item: { id: string }) => item.id === registeredExpense.id));
        assert.doesNotMatch(JSON.stringify(publicReport), /expenseLines|Arriendo|Mantenimiento/);

        // Factura mal registrada: se anula desde Administración y se registra de nuevo con el mismo número.
        const voided = await app.inject({ method: 'POST', url: `/api/purchases/${registeredMixed.id}/void`, headers: admin,
          payload: { branchId: 'centro', operationId: randomUUID(), reason: 'Factura registrada con datos errados' } });
        assert.equal(voided.statusCode, 200, voided.body);
        assert.equal(await stockForRawItem(), '5.000002');
        assert.deepEqual((await app.inject({ method: 'GET', url: expenseReportPath + '&from=2026-10-16&to=2026-10-16', headers: admin })).json().totals,
          { amount: '0', paidAmount: '0', pendingAmount: '0' });
        const corrected = { ...mixedArgs, operationId: randomUUID(), total: '35', expenseLines: [mixed.expenseLines[0]!] };
        const correctedPreview = parse(await call(names.preview, corrected));
        assert.equal(correctedPreview.valid, true, JSON.stringify(correctedPreview));
        const registeredAgain = parse(await call(names.confirm, { ...corrected, previewFingerprint: correctedPreview.previewFingerprint }));
        assert.equal(registeredAgain.invoiceNumber, 'MIX-001');
        assert.equal(await stockForRawItem(), '7.500003');
        assert.equal(parse(await call(names.preview, { ...corrected, operationId: randomUUID() })).code, 'duplicate_invoice');
      });
      await updateAccess(['data.read']);
      assert.equal((await post(paths.confirm, confirmation)).statusCode, 403);
    });
    await t.test('AC-010-07: renovación y revocación invalidan clientes ya conectados', async () => {
      const rotated = await app.inject({ method: 'POST', url: `/api/agents/${agent.id}/rotate`, headers: admin, payload: { reason: 'Rotación sintética' } });
      assert.equal(rotated.statusCode, 200); assert.notEqual(rotated.json().token, agent.token);
      await assert.rejects(() => client.listTools());
      const replacement = await connect(rotated.json().token);
      assert.equal((await replacement.listTools()).tools.length, 6);
      const revoked = await app.inject({ method: 'PATCH', url: `/api/agents/${agent.id}`, headers: admin, payload: { active: false, reason: 'Fin de prueba' } });
      assert.equal(revoked.statusCode, 200);
      await assert.rejects(() => replacement.listTools());
      const audit = (await db.pool.query("SELECT changes FROM audit_events WHERE action LIKE 'agent.%'")).rows;
      assert.ok(audit.length >= 4); assert.doesNotMatch(JSON.stringify(audit), /token|password|hash/i);
    });
  } finally { for (const client of clients) await client.close(); await app.close(); await db.stop(); }
});
