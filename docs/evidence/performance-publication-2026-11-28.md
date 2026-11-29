# Publicación de rendimiento en Railway

El 28 de noviembre de 2026 a las 21:49, hora de Bogotá, Railway confirmó el despliegue `fb003fe7-63e9-4812-bc02-b1254564ed74` en `nativos-web/production`. El commit publicado es `6711f181deffeda5036a2b1973fdfae3e34e8029`. La versión anterior era `e0699e26493af629f2e62cc3b7e57990d3698ef4`, despliegue `fed9febe-6918-4035-ac71-56975b230d72`.

El paquete se construyó sobre la versión anterior de producción y contiene los cambios de rendimiento de la spec 022. SHA-256 del archivo fuente `9ff605105976f2ba75f2f928616e7002ab96a454ec8197cbf4170c149aa875c6`. Incluye la migración aditiva `025-report-lookups.sql`. El arranque completa la migración antes de abrir el servidor y Railway confirmó el chequeo de salud.

- En el árbol de publicación pasaron la auditoría de estados, la verificación de tipos, 85 pruebas unitarias y 18 de integración sobre informes, pedidos y vendedores. Edge validó el alta inicial, la apertura de módulos de Administración y la reapertura de Caja sin red con una actualización en espera.
- En el dominio público, `/health` y `/api/status` respondieron HTTP 200. Se verificaron por SHA-256 los 30 recursos públicos del paquete, incluidas las entradas de Administración y Caja y el service worker. Cuatro rutas privadas respondieron HTTP 401 sin credenciales. La verificación se hizo con peticiones de lectura.
- El JavaScript inicial de Administración pasó de 413.899 a 264.946 bytes, una reducción de 35,99 %. Se compararon los recursos referenciados por el HTML servido antes y después de publicar. Las latencias de informes y sincronización de la spec 022 se midieron con datos sintéticos.

[Nativos](https://nativos-web-production.up.railway.app/) · [Despliegue en Railway](https://railway.com/project/946dbf3e-c084-4b5e-878b-16c58b3e13f4/service/e6efd524-2b7e-4bb2-9e20-ead77fe422d8?id=fb003fe7-63e9-4812-bc02-b1254564ed74)
