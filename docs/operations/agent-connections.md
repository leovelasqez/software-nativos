# Conectar agentes de Nativos a Codex y Claude Code

Cada conexión tiene un conjunto de permisos y sucursales que el dueño administra desde **Agentes de IA**. El asistente usa su propia sesión para conectarse a Nativos por MCP.

## 1. Crear la conexión

Entra como dueño en Nativos → **Agentes de IA** → **Nueva conexión**. Dale un nombre por asistente, selecciona las sucursales, marca los permisos e indica el motivo. Guarda en privado la credencial que se muestra al crear la conexión. Puedes renovar o revocar la credencial en esa misma pantalla.

Usa **Editar acceso** para cambiar los permisos o las sucursales de una conexión activa. El asistente conserva su credencial y Nativos comprueba el acceso en cada solicitud. Abre una sesión nueva del asistente para actualizar la lista de herramientas.

Copia la **Dirección de conexión** que muestra Nativos. La dirección que admite herramientas de escritura termina en `/api/agent/v1/mcp`. La dirección `/api/agent/v1/mcp/read-only` sigue disponible para conexiones dedicadas a consultas.

## 2. Variable privada en Windows

En PowerShell, pedir la credencial con entrada oculta antes de iniciar el cliente desde esa terminal:

```powershell
$nativosSecret = Read-Host 'Credencial de Nativos' -AsSecureString
$env:NATIVOS_AGENT_TOKEN = [System.Net.NetworkCredential]::new('', $nativosSecret).Password
```

La variable dura esa sesión/procesos hijos y no imprime ni guarda la credencial en el historial. Para la app de Codex, su proceso debe heredar la variable: cerrarla completamente y abrirla desde el entorno configurado, o suministrar el Bearer mediante la configuración privada de MCP admitida por esa instalación. No escribir el token real en `config.toml` ni `.mcp.json`. No usar una variable de credenciales de OpenAI/Anthropic como token de Nativos.

## 3. Codex

Combinar con la configuración MCP existente en `~/.codex/config.toml` o la configuración del proyecto; no reemplazar el archivo completo:

```toml
[mcp_servers.nativos]
url = "https://nativos-web-production.up.railway.app/api/agent/v1/mcp"
bearer_token_env_var = "NATIVOS_AGENT_TOKEN"
```

Abrir una sesión nueva y comprobar el servidor en la lista de MCP. El chat actual puede conservar su catálogo de herramientas anterior hasta abrir una sesión nueva. La disponibilidad desde ChatGPT web y otros entornos requiere su propia configuración y no se acredita con un archivo local de Codex.

Fuente: [documentación oficial de OpenAI sobre MCP](https://developers.openai.com/codex/mcp), consultada el 15-10-2026.

## 4. Claude Code

Combinar esta entrada en `.mcp.json` del proyecto. No contiene el token real:

```json
{
  "mcpServers": {
    "nativos": {
      "type": "http",
      "url": "https://nativos-web-production.up.railway.app/api/agent/v1/mcp",
      "headers": { "Authorization": "Bearer ${NATIVOS_AGENT_TOKEN}" }
    }
  }
}
```

Iniciar Claude Code desde el entorno con la variable y verificar con `/mcp`. Esta guía es para Claude Code. No se ha implementado OAuth ni se acredita compatibilidad con los conectores de Claude web. Claude Desktop en Windows se conectó el 13-12-2026 mediante `npx mcp-remote <dirección> --transport http-only --header Authorization:${NATIVOS_AUTH}`, con `NATIVOS_AUTH` (`Bearer` y la credencial) en el `env` privado de su configuración. Cada cliente debe comprobarse por separado.

Fuente: [documentación oficial de Claude Code sobre MCP](https://code.claude.com/docs/en/mcp), consultada el 15-10-2026; admite HTTP, cabecera Authorization y expansión de variables en `headers`.

## 5. Operaciones disponibles

| Permiso en Nativos | Operaciones |
| --- | --- |
| Consultar datos | Sucursales, bodegas, productos, recetas activas, existencias, movimientos e informes. |
| Consultar compras | Búsqueda de proveedores con `nativos_suppliers_list` en el MCP completo. Informe de compras con `nativos_report_get` cuando también está habilitado **Consultar datos**. |
| Actualizar inventario | Saldos iniciales, entradas y ajustes por bodega con `nativos_inventory_import_preview` y `nativos_inventory_import_confirm`. Un lote puede contener un solo movimiento. |
| Importar productos | Alta por lotes en el catálogo compartido con `nativos_catalog_import_preview` y `nativos_catalog_import_confirm`. Marca **Incluir recetas en las importaciones** para migrar también las recetas de productos preparados. |
| Cambiar precios | Nuevo precio de venta en COP con `nativos_product_price_update`. El cambio se aplica al catálogo compartido y requiere que la conexión tenga acceso a todas las sucursales. |
| Registrar compras | Alta de proveedores con `nativos_supplier_create` y registro de facturas de compra, de gasto o mixtas con `nativos_purchase_preview` y `nativos_purchase_confirm`. |

Para migrar un archivo de inventario o catálogo, convierte sus filas al esquema de la herramienta y usa los identificadores de Nativos para las bodegas y los artículos. Las recetas usan insumos y consumibles ya registrados. Crea un `operationId` por lote, revisa los errores de la vista previa y confirma los mismos datos cuando `valid` sea `true`, añadiendo el `previewFingerprint` recibido. Usa los identificadores de productos devueltos por la confirmación para asociar los saldos iniciales de los productos terminados. En un ajuste de salida, envía una cantidad positiva con `adjustment_out` para restarla del saldo.

Para cambiar un precio, consulta el producto y envía su identificador, versión actual, nuevo precio, sucursal y motivo. Nativos conserva el precio anterior en el historial y devuelve un conflicto si otra operación cambió la versión. En un reintento, usa el mismo identificador de operación con los mismos datos. Las confirmaciones y los cambios de precio se registran en Auditoría.

Para los informes, usa fechas inclusivas de Colombia con `from` y `to`. `branchId: all` abarca las sucursales asignadas. Recorre `nextCursor` para completar los detalles y toma el total global una sola vez. `lastSynchronizedAt: null` indica que aún no hay sincronización registrada. Las ventas pendientes en los equipos siguen fuera de los informes centrales hasta sincronizar.

### Registrar una factura de proveedor

Las cuatro herramientas de este flujo están disponibles en `/api/agent/v1/mcp`. Para completar el flujo en una sucursal, habilita **Consultar datos**, **Consultar compras** (`purchase.read`) y **Registrar compras** (`purchase.write`). Desde **Editar acceso** puedes cambiar estos permisos con la credencial vigente.

| Herramienta | Ruta REST | Argumentos |
| --- | --- | --- |
| `nativos_suppliers_list` | `GET /api/agent/v1/suppliers` | `branchId` y, opcionalmente, `q` por nombre o NIT, `limit` de 1 a 100 y `after` con el `nextCursor` anterior. |
| `nativos_supplier_create` | `POST /api/agent/v1/suppliers` | `branchId`, `operationId`, `name`, `nit` y `phone` opcional. |
| `nativos_purchase_preview` | `POST /api/agent/v1/purchases/preview` | `branchId`, `operationId`, `supplierId`, `invoiceNumber`, `purchasedOn`, `paymentMethod`, `paymentStatus`, `currency`, `total` y una o ambas listas `lines` y `expenseLines`. `warehouseId` se exige si hay artículos. `notes` es opcional. |
| `nativos_purchase_confirm` | `POST /api/agent/v1/purchases` | Los mismos argumentos de la vista previa válida y el `previewFingerprint` devuelto. |

1. Consulta `nativos_context_get` para obtener la sucursal y la bodega de entrada.
2. Busca al proveedor con `nativos_suppliers_list`, por ejemplo con `{"branchId":"centro","q":"900.123.456-7"}`. Si no existe en esa sucursal, llama a `nativos_supplier_create` con `{"branchId":"centro","operationId":"11111111-2222-4333-8444-555555555555","name":"Proveedor de ejemplo","nit":"900.123.456-7"}`. Usa el `id` devuelto como `supplierId`.
3. Consulta `nativos_inventory_list` para obtener los `itemId` y `baseUnit` de los artículos. Completa las páginas con `nextCursor` y usa las unidades base `g`, `ml` o `unit`. Si la factura indica 2 kg de un insumo con base g, registra 2000 g y calcula el costo por gramo.
4. Llama a `nativos_purchase_preview` con los datos de la factura. Sustituye los identificadores del ejemplo por los de Nativos y genera un UUID nuevo para la compra.

```json
{
  "branchId": "centro",
  "operationId": "66666666-7777-4888-8999-000000000000",
  "warehouseId": "centro-venta",
  "supplierId": "proveedor-id",
  "invoiceNumber": "FV-00123",
  "purchasedOn": "2026-10-15",
  "paymentMethod": "transferencia",
  "paymentStatus": "paid",
  "currency": "COP",
  "total": "8500",
  "notes": "Entrega recibida en Centro",
  "lines": [
    { "itemId": "insumo-id", "quantity": "2000", "unitPrice": "4.25", "lineTotal": "8500" }
  ]
}
```

5. Comprueba que `valid` sea `true` y revisa `lines` y `totals`. Si hay errores, `errors[].line` identifica la línea desde 1 y el valor 0 corresponde a la factura. Corrige los datos y solicita otra vista previa.
6. En `nativos_purchase_confirm`, vuelve a enviar ese mismo objeto con el campo adicional `previewFingerprint` obtenido en el paso anterior. La respuesta incluye el `id` de la compra y sus importes. Para reintentar, reenvía la misma confirmación, incluido el UUID y el fingerprint. Nativos devuelve el resultado guardado y registra una sola entrada por línea.

Envía la fecha local de la factura en formato `YYYY-MM-DD` (America/Bogota). Los medios son `efectivo`, `transferencia`, `tarjeta` y `otro`. Un agente no puede pagar con el efectivo de la caja: esa compra se registra en la web, porque crea la salida del turno. En los agentes, `efectivo` es plata guardada que no sale de la caja. Usa `paid` para una factura pagada y `pending` para una factura por pagar. El estado de pago se aplica a toda la factura. Una factura pendiente conserva su total y registra un importe pagado de cero.

Envía de 1 a 100 líneas en total. En `lines`, incluye cada artículo una sola vez y usa cadenas decimales positivas con punto para cantidades, costos unitarios y totales. Nativos calcula el costo de la línea de artículo a partir de la cantidad por el costo unitario, con hasta seis decimales. Admite hasta 0,01 COP de diferencia por línea y entre el total declarado y las sumas de los importes calculados y declarados. La factura conserva ambos importes y usa el total declarado como importe pagado cuando corresponde.

El código `duplicate_invoice` indica que ya existe ese número para el mismo `supplierId`. Nativos compara el número sin espacios en los extremos y sin distinguir mayúsculas de minúsculas. Las compras históricas sin número de factura quedan fuera de esa comparación. `preview_mismatch` indica que los argumentos de confirmación difieren de la vista previa. Una factura anulada en la web puede registrarse de nuevo con el mismo número. `operation_conflict` indica que el UUID ya se usó para otros datos u otra operación.

El alta del proveedor y la confirmación quedan en **Auditoría** con el nombre de la conexión. Cada artículo genera una entrada y conserva su costo unitario. El costo vigente de un artículo es el más reciente entre su último precio de compra y la conciliación del dueño. El costo del inventario inicial solo se usa si no hay ninguno de los dos.

#### Gastos y facturas mixtas

Para un gasto, omite `warehouseId` y usa `expenseLines`. Cada línea lleva `concept`, `category` de texto libre y `lineTotal` positivo en COP. Este ejemplo usa el mismo flujo de vista previa y confirmación.

```json
{
  "branchId": "centro",
  "operationId": "22222222-3333-4444-8555-666666666666",
  "supplierId": "proveedor-id",
  "invoiceNumber": "ARR-010",
  "purchasedOn": "2026-10-15",
  "paymentMethod": "transferencia",
  "paymentStatus": "pending",
  "currency": "COP",
  "total": "500000",
  "expenseLines": [
    { "concept": "Arrendamiento de octubre", "category": "Arriendo", "lineTotal": "500000" }
  ]
}
```

Para una factura mixta, incluye las dos listas y la bodega de entrada. El campo `total` incluye artículos y gastos. En la vista previa, `totals.inventoryTotal` y `totals.expenseTotal` muestran el desglose. Los números en `errors[].line` recorren primero `lines` y después `expenseLines`. La confirmación registra una sola factura y genera entradas por sus artículos.

En la web, **Informes → Gastos de proveedor** agrupa por sucursal y categoría para el rango de fechas. Agrupa diferencias de mayúsculas y espacios al inicio o final, y muestra los importes de líneas pagadas y por pagar. **Compras y proveedores** muestra el detalle de gastos de las facturas mixtas pagadas.

## 6. Renovación, revocación y diagnóstico

### Configuración de este equipo — 15-10-2026

El servidor `nativos` ya quedó configurado en Codex con un `http_headers_helper` local. La credencial **Codex consultas** del dueño tiene sólo `data.read` para Centro y Milán; se guarda con cifrado Windows DPAPI CurrentUser en la configuración privada del usuario, fuera del repositorio. En este equipo no es necesario definir `NATIVOS_AGENT_TOKEN`; las instrucciones de variable de entorno anteriores son una alternativa para otras instalaciones.

Para usar permisos de escritura en esa conexión, edita su acceso en Nativos, actualiza la URL de MCP a la indicada en el paso 1 y abre una sesión nueva. Puedes conservar el mismo helper.

Al renovar la credencial en Nativos, ejecutar en PowerShell el archivo privado `C:\Users\pc\.codex\mcp-secrets\nativos\set-token.ps1` y pegar la nueva credencial en su entrada oculta. El script actualiza el archivo cifrado sin mostrar el token. Después abrir una conversación nueva o reiniciar la conexión de Codex. La configuración se verificó con el SDK MCP y con `mcpServerStatus/list` del cliente real Codex CLI 0.154.0, sin crear chats ni invocar modelos.

El helper está documentado en la [referencia oficial de configuración de Codex](https://developers.openai.com/codex/config-reference), campo `mcp_servers.<id>.http_headers_helper`.

### Comportamiento general

Renovar invalida inmediatamente el token anterior. Actualizar la variable privada y reiniciar la conexión del asistente. Revocar invalida las siguientes peticiones, incluso para clientes ya inicializados. Los registros comerciales e importaciones anteriores se conservan.

- 401: credencial ausente, antigua, inválida o revocada. La cookie del dueño no autentica MCP.
- 403: sucursal/acción no autorizada u origen/Host ajeno. No quitar las comprobaciones de origen para corregirlo.
- 404: comprobar la publicación y el endpoint exacto.
- 405 en GET/DELETE: esperado para este servidor stateless; el transporte usa POST y no requiere un canal SSE continuo.
- `invalid_arguments`/`invalid_filter`: revisar herramienta, filtros compatibles, fechas y paginación. SQL y herramientas arbitrarias no están disponibles.

La conexión usa Streamable HTTP stateless con respuesta JSON. Las llamadas MCP se autentican con Bearer y las escrituras REST requieren también la cabecera `X-Nativos-Request: 1`. [SDK oficial MCP](https://ts.sdk.modelcontextprotocol.io/server).
