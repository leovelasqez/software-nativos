# Plan técnico de 022

## Diseño

- PostgreSQL acota ventas y devoluciones por el intervalo inclusivo de Bogotá antes de traer sus documentos. Los índices cubren sucursal y hora de venta, hora de devolución y devolución por venta. Los importes, filtros de negocio y proyección de recibos se mantienen en el código compartido por consulta y exportación. Para vendedores, traer historial adicional solo de ventas con devoluciones que entran al informe.
- La sincronización v2–v4 usa la clave primaria de catálogo para resolver la versión del pedido, sus líneas y el vendedor cuando se necesitan. Para un comprobante anterior a v2, la conversión usa las versiones de sus líneas. La validación y la transacción existentes siguen siendo las que determinan el acuse.
- Administración difiere las pantallas secundarias con importaciones dinámicas. El service worker precarga los recursos versionados de inicio de Administración y Caja. El primer registro del worker se activa por el ciclo normal del navegador. La solicitud de activación inmediata se reserva para actualizaciones de un worker activo.

## Compatibilidad y verificación

La migración es aditiva y construye índices sobre datos existentes. Las respuestas API y el esquema de datos en IndexedDB conservan sus formatos. La comparación usa la mediana de repeticiones en el mismo equipo y datos sintéticos, preparación previa y los mismos flujos antes y después. Registrar por separado el tamaño inicial del build, la consulta de un día y el tiempo central de sincronización.

## Resultados

Medición local con Node 24.15 y PostgreSQL 18.4. Cada lapso es la mediana de siete ejecuciones después de dos de calentamiento. Se usó la misma base sintética antes y después de la migración.

| Flujo medido | Datos y alcance | Antes | Después |
| --- | --- | ---: | ---: |
| Consulta HTTP de ventas para un día en Centro | 30.020 ventas y 30.020 devoluciones, 20 de cada una en el día. Petición autenticada inyectada en Fastify. | 5.990,11 ms | 14,54 ms |
| Guardar un pedido en la sincronización central | 2.501 versiones de catálogo de la misma caja. Las 2.500 versiones ajenas al pedido contienen 32 kB de relleno sintético por documento. El pedido tiene una línea. Incluye la transacción PostgreSQL del manejador. | 214,05 ms | 8,26 ms |
| JavaScript inicial de Administración | Suma de módulos referenciados por el HTML generado, sin comprimir. | 412.946 bytes | 265.084 bytes |
| JavaScript inicial de Administración, gzip | Los mismos módulos, comprimidos por archivo. | 122.327 bytes | 83.689 bytes |

La consulta sintética tardó 412 veces menos y el procesamiento central del pedido, 26 veces menos. El JavaScript inicial sin comprimir se redujo 36 %. Las mediciones de servidor excluyen latencia externa. Los datos de prueba representan un historial amplio y los resultados corresponden a esos flujos y volúmenes.

`npm.cmd run check` completó la auditoría, 85 pruebas unitarias, 95 de integración y el build. AC-022-01 verifica los extremos del día de Bogotá, el efecto de una devolución previa y el Excel completo. AC-022-02 verifica el cobro con versiones distintas y la devolución de una venta v1.

En Edge, los recorridos de Agentes y WhatsApp pasaron en la primera ejecución. El primer recorrido de Caja encontró un fallo al arrancar Edge sin red después de instalar una actualización, y el de máquinas de estados encontró el nombre vacío durante el alta inicial. La repetición de ambos después del ajuste de registro pasó. Caja abrió sin conexión, conservó la venta pendiente y recuperó un canje con acuse perdido. La prueba aislada también reabrió Caja sin red con una actualización en espera. La verificación y las mediciones son locales.
