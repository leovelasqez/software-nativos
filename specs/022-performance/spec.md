# 022 — Rendimiento de Administración, Informes y sincronización

Estado publicado en Railway producción el 28-11-2026. El usuario autorizó la optimización y su publicación en producción.

## Requisitos

- REQ-022-01. Reducir la lectura y el procesamiento central de informes de ventas con fechas seleccionadas. Preservar los filtros de Bogotá, los totales, los permisos, las páginas y el Excel completo. El informe de vendedores usa las devoluciones previas para calcular el valor de los productos devueltos y conserva la comisión registrada.
- REQ-022-02. Sincronizar las operaciones de pedidos v2–v4 leyendo las versiones de catálogo requeridas por cada operación. Conservar los controles de sucursal, equipo y vigencia, las referencias históricas y el acuse atómico.
- REQ-022-03. Abrir Administración y Resumen con los módulos iniciales. Cargar las demás pantallas al abrirlas y conservar los recursos necesarios para recuperar Caja offline.

## Aceptación

- AC-022-01 → REQ-022-01. Con un historial sintético amplio, una consulta de un día reduce su latencia medida. Las devoluciones al inicio y al final del intervalo se asignan al día de Bogotá. Una devolución puede entrar al informe aunque su venta y las devoluciones previas queden fuera del intervalo. Consulta y Excel concilian.
- AC-022-02 → REQ-022-02. Un pedido con líneas de distintas versiones y un vendedor de otra versión sincroniza con los mismos precios, consumo y atribución. Con historial sintético amplio, se mide la reducción del tiempo central por operación. Se conserva la recuperación de una devolución de una venta antigua.
- AC-022-03 → REQ-022-03. El build reduce los bytes iniciales de JavaScript de Administración. En Edge los módulos administrativos cargan al navegar y Caja reabre sin conexión después de descargar la interfaz.

## Dependencias

Se mantienen los contratos de [Informes](../../contracts/reports-v1.md), [sincronización](../007-offline-sync/contracts/sync-v1.md) y [Caja web](../../contracts/browser-pos-v1.md). Aplican los escenarios existentes de las specs [007](../007-offline-sync/spec.md), [008](../008-reports/spec.md), [012](../012-unified-web/spec.md) y [020](../020-sellers/spec.md).

## Evidencia

Los datos sintéticos, tamaños, mediciones y pruebas ejecutadas están en [el plan](plan.md). Consultar el commit publicado y las verificaciones del dominio en [el registro de publicación](../../docs/evidence/performance-publication-2026-11-28.md).
