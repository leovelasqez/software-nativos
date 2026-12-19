import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import type { Action } from '../contracts.ts';
import agentContract from '../../contracts/agent-api-v1.json' with { type: 'json' };
import importSchema from '../../contracts/agent-import-v1.schema.json' with { type: 'json' };
import { authenticateAgent } from './security.ts';

export const MCP_PATH = '/api/agent/v1/mcp';
export const READ_ONLY_MCP_PATH = MCP_PATH + '/read-only';
const id = { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$' };
const paging = {
  after: { type: 'string', maxLength: 257 },
  limit: { anyOf: [{ type: 'integer', minimum: 1, maximum: 100 }, { type: 'string', pattern: '^(0*[1-9][0-9]?|0*100)$' }] }
};
type Definition = { tool: Tool; path: string; method: 'GET' | 'POST'; action: Action; fullOnly?: boolean };
const { AgentPurchase, SupplierCreate } = agentContract.components.schemas;
const { previewFingerprint: _previewFingerprint, ...purchaseProperties } = AgentPurchase.properties;
export const purchasePreviewSchema = { ...AgentPurchase, type: 'object' as const, properties: purchaseProperties };
export const purchaseConfirmSchema = { ...AgentPurchase, type: 'object' as const, required: [...AgentPurchase.required, 'previewFingerprint'] };
const readAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
function read(name: string, description: string, path: string, properties: Record<string, object>, required: string[]): Definition {
  return { tool: { name, description, inputSchema: { type: 'object', additionalProperties: false, properties, required }, annotations: readAnnotations }, path, method: 'GET', action: 'data.read' };
}
function importTool(kind: 'inventory' | 'catalog', stage: 'preview' | 'confirm'): Definition {
  const preview = stage === 'preview';
  const isCatalog = kind === 'catalog';
  const batch = isCatalog ? importSchema.$defs.catalogPreview : importSchema.$defs.inventoryPreview;
  const subject = isCatalog ? 'productos nuevos con sus recetas' : 'entradas, saldos iniciales o ajustes de inventario';
  return {
    tool: {
      name: `nativos_${kind}_import_${stage}`,
      description: preview
        ? `Valida un lote de ${subject} e indica los errores por fila. Usa los identificadores de Nativos.`
        : `Aplica un lote de ${subject}. Usa los mismos argumentos de una vista previa válida y añade su previewFingerprint. Reutiliza el operationId al reintentar.`,
      inputSchema: {
        ...batch, type: 'object', $defs: importSchema.$defs,
        required: preview ? batch.required : [...batch.required, 'previewFingerprint']
      },
      annotations: { readOnlyHint: preview, destructiveHint: !preview, idempotentHint: true, openWorldHint: false }
    },
    path: `/api/agent/v1/imports/${isCatalog ? 'catalog/' : ''}${stage}`, method: 'POST',
    action: isCatalog ? 'product.create' : 'inventory.manage'
  };
}
const definitions: Definition[] = [
  read('nativos_context_get', 'Descubre sucursales y bodegas autorizadas y su última sincronización. Consúltalo primero. Los datos centrales pueden excluir ventas todavía offline.', '/api/agent/v1/context', {}, []),
  read('nativos_products_list', 'Consulta productos sin costos. Catálogo compartido; branchId es una sucursal autorizada. Recorre nextCursor para completar resultados.', '/api/agent/v1/products', { branchId: id, ...paging, q: { type: 'string', maxLength: 100 } }, ['branchId']),
  read('nativos_recipes_list', 'Consulta recetas activas sin costos. Catálogo compartido; recorre nextCursor para completar resultados.', '/api/agent/v1/recipes', { branchId: id, ...paging }, ['branchId']),
  read('nativos_inventory_list', 'Existencias y mínimos por bodega de la sucursal. Datos centrales; revisa contexto de sincronización. Recorre nextCursor.', '/api/agent/v1/inventory', { branchId: id, ...paging }, ['branchId']),
  read('nativos_movements_list', 'Consulta movimientos de inventario sin costos de la sucursal. Recorre nextCursor.', '/api/agent/v1/movements', { branchId: id, ...paging }, ['branchId']),
  read('nativos_report_get', 'Informe con totales, filtros y última sincronización. Fechas inclusivas de Colombia YYYY-MM-DD. branchId admite all para las sucursales autorizadas. sales/sellers: producto, cliente, vendedor, medio; purchases: proveedor/medio (requiere purchase.read); waste: producto; products (unidades vendidas por producto, incluye los que no se vendieron): producto y status sold|unsold; loyalty: cliente. Otros filtros incompatibles se rechazan. Recorre nextCursor; no sumes totales de nuevo por página.', '/api/agent/v1/reports', {
    branchId: id, ...paging, kind: { type: 'string', enum: ['sales', 'products', 'sellers', 'cash', 'inventory', 'purchases', 'waste', 'loyalty'] },
    from: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, to: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
    productId: id, customerId: id, supplierId: id, sellerId: id, paymentMethod: { type: 'string', maxLength: 30 },
    status: { type: 'string', enum: ['sold', 'unsold'] }
  }, ['branchId', 'kind']),
  {
    ...read('nativos_suppliers_list', 'Busca proveedores de una sucursal por nombre o NIT. Recorre nextCursor.', '/api/agent/v1/suppliers',
      { branchId: id, ...paging, after: id, q: { type: 'string', maxLength: 100 } }, ['branchId']),
    action: 'purchase.read', fullOnly: true
  },
  {
    tool: {
      name: 'nativos_supplier_create',
      description: 'Crea un proveedor en una sucursal autorizada con nombre, NIT y teléfono opcional. Busca primero si ya existe y reutiliza el operationId al reintentar.',
      inputSchema: { ...SupplierCreate, type: 'object' },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    path: '/api/agent/v1/suppliers', method: 'POST', action: 'purchase.write'
  },
  {
    tool: {
      name: 'nativos_purchase_preview',
      description: 'Valida una factura de proveedor en COP con artículos, gastos o ambos. Para artículos, usa los itemId y las unidades base de nativos_inventory_list. Devuelve errores por línea y totales.',
      inputSchema: purchasePreviewSchema, annotations: readAnnotations
    },
    path: '/api/agent/v1/purchases/preview', method: 'POST', action: 'purchase.write'
  },
  {
    tool: {
      name: 'nativos_purchase_confirm',
      description: 'Registra la factura y genera una entrada de inventario por artículo. Envía los mismos argumentos de una vista previa válida, incluido el operationId, junto con el previewFingerprint devuelto.',
      inputSchema: purchaseConfirmSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }
    },
    path: '/api/agent/v1/purchases', method: 'POST', action: 'purchase.write'
  },
  {
    tool: {
      name: 'nativos_product_price_update',
      description: 'Cambia el precio de venta en el catálogo compartido por todas las sucursales. Consulta primero el producto para obtener su versión y precio actuales.',
      inputSchema: { ...agentContract.components.schemas.ProductPriceChange, type: 'object' },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }
    },
    path: '/api/agent/v1/products/price', method: 'POST', action: 'product.price.write'
  },
  ...(['inventory', 'catalog'] as const).flatMap(kind => [importTool(kind, 'preview'), importTool(kind, 'confirm')])
];
const validator = new Ajv2020({ strict: false, coerceTypes: false, removeAdditional: false });
const validators = new Map(definitions.map(definition => [definition.tool.name, validator.compile(definition.tool.inputSchema)]));

export function registerAgentMcp(app: FastifyInstance, pool: Pool) {
  for (const path of [MCP_PATH, READ_ONLY_MCP_PATH]) {
    app.route({ method: ['GET', 'DELETE'], url: path, handler: async (req, reply) => {
      await authenticateAgent(pool, req);
      return reply.header('Allow', 'POST').code(405).send({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Usa POST; el servidor no mantiene sesiones ni un canal SSE.' } });
    } });
    app.post(path, { bodyLimit: 1_100_000 }, async (req, reply) => {
      const actor = await authenticateAgent(pool, req);
      const available = definitions.filter(definition => actor.user.actions.includes(definition.action)
        && (path !== READ_ONLY_MCP_PATH || (definition.method === 'GET' && !definition.fullOnly)));
      const writeInstructions = available.some(definition => definition.method === 'POST')
        ? ' Aplica solo cambios solicitados. Para importar, revisa primero la vista previa y confirma el mismo lote si es válido.' : '';
      // Low-level SDK server preserves the existing versioned JSON Schemas; AJV validates every call.
      const server = new Server({ name: path === READ_ONLY_MCP_PATH ? 'nativos-read-only' : 'nativos-agent-api', version: '1.1.0' }, {
        capabilities: { tools: {} }, instructions: 'Consulta primero nativos_context_get si está disponible. Usa sólo sucursales autorizadas y completa nextCursor. Comprueba lastSynchronizedAt antes de presentar los datos como actuales. Moneda COP, zona America/Bogota.' + writeInstructions
      });
      server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: available.map(definition => definition.tool) }));
      server.setRequestHandler(CallToolRequestSchema, async request => {
        const definition = available.find(candidate => candidate.tool.name === request.params.name);
        const args = request.params.arguments ?? {};
        if (!definition || !validators.get(definition.tool.name)!(args)) return {
          content: [{ type: 'text' as const, text: JSON.stringify({ code: definition ? 'invalid_arguments' : 'forbidden', message: definition ? 'Revisa los argumentos de la herramienta.' : 'Herramienta no autorizada para esta conexión.' }) }], isError: true
        };
        let route = definition.path;
        if (definition.method === 'GET') {
          if (definition.tool.name === 'nativos_report_get') route += '/' + encodeURIComponent(String(args.kind));
          const query = new URLSearchParams(Object.entries(args).filter(([key]) => key !== 'kind').map(([key, value]) => [key, String(value)]));
          if (query.size) route += '?' + query;
        }
        const headers = { host: req.headers.host!, authorization: req.headers.authorization!, 'x-nativos-request': '1' };
        const response = await app.inject({ method: definition.method, url: route,
          headers, ...(definition.method === 'POST' ? { payload: args } : {}) });
        return { content: [{ type: 'text' as const, text: response.body }], ...(response.statusCode >= 400 ? { isError: true } : {}) };
      });
      // Omitted sessionIdGenerator selects stateless mode. Use the web-standard SDK transport
      // so Fastify retains ownership of the response and its security headers.
      const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
      await server.connect(transport);
      try {
        const headers = new Headers();
        for (const [name, value] of Object.entries(req.headers)) if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
        const response = await transport.handleRequest(new Request(`http://${req.headers.host}${req.url}`, { method: 'POST', headers, body: JSON.stringify(req.body) }), { parsedBody: req.body });
        response.headers.forEach((value, name) => reply.header(name, value));
        return reply.code(response.status).send(response.status === 202 ? undefined : await response.text());
      } finally { await server.close(); }
    });
  }
}
