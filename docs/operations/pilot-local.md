# Piloto local aislado

Entorno local para ensayos con datos aislados. Producción está en Railway desde el 18-09-2026 y registra ventas reales desde el 9-12-2026; el piloto no la reemplaza. Decisión del usuario: conservar `.local/development` como evidencia/pruebas y usar una base separada para el piloto.

## Inicio

Desde el proyecto ejecutar `npm.cmd run start:pilot`. El sitio queda en `http://127.0.0.1:4410/` y la base aislada en `.local/pilot/`. El primer acceso solicita crear al dueño; no existe contraseña predeterminada. No copiar usuarios, turnos, ventas ni existencias desde desarrollo.

## Carga permitida

1. Crear usuarios y asignar Milán/Centro sin compartir contraseñas por chat o repositorio.
2. Cargar progresivamente catálogo, recetas, cantidades y costos revisados por Nativos. GO-02 ya fue validada con una prueba representativa; no es necesario completar todo el inventario antes de operar el piloto.
3. Los impuestos pueden permanecer vacíos; vacío no significa 0 % ni exento y no bloquea la venta.
4. Para ensayar la carga de ventas de Alegra, seguir [historial de Alegra](historial-alegra.md). Esos archivos tienen datos de clientes: no versionarlos.
5. No registrar ventas reales en el piloto. Las puertas pendientes de producción están en [habilitación de ventas reales](./real-sales-readiness.md).

## Separación y recuperación

`.local/pilot` no debe reemplazar ni borrar `.local/development`. Los respaldos locales del piloto quedan en `.local/pilot-backups`, pero no cubren pérdida total del equipo. Producción usa PostgreSQL administrado con PITR. WhatsApp real permanece diferido y no se ejecuta como parte de este piloto.
