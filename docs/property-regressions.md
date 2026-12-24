# Pruebas de propiedades para correcciones históricas

Se revisaron los 75 commits alcanzables desde las referencias Git del repositorio hasta `713ce5c`, incluidos 31 commits con prefijo `fix`, y los registros de aceptación y auditoría enlazados abajo. El 8-12-2026 se revisaron además los commits posteriores hasta `429f72e`; `6885613` y `429f72e` son reducciones sin corrección de errores. Las correcciones sucesivas de una misma regla comparten pruebas cuando corresponden al contrato vigente.

Las propiedades usan datos sintéticos. Las pruebas de dominio, PostgreSQL y Edge ejercitan las funciones compartidas, la API real con una base aislada y la interfaz web con IndexedDB. Se conservan los ejemplos de aceptación que comprueban detalles concretos de una incidencia.

## Trazabilidad

| Correcciones | Contrato comprobado | Pruebas |
| --- | --- | --- |
| `5971643` | AC-001-09 · Repetir arranques, incluso en paralelo, conserva el registro y el checksum original de la migración 018. | [Fundamentos](../tests/integration/foundation.test.ts) |
| `5292fe9` | AC-012-07 y AC-006-06 · Solo el rechazo histórico de inventario permite reintentar la venta. La actualización incorpora el permiso de movimiento al perfil humano anterior. | [Sincronización](../tests/sync.test.ts), [actualización de esquema](../tests/integration/caja-access.test.ts) |
| `60f6960`, `ec79e58`, `d421c76` | AC-007-03/06 y REQ-007-04 · La deriva conserva las operaciones de recuperación. La revalidación y el reintento de un rechazo histórico conservan su envoltura. | [Autorización](../tests/authorization.test.ts), [motor de Caja](../tests/browser-login-terminals.test.ts), [sincronización](../tests/sync.test.ts) |
| `edcde64`, `2c39802` | AC-016-08 · Cerrar en distintos órdenes mantiene los números y la selección. El último cierre persiste cero ventas y renombrar conserva la identidad al recargar. | [Navegación](../tests/order-navigation.test.ts), [recorrido Caja](../tests/e2e/pos-flow.ts), [motor de Caja](../tests/browser-engine-audit.test.ts) |
| `daa67d9`, `8d6e0cd`, `278a5f4`, `d9335bf`, `9fa36ad`, `f389543`, `d9b37e4` | AC-018-01/02/04/08/10/11/12/14/15/16 · Los perfiles de Centro y Milán admiten el acceso de su cuenta desde navegadores nuevos. Reabrir con la cuenta previamente validada conserva sucursal, turno y cola. Las respuestas perdidas y fallos temporales permiten reintentar la misma operación. | [Motor de Caja](../tests/browser-login-terminals.test.ts), [API de Caja](../tests/integration/caja-access.test.ts), [recorrido de acceso](../tests/e2e/login-terminals-flow.ts) |
| `30e01a5` | AC-016-10 y AC-004-08 · Quitar productos sin enviar es inmediato, incluso offline, y porciones preparadas generan solo su desperdicio. | [Pedidos](../tests/orders.test.ts), [recorrido de venta](../tests/e2e/caja-ui-flow.ts) |
| `bdff9d1` · NAT-UAT-01/02/03 | AC-011-04/06, AC-003-09/10/11 y AC-008-05 · Un respaldo concilia el contenido al variar el orden de tablas. Las operaciones sobre terminados cierran con el saldo esperado. Los selectores recorren páginas y la exportación incluye todas las filas autorizadas. | [Respaldo](../tests/integration/backup.test.ts), [inventario](../tests/integration/catalog.test.ts), [informes](../tests/integration/reports.test.ts), [recorrido de filtros](../tests/e2e/report-regressions.spec.ts) |
| `f7f6e1d` | AC-018-05/06/07 · Dos navegadores proyectan el mismo turno, responsable, base y movimientos, con cursores independientes y acuses idempotentes. | [Continuación de turno](../tests/integration/caja-access.test.ts) |
| `7973c98` | AC-017-06 · El motor de impresión de Edge pagina un comprobante corto en una hoja térmica. Mantiene visible el total y retira los controles y el catálogo del diseño impreso. | [Recorrido Caja](../tests/e2e/pos-flow.ts) |
| `14a6c2a`, `a372ea3`, `5fd967e`, `8b42f5a` | AC-017-04/05/07/08/09 · Los nombres, precios y acciones caben sin superponerse. Las palabras e importes conservan su ajuste de tabla. La navegación por teclado cierra el menú móvil y enfoca el contenido. | [Catálogo](../tests/e2e/catalog-flow.ts), [Administración](../tests/e2e/foundation.spec.ts), [tablas de informes](../tests/e2e/report-regressions.spec.ts), [recorrido de venta](../tests/e2e/caja-ui-flow.ts) |
| `dbda1a5` | AC-006-07/09/11 · Revisar y cerrar concilia el mismo libro, conserva medios y cambio y cuenta una vez cada venta reenviada. | [Comprobantes de turno](../tests/shift-receipt.test.ts) |
| `3d90b4e` | AC-019-02/03/04/05/06/07/08/09 · Instalación, contrapartidas, identidad, cursores, importes y compatibilidad histórica. El desglose está en la tabla siguiente. | [Revisión integral](https://github.com/leovelasqez/software-nativos/blob/cd495a0/docs/evidence/code-audit-2026-10-09.md) |
| `f4b1778` | AC-006-14 · Título, datos y acciones de Turno comparten el borde interior a distintos anchos. | [Recorrido Caja](../tests/e2e/pos-flow.ts) |
| `84accc5` | AC-021-06 y AC-022-03 · Permutar recursos de compilación conserva el service worker byte a byte y su conjunto de precarga. | [Service worker](../tests/service-worker.test.ts) |
| `63f53a3` | REQ-002-03/04 · El detalle de receta conserva una sola cantidad del ingrediente al buscar por nombre, referencia o presentación. | [Recetas](../tests/e2e/catalog-flow.ts) |
| `8c75635`, `bc1c072` | AC-007-08 · Los acuses compactos aceptan distintos separadores. Solo un predecesor conocido permite continuar una cola y los reenvíos devuelven el mismo acuse. | [Cola archivada](../tests/integration/archive-sync.test.ts) |
| `e0699e2` | AC-008-02/04/06 · Informes y Excel muestran el detalle histórico de venta y la línea devuelta, con su presentación, cantidad y opciones originales. | [Informes](../tests/integration/reports.test.ts) |
| `713ce5c` | AC-002-08 y AC-004-13 · Caja descarga intactos los textos e importes importados. Rechaza un resto nuevo imposible de valorar y permite quitar por completo un resto histórico. | [Importación Excel](../tests/integration/excel-import.test.ts), [motor de Caja](../tests/browser-engine-audit.test.ts) |
| `6711f18` · rendimiento | AC-022-01/03 · Un informe acotado a un día de Bogotá conserva las devoluciones de ventas anteriores. La precarga mantiene los recursos de Caja. | [Informes](../tests/integration/reports.test.ts), [service worker](../tests/service-worker.test.ts) |
| `98fdc7c` | Herramientas MCP de importación · Todo lote al que le falte un campo obligatorio o que traiga uno desconocido recibe `invalid_arguments` sin registrar importaciones ni movimientos. Antes se publicaban con un esquema vacío. | [MCP](../tests/integration/agent-mcp.test.ts) |
| `4bdc5ea` | Excel de informes · Encabezados legibles y únicos, sucursales por nombre, contexto sin claves técnicas y filas intactas. La propiedad encontró además que un valor `null` se exportaba como el texto "null" (por ejemplo, el mínimo vacío del informe de inventario); ahora es una celda vacía. | [Excel de informes](../tests/report-workbook.test.ts) |
| `ad9b46c` · errores 500 | Para cualquier fallo de la base de datos en cualquier ruta, el cliente recibe la respuesta genérica y el log recibe una sola línea `http.internal_error` con el patrón de la ruta, sin la consulta. | [Logs de errores](../tests/error-log.test.ts) |
| `ad9b46c` · ingreso E2E | `/api/login` acepta 10 intentos por IP y minuto, rechaza los siguientes con `Retry-After` entre 1 y 60 s sin afectar otra IP, y la espera del recorrido de Caja sin internet nunca es menor que la que pide el servidor. | [Límite de ingreso](../tests/login-limit.test.ts) |
| `cd495a0` · rendimiento | El saldo derivado `inventory_balances` coincide con la suma de movimientos y el historial reciente no omite ni repite filas. | [Saldos de inventario](../tests/integration/inventory-balances.test.ts) |
| Prueba manual de usuario 9-12-2026 (UAT-0912) | Un importe en pesos escrito con puntos de miles ("50.000") conserva su valor en Caja, cobros, devoluciones, precios y compras. Los informes de operaciones muestran primero lo más reciente con un cursor estable. Tocar de nuevo un producto suma una unidad a su línea intacta. La búsqueda de Productos ignora tildes. Segunda ronda (UAT-0912-05/06): el importe recibido sigue al total tras un canje si el cajero no lo cambió, y el aviso de puntos pendientes solo nombra cantidades reales (incluye los puntos a restituir). | [Regresiones de la prueba de usuario](../tests/user-testing-regressions.test.ts), [informes](../tests/integration/reports.test.ts) |
| Caja Centro 10-12-2026 (UAT-1012) | Un gasto de $100.000 quedó como $1.000.000 porque el campo de importe no mostraba separadores. Los campos de dinero (base, contado, movimientos, precios, compras) muestran puntos de miles mientras se escribe y conservan el valor. | [Regresiones de la prueba de usuario](../tests/user-testing-regressions.test.ts) |
| Revisión de invariantes (8-12) | INV-20 a INV-23 · Ningún cambio de usuarios deja una sucursal sin dueño administrador, ningún pedido v2 se cobra también por la vía v1, ningún saldo de puntos queda negativo y ningún turno cierra antes de sus operaciones. El modelo de estados verifica todas las reglas de datos de [invariantes](invariants.md) tras secuencias aleatorias. | [Contraejemplos](../tests/integration/invariant-counterexamples.test.ts), [modelo de estados](../tests/integration/invariants.test.ts), [dominio](../tests/invariants.test.ts) |
| Compras mal registradas (13-12) | Anular una compra (vigente o ya anulada) en cualquier punto de una secuencia aleatoria nunca descuadra existencias: la segunda anulación es 409 y la compra anulada deja de sumar en informes. Una factura anulada puede registrarse otra vez con el mismo número. | [Modelo de estados](../tests/integration/invariants.test.ts), [catálogo](../tests/integration/catalog.test.ts), [MCP](../tests/integration/agent-mcp.test.ts) |
| Pruebas inestables (24-12) | El servidor se cierra aunque un navegador deje abierta una conexión sin solicitudes, y la solicitud en curso termina completa. El modelo de estados empieza siempre con una secuencia que usa todas las tablas comprobadas. Las pruebas de Proyecciones pasan en cualquier fecha. | [Cierre del servidor](../tests/connections.test.ts), [modelo de estados](../tests/integration/invariants.test.ts), [proyecciones](../tests/integration/projections.test.ts), [cierre de mes](../tests/integration/projections-close.test.ts) |
| Fuzzing de Caja (24-12) | Si el reloj del PC retrocede o se adelanta después de entrar, ninguna operación queda rechazada sin salida: la Caja nunca fecha antes del acceso validado ni de la apertura del turno, y el servidor registra lo que venga con hora futura como máximo cinco minutos después de recibirlo, sin perder el orden. | [Fuzzing de Caja](../tests/integration/caja-fuzz.test.ts) |

## Hallazgos de la revisión integral

| Hallazgos | Comprobación |
| --- | --- |
| S01, S11 | Configuración del instalador y continuidad de la cuenta de Caja con datos sintéticos. Los escenarios concretos de instalación e identidad siguen cubiertos por la [integración de auditoría](../tests/integration/code-audit.test.ts) y el [motor de Caja](../tests/browser-engine-audit.test.ts). |
| S02, S04, S08, S09 | Autoría humana y de agente, cursor compuesto, proyección operativa de artículos archivados y contrapartida del inventario inicial importado. [Pruebas de auditoría](../tests/integration/code-audit.test.ts) |
| S03, S05, S06, S10 | UUID de notificaciones, validación de límites y fechas, importes de precisión alta y paginación estable con mayúsculas. [Pruebas de auditoría](../tests/integration/code-audit.test.ts) |
| S07 | Excel abre con texto Unicode y caracteres válidos conservados. [Serialización Excel](../tests/xlsx.test.ts) |
| F01, F02, F06 | Contrapartida única, tolerancia de cinco segundos y continuación sin duplicados. [Movimientos](../tests/cash-movement.test.ts), [auditoría](../tests/integration/code-audit.test.ts), [turnos compartidos](../tests/integration/caja-access.test.ts) |
| F03, F04, F05, F07 | Equivalencia de medios de compra, movimientos de puntos por sucursal y fecha, medianoche de Bogotá y comprobantes históricos. [Auditoría](../tests/integration/code-audit.test.ts), [fechas](../tests/dashboard.test.ts) |
| C01 (9-12-2026) | Un PC con la hora atrasada o adelantada respecto al servidor (hasta ±6 h) puede cobrar justo después de validar el acceso, sus operaciones quedan dentro del acceso firmado y revalidar no vuelve a bloquear. [Caja: reloj del equipo](../tests/browser-login-terminals.test.ts) |
| E01 (22-12-2026) | La consulta periódica de Caja responde sin esperar a los cobros, detecta cualquier cambio de catálogo, existencias, clientes, puntos o turnos y solo recibe los cierres que le faltan. [Consulta periódica](../tests/integration/authorize-efficiency.test.ts) |
| E02 (22-12-2026) | Retirar de la Caja la historia ya sincronizada no cambia nada de lo que muestra, no toca pendientes y su estado deja de crecer con cada turno. [Historia local](../tests/history-retention.test.ts) |
| E03 (22-12-2026) | Las respuestas y los archivos comprimidos se recuperan idénticos, con la misma caché y tipo. [Compresión](../tests/compression.test.ts) |
| E04 (24-12-2026) | La Caja reutiliza los formateadores de precios y horas sin cambiar lo que muestra, y el ingreso consulta todas las sucursales a la vez. [Carga de Caja](../tests/caja-load.test.ts) |

El alcance de impresión es la paginación digital en Edge. La aceptación de impresoras y cajones continúa en el [protocolo de hardware](operations/hardware-acceptance.md). Los avisos de dependencias externas se verifican mediante el lockfile y `npm audit`.

## Ejecutar y reproducir

`npm.cmd run check` ejecuta propiedades de dominio e integración junto con la auditoría de estados, tipos y compilación. `npm.cmd run test:e2e` ejecuta las propiedades de interfaz con Edge.

fast-check informa la semilla (`seed`), la ruta (`path`) y un contraejemplo reducido cuando una propiedad falla. Para repetir un contraejemplo, selecciona una prueba con una sola propiedad y usa los valores del fallo. Para repetir una ejecución de Edge, configura solo la semilla antes de lanzar la suite.

```powershell
$env:NATIVOS_PROPERTY_SEED = '<seed>'
$env:NATIVOS_PROPERTY_PATH = '<path>'
node --test --test-name-pattern='concilian libros largos' tests/shift-receipt.test.ts
Remove-Item Env:NATIVOS_PROPERTY_SEED, Env:NATIVOS_PROPERTY_PATH
```

## Verificación

- `npm.cmd run check` completó auditoría de estados, TypeScript, 96 pruebas de dominio, 98 pruebas de integración y compilación.
- Se ejecutaron 36 propiedades. Los cinco recorridos de Edge pasaron, con ejecuciones dirigidas para el recorrido integral de Caja y la paginación de Informes.
- La reproducción por semilla y ruta ejecutó el caso aislado del comprobante de turno.
- En una copia temporal, seis propiedades fallaron al reintroducir la comparación estricta de reloj, el remanente histórico imposible de retirar, la reapertura de la última pestaña, la segunda contrapartida, el cómputo de ventas repetidas y el manifiesto sin orden estable.
- `npm audit` informó los mismos nueve hallazgos al comparar el lockfile de `713ce5c` y el de estas pruebas.
- 8-12-2026 (Linux, Node 24, PostgreSQL embebido): 102 pruebas de dominio y 77 de 80 de integración pasaron; las tres restantes (incrementos 3 a 5) requieren Windows DPAPI y las ejecuta Verify. Cada propiedad nueva falló al reintroducir su error en una copia local: sin la línea de log, con encabezados técnicos y con el esquema MCP vacío.
