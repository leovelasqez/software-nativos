# Nativos — Un solo sitio para Administración y Caja

Nativos reúne Administración y Caja en un sitio web para Centro y Milán. Caja conserva pedidos, turnos y cobros al reabrir el navegador y admite nuevos cobros hasta siete días después de la última validación online. Ver [especificación del sitio web](specs/012-unified-web/spec.md).

## Estado al 28-11-2026

- La versión `39fefd8`, del 23 de noviembre, está en `main` de GitHub y se publicó en Railway, primero en staging y luego en producción. El 28 de noviembre ambos entornos respondieron HTTP 200 y sus 13 recursos públicos coincidieron con el artefacto publicado. [Producción](https://nativos-web-production.up.railway.app) · [Staging](https://nativos-web-staging.up.railway.app).
- El corte del 15 de octubre se completó después de que el dueño confirmara las dos cajas detenidas y sincronizadas. La base activa conservó configuración, clientes, puntos y existencias, y se retiró su historial operativo anterior. Se preservó la base original y se ensayó la restauración del respaldo lógico en una base aislada. Ver [registro de estado y evidencia del corte](agents.md#estado-al-28-11-2026).
- Queda pendiente ensayar la restauración PITR y acordar sus parámetros operativos, probar impresoras térmicas y cajones de ambos locales y registrar el cierre formal de las condiciones de puesta en marcha. La migración histórica de Alegra y el envío real de WhatsApp siguen diferidos. Ver [validaciones operativas](docs/operations/real-sales-readiness.md) y [protocolo de hardware](docs/operations/hardware-acceptance.md).

## Abrir el sitio local

Desde esta carpeta, en Windows con Node `>=24.15.0 <25`, ejecuta:

```powershell
npm.cmd ci
npm.cmd run start:local
```

Abre [Nativos](http://127.0.0.1:4310/) y entra con tu usuario. **Caja y ventas** abre [Caja](http://127.0.0.1:4310/caja) en el mismo sitio y usa la sesión existente. El lanzador compila e inicia un servidor web local y PostgreSQL para desarrollo; ya no inicia Electron ni el servicio separado del puerto 4311. Estos procesos son el entorno de desarrollo, no una aplicación que deba instalarse en cada equipo cliente del sitio alojado.

No hay contraseña predeterminada. Si no existe configuración, el primer dueño elige sus credenciales. La base de desarrollo, usuarios y operaciones existentes se conservan en `.local/development`, fuera de Git. No borrar esa carpeta para corregir problemas.

### Configurar una instalación alojada nueva

Fuera de desarrollo HTTP en loopback, el registro del primer dueño requiere `NATIVOS_SETUP_TOKEN`. Configura una clave aleatoria de al menos 32 bytes codificada en base64url (43–128 caracteres) y entrégala por un canal privado al dueño, que la usa en **Clave de instalación**. Puedes retirar la variable después de configurar el usuario. Mantén la clave fuera del código, ejemplos, documentos y logs.

## Caja en el navegador

Entra con tu usuario y contraseña. El primer acceso requiere internet y Caja prepara automáticamente la instalación para la sucursal autorizada. Las pestañas del mismo perfil comparten instalación y datos, con un bloqueo de escritura para evitar cobros simultáneos de la misma revisión.

Al entrar, Caja abre la última sucursal autorizada que usó esa cuenta en el navegador o su primera caja autorizada si aún falta la preferencia. Cambiar de sucursal dentro de la sesión requiere sincronizar primero y conserva el turno al volver. Sin internet puedes recuperar una caja ya validada para esa cuenta en ese perfil. En modo privado, sincroniza antes de cerrar porque el navegador descarta su almacenamiento al finalizar la sesión.

Si hay un turno abierto en otro navegador, el responsable puede elegir **Continuar este turno** desde **Turno**, con conexión y después de resolver los pendientes del equipo receptor. Se conservan el responsable, la base y los movimientos sincronizados. Cada navegador mantiene su propia cola. Sincroniza los equipos que usaron el turno antes de cerrarlo. Ver [acceso y continuidad de turnos](specs/018-caja-access/spec.md).

Caja guarda pedidos, turno, ventas, pagos, consumo, comprobantes, devoluciones y pendientes en IndexedDB. Una venta solo se muestra confirmada después del commit local. Los canjes necesitan confirmación central. El catálogo descargado conserva versiones y excluye costos incluso si antes entró un dueño.

Sin internet se puede vender, guardar pedidos, cancelar, emitir comandas internas, registrar propina, devolver con permiso y cerrar turno. Crear productos/clientes/recetas, administrar compras/configuración y canjear puntos requiere conexión. A los siete días se bloquean nuevos cobros/aperturas; consulta, pedidos y cierre siguen disponibles. Los puntos de compras offline quedan pendientes.

El sitio precarga su interfaz para reabrirla offline. La sincronización se reanuda al abrir Caja con conexión. Conserva el perfil y el origen hasta que el servidor acuse todos los pendientes. Las operaciones guardadas únicamente en el navegador pueden perderse si falla el disco. Si un corte deja vacío el cursor central, el servidor puede continuar desde el último acuse archivado verificado. Las discontinuidades sin verificar quedan pendientes de conciliación. Ver [contrato de sincronización](specs/007-offline-sync/contracts/sync-v1.md).

### Cobrar pedidos y emitir recibos

Al tocar un producto sin opciones se agrega una unidad. Los preparados con opciones abren su editor. Para retirar productos enviados a preparación, indica las unidades ya preparadas para registrar el desperdicio. Con un vendedor identificado puedes cobrar el pedido completo en efectivo exacto por el importe mostrado, incluido el domicilio del pedido. Para cambiar el pago, agregar propina, usar puntos o dividir la cuenta, abre la revisión del cobro.

Cada cobro genera un comprobante. El recibo y su copia impresa muestran descuentos positivos y el detalle del impuesto cuando el producto tiene uno asignado. El identificador técnico queda fuera del recibo. Ver [cobro y comprobantes](specs/016-caja-ui/spec.md) y [verificación en navegador](docs/evidence/caja-ui.md).

## Conservar la caja anterior

Los archivos `.local/pos/pos.sqlite` y `.local/pos/vault.dpapi` se mantienen. Si existe una caja anterior, un dueño que abre Caja desde un navegador sin vincular verá **Trasladar caja anterior**. El servicio antiguo debe estar detenido. El traslado conserva la instalación, secuencia, pedidos, turnos, comprobantes, devoluciones, pendientes e intención de canje; fija un solo destino y bloquea nuevas escrituras del motor anterior. No borra la fuente. Si la operación se interrumpe, reintentar desde el mismo perfil.

El adaptador `src/pos/` y los archivos `desktop/` son históricos para compatibilidad y pruebas. No continuar el desarrollo del producto en Electron. No copiar bases entre cajas ni forzar otra vinculación para resolver un conflicto. El puente de archivos solo se habilita en desarrollo; no existe como acceso a archivos del servidor alojado.

## Vendedores y comisiones — ampliación del 14-10-2026

El dueño registra a las personas en **Vendedores** y asigna sus sucursales. El vendedor se registra por cobro y la cuenta y el responsable del turno se conservan. Caja recuerda el último vendedor por cuenta y sucursal y muestra su nombre junto a la confirmación. Para confirmar cobros debe haber al menos un vendedor registrado y sincronizado en la caja.

En esa misma pantalla, **Comisiones por producto** permite configurar un importe COP por unidad. Vacío es pendiente; cero indica explícitamente que el producto no genera comisión. Un descuento del 10% reduce también 10% la comisión; las devoluciones revierten la parte correspondiente. Propinas y domicilios no generan comisión. Cada propina corresponde al vendedor original, menos lo efectivamente devuelto. El canje de puntos es un medio de pago y no cambia el descuento usado para la comisión.

Después de cambiar vendedores o comisiones, sincronizar Caja para descargar la configuración. Los valores se conservan en cada cobro; cambiar una regla no recalcula ventas anteriores, incluidas las que se cobraron con comisión pendiente. Las ventas históricas sin vendedor siguen identificadas como **Sin vendedor registrado**.

**Informes → Ventas por vendedor** muestra productos y propinas netos, comisión conocida y líneas pendientes por período/sucursal. **Informes → Ventas** ofrece el mismo filtro con detalle de cada comprobante. Ambos permiten exportar todos los resultados a Excel. Los informes centrales incluyen lo sincronizado; Caja conserva sus cobros offline hasta reconectar.

## Funciones disponibles

- Usuarios, sucursales, bodegas, permisos y auditoría.
- Productos terminados y preparados, precios e impuestos opcionales, recetas y opciones versionadas. En **Recetas** puedes buscar preparados por nombre, referencia o presentación.
- Existencias, mínimos, reversiones, compras, traslados, conteos y consumo interno. Los costos de recetas y márgenes son exclusivos del dueño. El encargado puede consultar los importes de compras de su local.
- Pedidos de mostrador, mesa o domicilio manual; clientes, notas, descuentos, comandas y desperdicio al cancelar preparados.
- División por productos, medios combinados, cambio solo en efectivo, propina/domicilio separados y devoluciones autorizadas.
- Fidelización con inscripción, puntos, canje, comprobantes, devoluciones, saldos negativos y reglas y ajustes auditados del dueño.
- Informes con exportación a Excel de todos los resultados filtrados. [Conexión MCP de consulta](docs/operations/agent-connections.md) por sucursales autorizadas y [reportes de WhatsApp en vista previa](docs/operations/whatsapp.md).

Las pruebas descritas abajo usan datos sintéticos en bases aisladas.

## Verificar cambios

```powershell
npm.cmd run check
npm.cmd run test:e2e
```

Check valida TypeScript, reglas de dominio, PostgreSQL real y regresiones de adaptadores históricos; compila el sitio y los esquemas precompilados. E2E usa Edge e IndexedDB reales, misma dirección para Administración/Caja, cierre/reapertura del navegador offline, pestañas concurrentes, canje con respuesta perdida y accesibilidad. No ejecutar dos suites E2E a la vez: comparten el puerto sintético 4320. Las pruebas anteriores de SQLite/Electron no acreditan por sí solas el nuevo adaptador.

El [mapa de máquinas de estados](docs/state-machines.md) documenta 42 familias y sus guardas, persistencia y pruebas. `npm.cmd run audit:states` verifica su estructura y referencias; `node scripts/audit-state-machines.ts --json` entrega el inventario para agentes. `check` incluye esta auditoría. Actualizar el mapa al cambiar un flujo; las transiciones del JSON describen el código y no sustituyen las validaciones del dominio.

## Guía de trabajo

1. [Plan funcional vigente](software-nativos.md) e [instrucciones](agents.md).
2. [Proceso SDD](docs/sdd.md), [trazabilidad](specs/README.md) y [decisiones](docs/decisions.md).
3. [Arquitectura web](docs/architecture.md), [contrato Caja web](contracts/browser-pos-v1.md) y [plan de transición](specs/012-unified-web/plan.md).
4. [Hoja de ruta](docs/roadmap.md).

DEC-021 establece el sitio web único. Consulta las especificaciones y su evidencia para el estado de cada capacidad. Los incrementos 0–5 documentan también la implementación histórica de Electron y SQLite.

En la carpeta de trabajo local, los archivos del negocio están en `../datos/` y los resultados en `../entregables/`. El índice de navegación está en `../README.md`.
