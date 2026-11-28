# Software Nativos — Plan funcional y técnico

Última actualización el 28 de noviembre de 2026.

Metodología de desarrollo: **Spec Driven Development (SDD)**. Este archivo conserva el alcance funcional del producto. La ruta de trabajo, especificaciones, trazabilidad y decisiones técnicas se organizan desde [README.md](./README.md). La adopción de SDD no cambia las reglas acordadas ni equivale a aprobar la implementación.

## 1. Estado y objetivo

El objetivo es reemplazar Alegra para controlar ventas, inventario, ingresos, salidas, caja, clientes, proveedores, recetas, fidelización, usuarios, roles, informes y auditoría. Administración y Caja funcionan bajo un mismo origen y sesión. El navegador conserva pedidos, turnos y transacciones al reabrir y permite cobrar hasta siete días desde la última validación online. La instalación como PWA es opcional. Electron y SQLite se mantienen como adaptadores históricos para pruebas y traslado de datos. Ver [arquitectura vigente](./docs/architecture.md) y [spec 012](./specs/012-unified-web/spec.md).

Al 28-11-2026, `39fefd8` es la versión de código en `main` de GitHub y la publicada en staging y producción de `nativos-web`. Se verificaron HTTP 200 y las huellas de los 13 recursos públicos de cada entorno. La versión incluye continuidad de turnos entre navegadores, acceso online con usuario y contraseña, cobro simplificado y recibo actualizado, búsqueda en Recetas y recuperación de colas desde acuses archivados. El mapa y la auditoría de máquinas de estados (spec 021) se publicaron el 09-11. Ver [registro de publicación](./agents.md#estado-al-28-11-2026) y [evidencia de estados](./docs/evidence/state-machines-publication-2026-11-09.md).

El corte del 15-10-2026 se ejecutó y verificó en producción tras la confirmación del dueño de que Centro y Milán estaban detenidos y sincronizados. Se retiró el historial operativo de la base activa y se conservaron configuración, clientes, puntos y existencias. La base original se preservó y el respaldo lógico se restauró en una base aislada. Los pendientes de puesta en marcha se indican en la [sección 17](#17-pendientes-y-límites).

El usuario autorizó la implementación local el 13-09-2026. Cada publicación u operación sobre datos comerciales se rige por la autorización de su alcance. Las pruebas locales usan datos sintéticos y la verificación de las publicaciones es de solo lectura. Ver [autorizaciones registradas](./agents.md#autorizaciones-y-decisiones-registradas).

Operación inicial:

- Dos sucursales: Milán y Centro.
- Una caja por local, entre 6 y 10 usuarios y aproximadamente 150 productos comerciales, con sus presentaciones.
- Equipos Windows 10 y 11, impresoras térmicas de 80 mm y cajón monedero. Sin lector de códigos inicialmente.
- Capacidad para crear más sucursales y bodegas.
- Catálogo, precios y recetas compartidos entre sucursales.
- Una bodega predeterminada de venta por sucursal; las demás la abastecen mediante traslados.
- Puesta en marcha conjunta en ambos locales después de completar pruebas y conciliaciones.
- Moneda: pesos colombianos. Zona horaria: America/Bogota. Interfaz en español.

## 2. Diseño visual

- Aplicar la propuesta visual aprobada el 19-09-2026: fondo gris muy claro, tarjetas blancas, Inter e iconos lineales, conservando `#00bf63`. Oscuro gris carbón con superficies más claras y acentos verdes. Sustituye la referencia anterior a Alegra; ver `specs/017-visual-redesign/`.
- Mantener la identidad de Nativos y la navegación lateral por módulos.
- Incluir un interruptor visible de modo claro/oscuro. Conservar el modo elegido al navegar entre módulos y aplicar el tema a formularios, tablas, comprobantes y ventanas emergentes.
- Mantener contraste legible, navegación por teclado y adaptación a pantallas pequeñas.
- La caja tendrá búsqueda rápida, botones cómodos y un pedido con totales y acciones claramente visibles.
- El recorrido visual de noviembre verificó foco, contraste, navegación móvil, formularios y acciones de tablas. Ver [evidencia de Administración y Caja](./docs/evidence/recorrido-visual-2026-11-12.md).

Maqueta histórica de referencia:

`C:\Users\pc\.codex\visualizations\2026\09\13\01a099a7-cd22-7ef0-8855-f075079607e8\nativos-interfaz.html`

## 3. Módulos

Resumen, Ventas, Productos e Inventario, Recetas, Compras y Proveedores, Caja e Ingresos/Salidas, Clientes, Fidelización, Informes, WhatsApp, Agentes de IA, Sucursales y Bodegas, Usuarios y Roles, Auditoría y Configuración. Los grupos de navegación pueden reunir funciones relacionadas sin eliminar capacidades del plan.

## 4. Ventas

Ampliación solicitada y aclarada el 14-10-2026: varias personas venden desde una misma cuenta y turno, identificando al vendedor por cobro para controlar ventas, propinas y comisiones. El vendedor es independiente de las credenciales y no cambia permisos ni responsabilidad del turno. Recordar el último seleccionado por caja/cuenta, permitiendo cambiarlo. Cada propina se asigna al vendedor de la venta. Comisión fija en COP por producto, reducida proporcionalmente por descuentos y revertida por devoluciones; los importes aún no definidos se conservan pendientes, distintos de cero. Guardar identidad y reglas históricas sin recalcular ventas anteriores. Ver spec 020.

### Atención y pedido

- Atender mostrador, mesas, pedidos abiertos y domicilios registrados manualmente.
- Al tocar un producto sin opciones, agregar una unidad al pedido. Abrir el editor cuando el preparado permita elegir opciones.
- Conservar pedidos antes de cobrar y permitir dividir cuentas por productos.
- Mostrar los pedidos abiertos en pestañas inferiores como la referencia de Alegra del 19-09-2026, con + para agregar, acción para renombrar y × para cerrar. Los pedidos vacíos se cierran inmediatamente, sin aviso; solo los que tienen productos solicitan una confirmación de cancelación. Cerrar la última pestaña deja cero ventas abiertas hasta pulsar +, incluso tras recargar offline; no crea ventas ni avanza la numeración al cerrar. Conservar el resto del diseño Nativos aprobado y la auditoría de cancelación.
- Cada cobro de una cuenta dividida tendrá su cliente, comprobante y acumulación de puntos por los productos pagados en ese cobro.
- Imprimir comandas con presentación, cantidades, adicionales, sustituciones y notas.
- El envío a preparación no descuenta inventario: el descuento se realiza al cobrar.
- En cuentas divididas, descontar exclusivamente los productos cobrados, una sola vez.
- Los pagos aceptados son efectivo, tarjeta, transferencia, Bre-B, Daviplata y Nequi. Permitir combinar medios de pago.
- Con vendedor identificado, permitir cobrar todo el pedido en efectivo exacto desde la vista de venta, usando el cliente y el domicilio del pedido. La revisión de cobro permite cambiar cliente, vendedor y medios, agregar propina, aplicar puntos online, calcular cambio y dividir la cuenta. Emitir un comprobante por cobro. Ver [AC-016-11](./specs/016-caja-ui/spec.md).
- Registrar pagos manualmente; no incluir inicialmente integración bancaria ni validación automática de transferencias.
- Entregar cambio únicamente sobre la parte pagada en efectivo. Los medios digitales no pueden registrar excedentes para convertirlos en cambio en efectivo.
- Los precios del menú son finales. Utilizar las tasas tributarias que proporcione el usuario, sin inventarlas a partir de los ejemplos de la maqueta.

### Crear productos desde ventas

- Incluir el botón **+ Nuevo producto**, disponible para todos los usuarios únicamente online.
- Abrir un formulario completo desde el inicio, basado en el flujo documentado de Alegra y adaptado a Nativos.
- Tipos disponibles:
  - **Producto Terminado:** llega del proveedor listo para vender y descuenta unidades del artículo.
  - **Producto Preparado:** se elabora en el local y descuenta los ingredientes de su receta al cobrar.
- Campos: nombre, referencia, categoría, unidad, presentación, precio final, impuestos y descripción; costo unitario accesible únicamente al dueño.
- Los impuestos se asignarán a cada producto después de crearlo. El campo es opcional y puede quedar en blanco al guardar y vender. Mostrar «Sin impuesto asignado» en el catálogo, sin tasa por defecto ni cálculo de impuesto para ese producto. Conservar el valor vacío, distinto de una tasa explícita del 0% o de una clasificación fiscal de exento. Asignaciones posteriores aplican a ventas nuevas y no recalculan ventas anteriores.
- Para preparados, incluir receta, ingredientes, cantidades, unidades, empaques, adicionales y sustituciones.
- Habilitar preparados para vender solo cuando la receta y sus conversiones estén completas.
- Crear el producto no debe borrar, cobrar ni reiniciar el pedido actual. Las existencias iniciales se registran por bodega mediante movimientos de inventario.
- Para usuarios distintos del dueño, no exponer costos ni permitir su edición. Un costo desconocido queda pendiente, no se trata como costo cero.

### Cliente de la venta

- Incluir un desplegable con búsqueda por nombre, documento o celular y la opción **Consumidor final**.
- Añadir el botón **+ Nuevo cliente**, disponible para todos los usuarios online.
- Nombre, documento y celular obligatorios; correo y dirección opcionales.
- Guardar y seleccionar el nuevo cliente sin perder el pedido. Evitar registros duplicados por documento.
- Sin conexión, permitir seleccionar clientes previamente sincronizados; la creación de clientes requiere internet.

### Editar y eliminar productos

- Cada línea tendrá botones **Editar** y **Eliminar**.
- Permitir cambiar cantidad, presentación, adicionales, sustituciones y notas.
- Todos los usuarios podrán aplicar descuentos sin autorización de otro usuario, por porcentaje o valor. El descuento no puede exceder el importe de la línea.
- Mantener el precio de catálogo y el impuesto configurado; recalcular el importe de la venta a través del descuento y las opciones seleccionadas.
- Los cambios aplican exclusivamente al pedido actual, sin modificar el catálogo ni la receta general.
- Recalcular inmediatamente totales y consumo previsto de ingredientes.
- Quitar una línea sin enviar de inmediato y registrar la acción automáticamente.
- Registrar cambios de pedidos ya enviados a preparación y distinguir productos recuperables de los ya preparados.

### Cancelar antes de facturar

- Incluir el botón **Cancelar venta** para todos los usuarios, sin aprobación de otro usuario.
- Pedir confirmación para evitar cancelaciones accidentales. Confirmar la acción no equivale a exigir autorización de un encargado.
- Si el pedido ya se envió a preparación, registrar automáticamente la acción y preguntar qué unidades se prepararon para contabilizar el desperdicio correspondiente.
- Al cancelar o quitar unidades enviadas, el cajero indicará cuántas ya se prepararon: esas unidades generan desperdicio; las restantes se cancelan sin consumo. No requiere aprobación de otro usuario.
- Registrar eliminaciones y cancelaciones en auditoría.
- Después de facturar, utilizar el flujo de devolución autorizado; no borrar la venta original.

### Propina y comprobante

- Incluir propina voluntaria como valor o porcentaje antes de cobrar.
- La propina porcentual se calcula sobre los productos después de descuentos y antes del canje de puntos, sin incluir domicilio.
- Redondear el importe final al peso más cercano, conservando precisión interna. La distribución de redondeos e impuestos entre líneas se concretará en el contrato de cálculo.
- Mostrarla separada de productos, descuentos e impuestos, en pedido, comprobante, cierre y reportes.
- Separar también los cobros de domicilio de los ingresos por productos.
- La propina y los domicilios no generan puntos.
- Emitir inicialmente comprobantes internos, con numeración única por sucursal y caja, independiente de internet.
- Mostrar descuentos positivos por producto y el detalle de impuesto cuando tenga una asignación. Omitir el identificador técnico del recibo y su copia. La impresión usa el mismo detalle que la pantalla. Ver [AC-016-12](./specs/016-caja-ui/spec.md).
- Para clientes inscritos, mostrar los puntos de la compra y el saldo disponible. Offline: puntos pendientes de sincronización y último saldo conocido, claramente identificados.

## 5. Inventario, compras y proveedores

- Distinguir materias primas, productos preparados, productos terminados y empaques/consumibles.
- Registrar compras pagadas, proveedor, productos, cantidades, costos y forma de pago. No incluir cuentas por pagar inicialmente.
- El encargado registra la compra completa de su local, incluidos precios de compra y valor pagado. Puede consultar esos importes dentro de compras; esta excepción no habilita reportes de costos de recetas ni márgenes.
- Convertir compras por empaque a unidades base: por ejemplo, una bolsa de pulpa de 1 kg se convierte en 1.000 g.
- Controlar cantidades y mínimos por artículo y bodega, sin lotes ni vencimientos en la primera versión.
- Registrar traslados con despacho y recepción, conteos físicos, ajustes con motivo, desperdicios, daños y consumo interno.
- Permitir ventas con inventario negativo, mostrando una alerta.
- Calcular costo promedio ponderado por artículo y bodega. Identificar márgenes pendientes cuando no exista un costo fiable.
- En devoluciones, reingresar únicamente artículos recuperables. Lo preparado o no recuperable se registra como pérdida, evitando duplicar el consumo ya contabilizado.
- Las compras, traslados y cambios administrativos de inventario requieren conexión.

## 6. Recetas

- Buscar preparados por nombre, referencia o presentación y abrir su receta desde los resultados.
- Incluir el botón **+ Nueva receta** y un formulario completo, disponibles online para todos los usuarios.
- Campos: nombre, Producto Preparado asociado, presentación, ingredientes, cantidades, unidades, empaques, adicionales, sustituciones e instrucciones opcionales.
- Permitir agregar, editar y eliminar ingredientes y guardar borradores.
- Activar solo recetas con cantidades y conversiones completas; un borrador no habilita el producto para vender.
- Calcular el costo de la receta y mostrarlo exclusivamente al dueño.
- Mantener recetas por presentación y compartirlas entre locales.
- Descontar la materia prima efectivamente seleccionada: una sustitución reemplaza el consumo del ingrediente original; un adicional agrega su consumo y precio.
- Versionar recetas. Guardar la versión y las modificaciones utilizadas en cada venta para no alterar operaciones anteriores.
- No implementar producción por lotes en esta primera versión.

## 7. Caja, ingresos y salidas

- Apertura con base, un responsable por turno y un único turno activo por caja.
- El responsable puede continuar el mismo turno desde otro navegador con sesión online y los pendientes del equipo receptor resueltos. Se conservan la apertura, la base y los movimientos sincronizados. Cada instalación conserva su cola y recupera los acuses en su perfil de origen. Los pendientes tardíos después del cierre quedan para conciliación. Ver [AC-018-05 a 07](./specs/018-caja-access/spec.md).
- Registrar ventas, entradas, gastos, retiros y devoluciones; distinguir movimientos de efectivo de otros medios de pago.
- Cerrar mediante conteo, efectivo esperado, efectivo contado y diferencias.
- Separar propinas y cobros de domicilio. En devoluciones, permitir seleccionar importes de ambos conceptos hasta sus saldos efectivamente pagados y no devueltos (confirmado el 14-09-2026).
- Mantener pedidos, turno y movimientos al cerrar/reabrir el navegador o reiniciar el equipo sin internet.
- Preparar el resumen de WhatsApp después de confirmar y sincronizar el turno. El envío real sigue desactivado.

## 8. Clientes y domicilios

- Registro único de cliente con identidad, contacto, historial de compras y direcciones.
- Inscripción opcional a fidelización vinculada al cliente existente.
- Domicilios ingresados manualmente a partir de pedidos recibidos por teléfono, WhatsApp u otros medios externos.
- Registrar dirección, costo de envío, repartidor y estado del pedido.
- No incluir inicialmente tienda online, recepción automática desde WhatsApp ni integraciones con plataformas de domicilios.

## 9. Fidelización

Módulo independiente en el menú principal.

- Buscar, inscribir y consultar clientes del programa sin crear duplicados.
- Mostrar saldo, puntos pendientes e historial de acumulación, canjes, devoluciones y ajustes, vinculados a las ventas.
- Regla inicial: **1 punto por cada $1.000 pagados en productos** después de descuentos, excluyendo propinas, envío y montos pagados con puntos.
- Regla inicial: **cada punto vale $10** y el canje puede cubrir hasta el **20% del valor de los productos**.
- La base de acumulación usa precios finales con impuestos incluidos, después de descuentos y de restar lo pagado con puntos. El límite de canje del 20% usa el valor de productos con impuestos después de descuentos, antes del propio canje, sin propina ni envío.
- Al devolver una compra pagada parcialmente con puntos, restituir los puntos usados y devolver únicamente el dinero efectivamente pagado, proporcionalmente a los productos devueltos. No convertir puntos en efectivo. También se revierten los puntos generados por esos productos, según la regla de saldo negativo acordada.
- Por defecto, acumular puntos enteros por compra, redondeando hacia abajo. Inicialmente no vencen.
- Agregar automáticamente los puntos al confirmar el cobro del cliente inscrito.
- Canjear desde ventas solo online, verificando el saldo central para impedir doble uso entre sucursales.
- Las ventas offline generan puntos pendientes, que se confirman al sincronizar. No presentar un saldo desactualizado como disponible en tiempo real.
- No duplicar puntos por reintentos, sincronización o reimpresión. Ajustar puntos por devoluciones relacionadas con la compra original.
- Si al revertir puntos de una compra devuelta el cliente ya los gastó, permitir saldo negativo y bloquear nuevos canjes hasta disponer de saldo suficiente; no bloquear compras. La asignación exacta para devoluciones parciales se especificará en el contrato.
- No otorgar puntos retroactivos por el historial migrado desde Alegra.
- Todos los usuarios pueden inscribir clientes, consultar puntos y aplicar canjes. La inscripción requiere conexión.
- Solo el dueño puede ajustar saldos manualmente o cambiar equivalencias, límite de canje y vencimiento; registrar motivo y auditoría.
- Cambiar reglas no debe recalcular compras pasadas.
- Exportar a Excel clientes inscritos, puntos acumulados, canjeados y saldos.

## 10. Roles y auditoría

| Función | Dueño | Encargado | Cajero |
| --- | --- | --- | --- |
| Vender, editar pedidos y cobrar | Sí | Sí | Sí |
| Aplicar descuentos | Sí | Sí | Sí |
| Eliminar líneas y cancelar antes de facturar | Sí | Sí | Sí |
| Crear productos, recetas y clientes online | Sí | Sí | Sí |
| Inscribir clientes y aplicar canjes | Sí | Sí | Sí |
| Compras y control administrativo de inventario | Sí | Su local | No por defecto |
| Registrar y consultar importes de compras | Sí | Su local | No |
| Autorizar devoluciones posteriores al cobro | Sí | Su local | No por defecto |
| Consultar o editar costos y ver márgenes | Sí | No | No |
| Ajustar puntos o reglas de fidelización | Sí | No | No |
| Configurar usuarios, agentes e integraciones | Sí | No por defecto | No por defecto |

Los perfiles serán configurables y limitables por sucursal. Las restricciones de costos deben aplicarse en la API y los datos entregados al cliente, no solamente ocultando controles. La captura y consulta de importes de compras por el encargado es una excepción explícita; no le concede acceso al costo de recetas, costeo promedio ni márgenes.

Auditar usuario o agente, sucursal, equipo, fecha, motivo y cambios realizados. Conservar trazabilidad de ventas, recetas, inventario, descuentos, cancelaciones, devoluciones, puntos, importaciones y configuraciones. Corregir operaciones confirmadas con movimientos relacionados; no borrarlas ni sobrescribir su historia.

Las reglas anteriores sustituyen expresamente la propuesta inicial que exigía autorización para descuentos y cancelaciones previas al cobro.

## 11. Informes y exportación a Excel

- Ventas por fecha, sucursal, producto, cliente y medio de pago.
- Ventas por vendedor con importes netos de productos y propinas, comisión conocida y líneas con comisión pendiente.
- Caja, turnos, ingresos, salidas y diferencias de cierre.
- Existencias, mínimos, movimientos, compras y desperdicios por bodega.
- Costos de recetas, costo de ventas y margen bruto, visibles solo al dueño; gastos operativos separados. No equivale a contabilidad completa.
- Fidelización y movimientos de puntos.
- Botón **Descargar Excel (.xlsx)** en los reportes correspondientes.
- Exportar todos los registros que cumplen los filtros, no solo la página visible.
- Incluir período, sucursal/bodega, fecha de generación, detalle y totales pertinentes.
- Aplicar los mismos permisos al reporte en pantalla y al archivo exportado.
- Mostrar la fecha de última sincronización cuando falten datos de alguna sucursal.

## 12. Reportes por WhatsApp

La implementación prepara reportes en vista previa y permite descargar el Excel y consultar el detalle con sesión autorizada. El envío real sigue desactivado. El alta de Meta, la configuración del emisor, las plantillas y el costo del servicio siguen pendientes de una decisión operativa del dueño. Ver [guía de WhatsApp](./docs/operations/whatsapp.md).

### Inventario en mínimos

- Avisar cuando el saldo alcance o quede por debajo del mínimo configurado.
- Incluir sucursal, bodega, artículo, cantidad disponible, unidad y mínimo.
- Preparar un resumen diario con los mínimos de ambos locales a las 8:00 a. m. de Colombia. El destinatario acordado es el dueño en su celular personal y el emisor será el WhatsApp Business del negocio.
- Evitar enviar un mensaje repetido por cada venta del mismo artículo.
- Si hubo desconexión, evaluar el saldo actualizado después de sincronizar antes de enviar la alerta.

### Cierre de turno

- Preparar automáticamente el reporte al confirmar y sincronizar el cierre.
- Destinatario único: dueño. Cada cierre confirmado y sincronizado prepara un solo aviso con cierre y consolidado de ventas de Centro y Milán de la fecha colombiana del cierre, sujeto a disponibilidad del servicio. No esperar al otro local: indicar consolidado parcial si queda turno abierto o falta un cierre del día. Mostrar ventas netas, cantidad, medios, propinas/domicilios netos y última sincronización; advertir que sólo incluye hechos sincronizados.
- Incluir sucursal, cajero, horario, ventas, medios de pago, base, entradas, salidas, devoluciones, efectivo esperado, contado y diferencia.
- Mostrar propinas y domicilios separados.
- Incluir un enlace autenticado al reporte completo con descarga en Excel.
- Conservar el cierre local hasta sincronizarlo. Cuando se autorice y configure el envío real, registrar estados y errores del proveedor, y evitar reintentos automáticos ante un resultado incierto.

## 13. API y MCP para agentes de IA

La API documentada y el servidor MCP comparten validaciones y aplican permisos por agente y sucursal. El endpoint publicado `/api/agent/v1/mcp/read-only` admite consultas de catálogo, recetas activas, existencias, movimientos e informes autorizados. En Codex, consultar primero `nativos_context_get`, completar la paginación con `nextCursor` y revisar `lastSynchronizedAt` antes de presentar resultados como actuales. Ver [spec 010](./specs/010-agent-api/spec.md) y [guía de conexiones](./docs/operations/agent-connections.md).

Capacidades de la API autenticada:

- Consultar productos, recetas, existencias y movimientos.
- Consultar ventas y generar reportes descargables.
- Cargar inventario masivamente por bodega.
- Crear productos con presentaciones, ingredientes, cantidades y recetas.

Condiciones:

- Usar identidades y credenciales revocables por agente; no incorporar secretos en código, documentos o registros visibles.
- Reutilizar las validaciones y reglas del sistema; no dar acceso directo irrestricto a la base de datos.
- Validar cargas con vista previa y errores por fila, distinguiendo inventario inicial, entradas y ajustes.
- Usar identificadores de operación para que reintentos no dupliquen productos, existencias ni reportes.
- Auditar consultas y cambios según su naturaleza, preservando la identidad del agente.
- Consultar datos sincronizados e indicar sucursales con información pendiente.
- Respetar las restricciones de costos y demás permisos del agente.

## 14. Arquitectura web vigente

La arquitectura web implementa DEC-021, confirmada el 15-09-2026.

- Sitio único: React y TypeScript, Administración y Caja bajo el mismo origen y sesión.
- Caja offline: IndexedDB transaccional, Web Locks entre pestañas, Web Crypto para concesiones/custodia y service worker para cargar la interfaz sin red.
- Navegadores objetivo en Windows: Edge y Chrome. Los equipos de Caja se conectan directamente al sitio alojado.
- Servidor: API Node.js/TypeScript y PostgreSQL central.
- Compartir reglas de cálculo entre caja y servidor.
- API autenticada para administración, sincronización e importaciones. MCP como adaptador de la misma API.
- Operaciones de venta con dinero y cantidades representados de forma precisa, sin depender de errores de coma flotante.
- Registrar cobro, consumo y movimiento de caja en una misma transacción local antes de confirmar al usuario.
- Sincronización con operaciones únicas, reintentos y confirmación central; no eliminar pendientes sin acuse de recibo.
- Tras un corte con historial archivado, un cursor central vacío admite el sucesor inmediato del último acuse verificado para esa instalación. Reenviar una operación archivada idéntica devuelve su acuse sin repetir efectos. Las discontinuidades desconocidas quedan pendientes. Ver [AC-007-08](./specs/007-offline-sync/contracts/sync-v1.md).
- Conservar precios y versiones de recetas aplicados durante la desconexión.
- Cola de impresión y reimpresión identificada como copia; una falla de impresión no repite el cobro.
- Los respaldos centrales cubren operaciones sincronizadas. El respaldo lógico del corte se restauró en una base aislada. PITR está habilitado y su ensayo de restauración sigue pendiente.
- Cada local dispone únicamente de su computador, sin otro equipo ni disco externo para respaldo offline. Las copias en el mismo disco ayudan ante ciertos errores lógicos, pero no protegen contra pérdida total del equipo o disco. Las operaciones aún no sincronizadas podrían perderse en ese caso; no prometer pérdida cero. Diseñar sincronización automática al reconectar y recuperación con alcance explícito.
- Alojamiento vigente en Railway con Node.js/Fastify y PostgreSQL. Staging y producción usan configuraciones y bases separadas.

### Acceso a Caja

- La sesión online con usuario y contraseña autoriza Caja según los permisos de la cuenta. Se prepara automáticamente la instalación y se recupera la sucursal autorizada guardada para esa cuenta, o su primera sucursal disponible.
- La instalación identifica el cursor de sincronización. Cada perfil conserva sus pedidos y pendientes. Cambiar de sucursal dentro de la sesión requiere sincronizar y conserva el turno al volver. Ver [AC-018-08 a 16](./specs/018-caja-access/spec.md).

### Operación offline

- El acceso offline requiere validación previa de la cuenta en ese perfil del navegador y conserva sus permisos locales.
- Al agotar siete días desde la última validación online, bloquear nuevos cobros y aperturas. Conservar consultas autorizadas, pedidos guardados, el cierre del turno existente y los pendientes.
- Vender, seleccionar clientes sincronizados, editar pedidos, aplicar descuentos, registrar propinas, cancelar y manejar turnos de caja.
- Recuperar pedidos y transacciones tras cerrar/reabrir el navegador o reiniciar el equipo.
- Sincronizar mientras el sitio esté abierto y al reabrir/reconectar. No depender de ejecución en segundo plano con todas las pestañas cerradas.
- Mantener el mismo perfil y origen; borrar los datos del sitio puede eliminar pendientes. Solicitar almacenamiento persistente, sin presentarlo como garantía de recuperación ante pérdida del disco.
- Acumular puntos pendientes; no canjear offline.
- Crear productos, recetas y clientes requiere conexión. También requieren conexión las compras, traslados y cambios administrativos.
- Las revocaciones y cambios de permisos remotos se reciben al reconectar.
- Los reportes centrales muestran la última sincronización disponible por local. Los pendientes que solo existen en un navegador quedan fuera de esos reportes.

## 15. Importación y cambio de sistema

La migración histórica de Alegra está diferida. Los criterios de extracción y conciliación aplican cuando se autorice ese trabajo. El corte operativo de octubre preservó los datos maestros y saldos de Nativos.

- Fuente oficial del catálogo: `../datos/catalogo-e-inventario/Maestro_inventario_Nativos_2026.xlsx`, contrastado con `../datos/recetas-y-costos/Formulaciones 2026.docx`.
- Revisar ingredientes, productos activos, presentaciones, conversiones pendientes, sustituciones y sus precios antes de importar.
- `../datos/alegra/Snapshot_Alegra_2026-09-03.xlsx` contiene catálogo e inventario. El historial de ventas requiere una extracción aparte.
- Recuperar de Alegra todas las ventas disponibles desde el primer registro. El usuario cuenta con acceso de administrador; utilizar una conexión segura y verificar cobertura de todos los documentos usados.
- Conservar identificadores externos, fechas, estados, productos, clientes, impuestos y pagos disponibles.
- Migrar el historial para consulta sin descontar el inventario actual, modificar turnos nuevos ni generar puntos retroactivos.
- No inventar costos, sucursales u otros datos históricos ausentes.
- Conciliar cantidades de documentos y totales por período contra Alegra.
- Para el piloto, validar inventario y costos con una muestra representativa; GO-02 quedó completada el 18-09-2026 con un producto y un insumo. Cargar progresivamente las cantidades y costos restantes con datos revisados, sin inventar valores; un costo desconocido permanece desconocido.
- Realizar ensayos en Milán y Centro antes de la puesta en marcha conjunta.

## 16. Pruebas de aceptación

1. Venta de batido de 12 onzas: descontar exactamente su receta; repetir con adicionales y sustituciones.
2. Venta de Producto Terminado: descontar unidades, sin consumo de receta.
3. Crear productos, clientes y recetas sin perder el pedido; impedir activar preparados incompletos y proteger costos por rol.
4. Editar cantidades, eliminar líneas, descontar por porcentaje/valor y cancelar sin aprobación; registrar desperdicios cuando corresponda.
5. Dividir cuentas y combinar pagos sin duplicar ventas, impuestos, consumo ni puntos.
6. Propina por valor/porcentaje: total correcto y exclusión de la base de puntos.
7. Fidelización: acumulación automática, límite de canje, comprobante, devoluciones y canjes simultáneos entre locales.
8. Simular siete días offline, reinicios y reconexiones interrumpidas sin perder ni duplicar transacciones; impedir creación online durante el corte.
9. Impresión de 80 mm, comandas, reimpresión y apertura del cajón en equipos reales.
10. Cierre por cajero, efectivo esperado/contado, diferencias y separación de propinas y domicilios.
11. Exportar a Excel todos los resultados filtrados, con totales correctos y permisos aplicados.
12. Verificar permisos y paginación de las consultas MCP. En la API autenticada, probar validaciones de recetas, cargas con errores y reintentos sin duplicados.
13. Verificar la preparación de reportes de WhatsApp, cierres offline pendientes, estados y ausencia de duplicados. Probar el envío real cuando se configure y autorice.
14. Ensayar restauraciones de respaldos, incluida la prueba PITR pendiente. Conciliar el historial con Alegra cuando se retome la migración.
15. Modo claro/oscuro, contraste, teclado, formularios y navegación en escritorio y pantallas pequeñas.
16. Acceder a Caja online desde otro navegador y continuar el mismo turno con su responsable, base y movimientos. Verificar la cola independiente y la conciliación tardía.
17. Agregar productos sin opciones, cobrar en efectivo exacto y emitir un solo recibo. Comprobar que el recibo y su copia conservan descuentos e impuestos asignados con el mismo detalle en pantalla e impresión.
18. Reenviar una operación archivada y retomar su secuencia desde el último acuse verificado. Conservar pendientes con predecesor desconocido.

## 17. Pendientes y límites

Pendientes registrados de puesta en marcha:

- **GO-04.** Acreditar la restauración PITR aislada y cerrar retención, objetivos de recuperación, presupuesto y responsable. [Registro de validaciones](./docs/operations/real-sales-readiness.md).
- **GO-05.** Probar impresoras USB de 80 mm, controladores de Windows y cajones en ambos locales. Milán usa T80A y Centro usa NP / New Print T82E. Cada local comparte una impresora para comprobantes y comandas. [Protocolo de hardware](./docs/operations/hardware-acceptance.md).
- **GO-06.** Registrar la autorización formal del dueño y la ventana de cambio conjunto una vez completadas las comprobaciones operativas. GO-01 y GO-02 se completaron en el piloto. El dueño descartó GO-03 y DEC-009 el 18-09-2026, por lo que la primera versión conserva comprobantes internos.

La carga restante de inventario y costos es progresiva. Revisar conversiones, productos activos y precios de adicionales y sustituciones antes de importarlos. Los impuestos son opcionales y se configuran por producto cuando Nativos suministra la tasa. La migración histórica de Alegra y el envío real de WhatsApp continúan diferidos.

Fuera de la primera versión: producción por lotes, lotes/vencimientos, ventas a crédito, cuentas por pagar, contabilidad completa, tienda online, integraciones bancarias, recepción automática de domicilios y emisión fiscal/electrónica. La ausencia de esta última no es una puerta operativa de esta versión.

No se ha fijado una fecha límite de lanzamiento ni un presupuesto mensual aprobado.

## 18. Referencias revisadas

- [Crear productos en Alegra POS](https://ayuda.alegra.com/int/crea-y-gestiona-tus-productos-desde-el-sistema-punto-de-venta-pos).
- [Editar productos durante una venta](https://ayuda.alegra.com/int/edita-tus-productos-mientras-vendes-pos).
- [Clientes en Alegra POS Colombia](https://ayuda.alegra.com/col/gestiona-tus-contactos-en-pos).
- [Consulta de facturas en la API de Alegra](https://developer.alegra.com/reference/get_invoices).
- [Publicación inicial de Nativos en Railway y verificación de PITR](./docs/evidence/railway-deployment-2026-09-18.md).

Las decisiones explícitas de Nativos tienen prioridad sobre el comportamiento de referencia de Alegra. Los formularios se adaptan a los tipos de productos y permisos acordados, sin copiar reglas ajenas al negocio.

## Aclaración de entorno — 13 de septiembre de 2026

El volumen diario y por hora pico todavía se desconoce. Medirlo con el historial disponible y el piloto; los escenarios sintéticos de rendimiento deberán identificarse como objetivos de prueba, nunca como ventas reales. La configuración tributaria se completará por producto después de su creación. Ver [registro de decisiones](./docs/decisions.md), aclaración SDD 3.
