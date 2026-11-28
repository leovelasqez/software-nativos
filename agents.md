# Instrucciones para agentes — Software Nativos

## Fuente de verdad y estado

Lee [software-nativos.md](./software-nativos.md) para conocer el alcance del producto. Para determinar el estado de una capacidad, consulta su especificación, la implementación en `main` y la evidencia de verificación o publicación. [El índice de especificaciones](./specs/README.md) y [handoff.md](./handoff.md) conservan hitos históricos con el estado que tenían al registrarse.

## Estado al 28-11-2026

- **Versión publicada.** El último commit de código en `main` y GitHub es `39fefd8` (23-11-2026). Se publicó en `nativos-web`, primero en `staging` y luego en `production`. El 28-11 se comprobó HTTP 200 y coincidencia de los 13 recursos públicos con el artefacto de esa versión en ambos entornos. Los registros locales `.local/railway-39fefd8-staging.json` y `.local/railway-39fefd8-production.json` conservan además las 9 comprobaciones de autenticación y origen de la publicación. Las comprobaciones alojadas fueron de solo lectura.
- **Caja web.** Centro y Milán usan el mismo sitio para Administración y Caja. La cuenta entra online con usuario y contraseña y recupera su sucursal autorizada. El navegador se prepara automáticamente y conserva su propia cola de sincronización. La misma cuenta puede continuar un turno compartido desde otro navegador. Los pendientes que todavía existen solo en un perfil se recuperan desde ese perfil. El acceso offline requiere validación previa en el perfil y conserva el límite de siete días para nuevos cobros y aperturas. Ver [acceso a Caja](./specs/018-caja-access/spec.md) y [contrato de Caja web](./contracts/browser-pos-v1.md).
- **Cobro y recibo del 23-11.** Agregar un producto sin opciones suma una unidad directamente. Con vendedor identificado se puede cobrar el pedido completo en efectivo exacto desde la venta. Los demás pagos conservan la revisión de cliente, vendedor, propina, cambio, división y medios. Al retirar unidades de una comanda se indica cuántas estaban preparadas. El recibo y su copia omiten el identificador técnico, muestran descuentos positivos e incluyen detalle de impuesto cuando tiene asignación, también al imprimir. Ver AC-016-11/12 en [la especificación](./specs/016-caja-ui/spec.md) y [las pruebas con datos sintéticos](./docs/evidence/caja-ui.md).
- **Sincronización después del corte.** Desde el 18-11, una instalación con cursor central vacío puede continuar desde el sucesor inmediato de su último acuse archivado verificado. El reenvío idéntico de una operación ya archivada recupera el acuse sin duplicar efectos. Un predecesor desconocido deja la operación pendiente. Conservar identidad, secuencia y huellas de la cola. Ver AC-007-08 en [el contrato de sincronización](./specs/007-offline-sync/contracts/sync-v1.md).
- **Administración.** En Recetas se buscan productos preparados por nombre, referencia o presentación y se accede desde los resultados. Las correcciones recientes de Administración y Caja cubren navegación móvil, foco, contraste, formularios y acciones de tablas. La spec 021 está publicada desde el 09-11 y mantiene el mapa y la auditoría de máquinas de estados. Ver [recorrido visual](./docs/evidence/recorrido-visual-2026-11-12.md) y [evidencia de publicación de estados](./docs/evidence/state-machines-publication-2026-11-09.md).
- **Corte operativo del 15-10.** El dueño confirmó ambas cajas detenidas y con todos los pendientes sincronizados. La limpieza se ejecutó y se verificó en producción. Se retiró el historial operativo de la base activa y se conservaron configuración, clientes, puntos y existencias. La base original quedó preservada y el respaldo lógico se restauró en una base aislada. Evidencia privada en `.local/launch-cleanup-execution.md` y `.local/launch-cleanup-result.json`. Cualquier nuevo corte requiere su propia autorización y confirmación de sincronización.
- **Pendientes documentados.** Falta acreditar la restauración PITR y cerrar sus parámetros operativos, validar impresoras y cajones en ambos locales y registrar el cierre formal de las puertas operativas. Siguen diferidas la migración histórica de Alegra y la activación del envío real de WhatsApp. Ver [validaciones operativas](./docs/operations/real-sales-readiness.md), [aceptación de hardware](./docs/operations/hardware-acceptance.md) y [WhatsApp](./docs/operations/whatsapp.md).

## Flujo obligatorio de Spec Driven Development

Antes de implementar una capacidad, lee también [README.md](./README.md), [el proceso SDD](./docs/sdd.md), [la matriz de trazabilidad](./specs/README.md), la especificación afectada y sus decisiones abiertas. Para decisiones técnicas, consulta [arquitectura](./docs/architecture.md) y [decisiones pendientes](./docs/decisions.md).

- Orden de trabajo: requisito identificado → escenario de aceptación → diseño y contratos → tareas → código → pruebas y evidencia.
- No convertir propuestas, borradores o casillas marcadas por el propio agente en autorización del usuario. Una autorización existente para el alcance es suficiente; no pedir aprobación por cada tarea rutinaria.
- No implementar comportamientos con decisiones de negocio pendientes. Continuar con tareas independientes y consultar solo lo que bloquee el siguiente incremento.
- Antes de cambios productivos, completar `plan.md` y `tasks.md` junto al `spec.md` de la capacidad, usando las plantillas de `specs/_templates/`. Crear contratos de datos/API/sincronización cuando existan interfaces afectadas.
- Vincular tareas y pruebas con identificadores `REQ-NNN-NN` y `AC-NNN-NN`. Mantener especificación, contratos, implementación y evidencia alineados en el mismo cambio.
- Probar reglas de negocio en su dominio, persistencia y permisos en integración y los flujos críticos de usuario de extremo a extremo. No reducir la validación a revisar pantallas.
- Mantener el estado real de cada capacidad: consultar specs/README.md y sus evidencias para distinguir alcances locales, publicaciones verificadas y pendientes operativos. Las publicaciones concretas de Railway están registradas; no inferir autorización comercial de ellas.
- No introducir microservicios, colas externas o herramientas de generación por etiqueta metodológica. Justificar cambios arquitectónicos con una decisión registrada y evidencia.
- No es obligatorio instalar un framework SDD: el flujo inicial utiliza Markdown y, cuando se autorice implementar, contratos y pruebas versionados con el código.

La especificación detalla el plan de producto; no puede contradecirlo. Si se detecta una contradicción, documentarla y resolverla con la instrucción vigente del usuario antes de implementar la parte afectada.

La implementación local está autorizada por el usuario desde el 13-09-2026. Avanza dentro del alcance concedido. Las publicaciones, operaciones comerciales, contrataciones y escrituras en Alegra requieren autorización para el alcance correspondiente. Las autorizaciones de publicación ya concedidas se describen abajo.

Las instrucciones nuevas del usuario prevalecen. Si cambian el alcance, actualiza el plan y estas instrucciones cuando sea pertinente. No recuperes reglas descartadas de versiones anteriores.

## Autorizaciones y decisiones registradas

El 09-11-2026, después de la validación local de máquinas de estados (spec 021), el usuario autorizó su despliegue en Railway. Se publicó la versión verificada de staging a `nativos-web/production`, conservando las correcciones de acceso a Caja y el envío real de WhatsApp desactivado. La verificación alojada fue de solo lectura.

El 25-09-2026 el usuario autoriza expresamente hacer commit, push y desplegar en Railway las correcciones verificadas de NAT-UAT-01/02/03. Esta autorización cubre publicar la versión en el servicio existente `nativos-web`, entorno `production`, y comprobar su salud. No implica modificar datos comerciales, configurar integraciones externas ni sustituir las comprobaciones físicas pendientes.

El 07-10-2026, después de verificar el comprobante de cierre de caja (AC-006-07/08/09), el usuario autoriza publicarlo en Railway: «ok, publicala en railway». Registrar el cambio y publicarlo en el servicio existente `nativos-web`, entorno `production`; verificar salud y entrega del artefacto. No operar turnos ni modificar datos comerciales para comprobar la publicación.

En la continuación de ese mismo comprobante publicado, el usuario solicita consultarlo antes de cerrar para comprobar los movimientos (AC-006-10/11). La revisión conserva el turno abierto y no inventa conteo ni diferencia. La ampliación continúa la publicación del comprobante autorizada en esta conversación, en el mismo servicio y con pruebas sintéticas; la comprobación en producción sigue siendo de solo lectura.

La solicitud siguiente simplifica la estructura del comprobante según una foto (AC-006-12/13). Conservar los importes/identificadores reales y todos los medios registrados, con detalle consultable en pantalla e impresión compacta. Se mantiene la publicación del mismo comprobante en el servicio autorizado, sin operar turnos comerciales para verificarla.

En la continuación de esa corrección del sistema publicado, el usuario reporta el bloqueo de caja en otro computador y elige la opción 1: continuar el mismo turno. Aplicar AC-018-05/06/07 conservando responsable, base, movimientos y pendientes. La corrección se verifica con datos sintéticos y se entrega en el mismo repositorio/servicio; no abrir, cerrar ni registrar movimientos en los turnos comerciales para probarla.

La aclaración posterior «La única restricción para acceder debe ser usuario y contraseña» elimina la autorización independiente del navegador para sesiones online (AC-018-16). Usar la instalación solo como cursor; la sesión validada autoriza el acceso según la cuenta. La continuación incluye actualizar con seguridad la pantalla de login y publicar en el mismo servicio autorizado. Conservar todos los datos y las comprobaciones de operaciones offline.

El 01-11-2026 el usuario solicita quitar la activación de Caja por navegador: solo usuario y contraseña. Aplicar AC-018-12/13/14 por encima del requisito histórico de dueño de AC-018-09. Preparar la caja automáticamente al validar credenciales online, conservando permisos por sucursal, datos locales y continuidad de turnos. No exigir activación manual en navegadores nuevos ni privados. Offline sigue necesitando una validación previa en ese perfil.

El mismo día autoriza «Haz el despliegue en Railway». La continuación corrige el rechazo de una autorización antigua en el equipo de Centro (AC-018-15), verifica con datos sintéticos y publica en el mismo servicio `nativos-web/production`. No requiere volver a pedir autorización para completar esta corrección. Conservar datos del navegador y cursores; no operar turnos comerciales para probarla.

El 15-10-2026 el usuario autorizó hacer commit y push sin secretos ni datos sensibles y alinear GitHub, producción y staging con la misma versión verificada, manteniendo datos y credenciales separados por entorno. El corte operativo autorizado ese día se completó tras las confirmaciones del dueño y quedó registrado arriba.

El 15-10-2026 el usuario autoriza publicar la conexión MCP de consulta verificada (spec 010, REQ-010-05/06): «Si, publicala». Publicar en el servicio existente `nativos-web`, entorno `production`, y verificar salud y fronteras de autenticación. La continuación incluye configurar Codex con una credencial privada de solo lectura si existe una sesión autorizada del dueño; no exponer secretos ni modificar ventas, inventario o Alegra. Conservar los cambios ajenos de Caja que ya estaban en el árbol y excluirlos del paquete de este incremento.

El 14-10-2026 el usuario solicita construir mediante SDD y probar antes de publicar en Railway la separación de vendedores de la cuenta de caja (spec 020). Autoriza la publicación de esa capacidad verificada en el servicio existente nativos-web/production. Propina al vendedor original, comisión fija por producto proporcional al descuento y neta de devoluciones, importes aún sin definir y último vendedor recordado. No crear vendedores ni comisiones comerciales ficticias. Conservar actor, permisos y responsable del turno.

## Contexto del negocio

- Nativos opera en Milán y Centro, con una caja por local.
- Un único sitio web para Administración y Caja; Caja funciona offline hasta siete días en el navegador (DEC-021, confirmación del 15-09-2026).
- Catálogo, precios y recetas compartidos; existencias por bodega y sucursal.
- Español, COP y America/Bogota.
- Maqueta actual: `C:\Users\pc\.codex\visualizations\2026\09\13\01a099a7-cd22-7ef0-8855-f075079607e8\nativos-interfaz.html`.

## Reglas que deben preservarse

1. **Producto Terminado** se compra listo para vender y descuenta unidades. **Producto Preparado** descuenta los ingredientes de su receta al cobrar.
2. Preparación/comanda no descuenta inventario. Cancelar algo ya preparado exige registrar desperdicio sin duplicar consumos.
3. Permitir venta con existencias negativas y alerta. No habilitar recetas incompletas ni inventar conversiones.
4. Todos los usuarios pueden crear productos, clientes y recetas online, aplicar descuentos y cancelar ventas antes de facturar sin aprobación de otro usuario.
5. Los productos se crean con formulario completo. Nombre, documento y celular son obligatorios para clientes nuevos. Conservar Consumidor final.
6. Los cambios de una línea de pedido afectan solo la venta actual. Mantener precio de catálogo e impuesto; los descuentos y opciones recalculan el importe.
7. Costos de recetas, costeo promedio y márgenes son exclusivos del dueño. El encargado sí registra y consulta los importes de compras de su local. Aplicar el alcance de esta excepción en servidor, API y exportaciones sin exponer costos al cajero.
8. Propina voluntaria y domicilio se presentan por separado; no generan puntos.
9. Fidelización inicial: 1 punto por $1.000 pagados en productos, valor $10 por punto, canje máximo 20%, sin vencimiento. Excluir descuentos, propina, envío y pagos con puntos de la base correspondiente.
10. Puntos offline quedan pendientes; canje solo online. No duplicar puntos al sincronizar o reimprimir ni otorgarlos por migraciones históricas.
11. Solo el dueño ajusta saldos y reglas de puntos. Todos pueden inscribir clientes online, consultar y canjear dentro de los límites.
12. Las devoluciones posteriores al cobro siguen sus permisos y trazabilidad. Cancelar antes del cobro no es borrar una venta facturada.
13. Conservar el verde `#00bf63`, la identidad Nativos, el menú lateral y el toggle claro/oscuro.
14. Propina porcentual sobre productos después de descuentos, antes del canje y sin envío; importe final al peso más cercano con precisión interna.
15. Cada cobro de cuenta dividida tiene cliente, comprobante y puntos propios. Revertir puntos de compras devueltas aunque produzca saldo negativo; bloquear canjes insuficientes, no compras.
16. Al cancelar o quitar unidades de una comanda, registrar cuántas ya se prepararon como desperdicio y cancelar las restantes sin consumo, sin aprobación de otro usuario.
17. Base de puntos: precios finales con impuestos, menos descuentos y canje. Límite de canje sobre productos después de descuentos y antes de canje. Devolver puntos utilizados y dinero pagado proporcionalmente a los productos devueltos; nunca convertir puntos en efectivo.
18. El cambio se entrega solo sobre efectivo; no aceptar excedentes digitales como cambio en efectivo.
19. Pasados siete días sin validación online, bloquear nuevos cobros y conservar consulta autorizada, pedidos guardados y cierre del turno, sin perder pendientes.
20. WhatsApp vigente 15-10-2026: sólo dueño en su celular personal, emisor Business del negocio. Mínimos consolidados a las 8:00 a. m. Colombia; cada cierre sincronizado reúne cierre y ventas del día de Centro/Milán, con cobertura parcial y última sincronización. El usuario autoriza implementar con SDD y desplegar únicamente staging. No hay portafolio Meta configurado: mantener envío real desactivado y no cambiar producción.

## Arquitectura implementada

La base vigente es React/TypeScript para el sitio único, IndexedDB/Web Crypto/Web Locks y service worker para Caja offline, y Node.js/TypeScript/PostgreSQL para servidor. Electron/SQLite/DPAPI de Caja son adaptadores históricos preservados para transición; no continuar desarrollando una aplicación de escritorio ni exigir servicio POS local en el producto. Inspecciona la implementación existente antes de crear estructuras nuevas; no asumas que la maqueta es una aplicación completa.

- Separar interfaz, reglas de negocio, persistencia y adaptadores de integración.
- Compartir cálculos y validaciones entre servidor y caja, con representación precisa de dinero y cantidades.
- Guardar venta, pagos, consumo y movimiento de caja de forma atómica.
- Utilizar identificadores de operación e idempotencia para sincronización, importaciones, puntos y notificaciones.
- Mantener versiones de recetas, precios y modificaciones aplicadas en cada operación histórica.
- Conservar pedidos y transacciones tras reinicios. Mostrar pendientes y última sincronización.
- No marcar registros locales como sincronizados antes del acuse central.
- No presentar datos remotos incompletos como información actual de todas las sucursales.
- No usar datos, tasas o cantidades ilustrativos de la maqueta como valores reales del negocio.

## Integraciones

### API y MCP

La API autenticada admite consultas, reportes, carga masiva de inventario y creación de productos con recetas según permisos. El MCP publicado en `/api/agent/v1/mcp/read-only` ofrece solo consultas y usa la API y sus validaciones. Desde Codex, empezar por `nativos_context_get`, usar las sucursales autorizadas, completar la paginación con `nextCursor` y verificar `lastSynchronizedAt` antes de presentar resultados como actuales. Los pendientes guardados solo en Caja quedan fuera de la consulta central. Ver [conexiones de agentes](./docs/operations/agent-connections.md) y [spec 010](./specs/010-agent-api/spec.md).

### Excel

Exportar `.xlsx` con todos los resultados filtrados, no solo la página visible. Incluir contexto del reporte y respetar permisos. Un botón que simula descarga no cumple la función productiva.

### WhatsApp

Separar preparación del reporte, cola de envío y seguimiento de entrega. Alertas de mínimos agrupadas y cierre por turno después de sincronizar. No enviar mensajes reales durante pruebas de interfaz. Configurar emisor, destinatarios, plantillas y servicio antes de activar el envío autorizado.

### Alegra

Preservar identificadores externos y conciliar el historial desde el primer registro disponible. Migrar para consulta sin alterar inventario inicial, turnos nuevos ni puntos. No escribir en Alegra por inferencia a partir de la autorización para extraer datos.

## Archivos y datos

- Maestro: `../datos/catalogo-e-inventario/Maestro_inventario_Nativos_2026.xlsx`.
- Formulaciones: `../datos/recetas-y-costos/Formulaciones 2026.docx`.
- Referencia de catálogo e inventario: `../datos/alegra/Snapshot_Alegra_2026-09-03.xlsx`. El historial completo de ventas requiere una extracción aparte.
- El índice local de fuentes, entregables y archivo está en `../README.md`.
- Inventario inicial: GO-02 quedó completada para el piloto con una prueba representativa de un producto y un insumo, aprobada por el dueño el 18-09-2026. La carga restante es progresiva y no bloquea la operación; usar solo cantidades y costos revisados, sin inventar valores.

Conservar los archivos fuente. No modificar originales, inventar datos faltantes ni incluir credenciales en código, Markdown, ejemplos o logs.

## Validación y entrega

En Windows, usar Node `>=24.15.0 <25`. Desde este repositorio, `npm.cmd run start:local` sirve Administración y `/caja` en `127.0.0.1:4310`. `npm.cmd run check` ejecuta auditoría de estados, tipos, unitarias, integración PostgreSQL y compilación. `npm.cmd run test:e2e` prueba los recorridos en Edge con datos sintéticos. Ejecutar las suites de navegador en secuencia si comparten el puerto 4320. Ver [README](./README.md).

Antes de cambiar un flujo con estados, consultar [el mapa](docs/state-machines.md) y su [inventario para agentes](docs/state-machines.json). El mapa incluye disparadores, guardas, persistencia y pruebas; no reemplaza las validaciones del dominio. Actualizar la familia afectada junto al cambio y ejecutar `npm run audit:states` (incluido en `check`). Las máquinas de UI no sustituyen el commit durable, los identificadores idempotentes ni el acuse central.

Aplicar los casos de aceptación de la sección 16 del plan. Priorizar pruebas de recetas y sustituciones, descuentos/propina/puntos, división de cuenta, reinicios offline, idempotencia, permisos, exportación completa, notificaciones y restauración.

En cambios visuales, comprobar escritorio y móvil, temas claro/oscuro, teclado y formularios. Verificar interacciones y revisar capturas cuando corresponda. Mantener claramente separados los resultados de simulación y las funciones verificadas en producción.

Al entregar, indicar qué cambió, qué se verificó y cualquier limitación real. No afirmar que hubo cobros, descargas, envíos, migraciones o conexiones reales si solo se representaron en la maqueta.

## Pendientes y límites de alcance

Consultar la sección 17 del plan. No inventar tasas, impresoras, conversiones, credenciales, destinatarios de WhatsApp o contratación. DEC-009 y GO-03 fueron descartadas por el dueño el 18-09-2026: la definición o emisión fiscal externa no es una condición para operar esta versión. Los demás pendientes no impiden el trabajo independiente expresamente autorizado.

No añadir por iniciativa propia producción por lotes, vencimientos, créditos, cuentas por pagar, contabilidad completa, tienda online, integración bancaria o recepción automática de domicilios.

No asumir que este archivo en minúsculas será descubierto automáticamente por todas las herramientas: cuando se delegue o se continúe en otro entorno, indicar expresamente que se deben leer `agents.md` y `software-nativos.md`.

## Aclaración de entorno y catálogo

Impuestos es opcional: permitir guardar y vender con el campo vacío, mostrando «Sin impuesto asignado» en el catálogo, sin calcular impuesto ni inventar tasas. Conservar vacío distinto de tasa 0% o exención fiscal; los cambios no recalculan ventas anteriores. Se descarta el bloqueo propuesto por falta de impuesto. Milán usa T80A y Centro NP / New Print T82E, ambas USB de 80 mm, cada una compartida entre comprobantes y comandas. Validar controladores, impresión y cajones con hardware real. Solo hay un computador por local: no presentar copias en su mismo disco como protección ante pérdida total, ni respaldos centrales como cobertura de ventas sin sincronizar. El volumen real aún se desconoce; distinguir mediciones de cargas sintéticas.

## Dirección web vigente — 15-09-2026

La instrucción del usuario sustituye la arquitectura de escritorio. Aplicar specs/012-unified-web y DEC-021 por encima de planes/contratos históricos de 0–5. Mantener siete días offline, pedidos y turnos al cerrar/reabrir navegador. Un mismo origen, navegación y sesión para Administración/Caja. IndexedDB no es un respaldo; no borrar datos del sitio, reemplazar perfiles ni reiniciar instalaciones para resolver fallos. La sincronización se reanuda con el sitio abierto; no prometer ejecución con todas las pestañas cerradas. Impresión/cajón se ensayan desde navegador antes del lanzamiento.
