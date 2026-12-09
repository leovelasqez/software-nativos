# Historial de ventas de Alegra

Solo consulta (REQ-011-02/03, AC-011-02/03). Las facturas cargadas viven en `alegra_sales`,
`alegra_sale_lines` y `alegra_sale_payments`; no tocan inventario, turnos, caja, puntos ni comisiones.

1. Extraer (solo lectura) con la API de Alegra:
   `NODE_USE_ENV_PROXY=1 node scripts/extract-alegra-history.ts --from 2024-09-01 --to <corte> --out .local/alegra-history`
   (`NODE_USE_ENV_PROXY=1` hace que Node use el proxy que inyecta la autorización de Alegra; sin él Alegra responde 401. No hace falta si se define `ALEGRA_AUTHORIZATION`.)
   El acceso a `api.alegra.com` va por un secreto de red (`Authorization: Basic …`) o la variable
   `ALEGRA_AUTHORIZATION`. El script verifica por mes que obtuvo todas las facturas que Alegra declara
   y deja `invoices.ndjson` y `manifest.json` (conteos, totales sin anuladas, SHA-256). No versionar
   esos archivos: tienen datos de clientes.
2. Conciliar `manifest.json` contra el reporte de ventas de Alegra por mes.
3. Cargar: Administración → Historial Alegra → Cargar historial (solo el dueño), con la fecha de corte.
   Se envía en lotes de 200; repetir la carga no duplica, y una factura que cambió en Alegra se informa
   como diferencia sin sobrescribir la guardada. Las tablas son de solo inserción.
4. Corte final: volver a extraer el mismo rango hasta el último día de Alegra y cargar de nuevo; solo
   entran las facturas que faltaban.

Sede: la terminal de Alegra (MILAN/CENTRO) o, si no viene, la bodega (id 1 = Milán). Sin ninguna de
las dos, la factura queda "sin sede" y solo la ve el dueño.
