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

Iniciar Claude Code desde el entorno con la variable y verificar con `/mcp`. Esta guía es para Claude Code. No se ha implementado OAuth ni se acredita compatibilidad con los conectores de Claude web o la configuración de Claude Desktop. Cada cliente debe comprobarse por separado.

Fuente: [documentación oficial de Claude Code sobre MCP](https://code.claude.com/docs/en/mcp), consultada el 15-10-2026; admite HTTP, cabecera Authorization y expansión de variables en `headers`.

## 5. Operaciones disponibles

| Permiso en Nativos | Operaciones |
| --- | --- |
| Consultar datos | Sucursales, bodegas, productos, recetas activas, existencias, movimientos e informes. |
| Consultar compras | Informe de compras con `nativos_report_get` cuando también está habilitado **Consultar datos**. |
| Actualizar inventario | Saldos iniciales, entradas y ajustes por bodega con `nativos_inventory_import_preview` y `nativos_inventory_import_confirm`. Un lote puede contener un solo movimiento. |
| Importar productos | Alta por lotes en el catálogo compartido con `nativos_catalog_import_preview` y `nativos_catalog_import_confirm`. Marca **Incluir recetas en las importaciones** para migrar también las recetas de productos preparados. |
| Cambiar precios | Nuevo precio de venta en COP con `nativos_product_price_update`. El cambio se aplica al catálogo compartido y requiere que la conexión tenga acceso a todas las sucursales. |

Para migrar un archivo de inventario o catálogo, convierte sus filas al esquema de la herramienta y usa los identificadores de Nativos para las bodegas y los artículos. Las recetas usan insumos y consumibles ya registrados. Crea un `operationId` por lote, revisa los errores de la vista previa y confirma los mismos datos cuando `valid` sea `true`, añadiendo el `previewFingerprint` recibido. Usa los identificadores de productos devueltos por la confirmación para asociar los saldos iniciales de los productos terminados. En un ajuste de salida, envía una cantidad positiva con `adjustment_out` para restarla del saldo.

Para cambiar un precio, consulta el producto y envía su identificador, versión actual, nuevo precio, sucursal y motivo. Nativos conserva el precio anterior en el historial y devuelve un conflicto si otra operación cambió la versión. En un reintento, usa el mismo identificador de operación con los mismos datos. Las confirmaciones y los cambios de precio se registran en Auditoría.

Para los informes, usa fechas inclusivas de Colombia con `from` y `to`. `branchId: all` abarca las sucursales asignadas. Recorre `nextCursor` para completar los detalles y toma el total global una sola vez. `lastSynchronizedAt: null` indica que aún no hay sincronización registrada. Las ventas pendientes en los equipos siguen fuera de los informes centrales hasta sincronizar.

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
