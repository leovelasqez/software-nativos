# Invariantes del sistema

Revisión del 8-12-2026 sobre `main` (después de `ad3d21f`). Se buscaron las reglas que el código supone pero no declara: inventario, ventas y pagos, caja, sincronización de Caja, puntos, migraciones y permisos. Cada regla quedó en uno de tres estados:

- **Demostrada**: se sigue de una restricción de PostgreSQL o de un argumento sobre el código, y además se comprueba con propiedades sobre datos sintéticos.
- **Contraejemplo**: se encontró una secuencia que la rompe. Si era un error, se corrigió y la secuencia quedó como prueba.
- **Sin verificar**: no se pudo comprobar en este entorno.

## Cómo se comprueba

- [`src/server/invariants.ts`](../src/server/invariants.ts) reúne las reglas de datos como consultas que devuelven las filas que las violan. Un estado correcto devuelve cero filas.
- [`tests/integration/invariants.test.ts`](../tests/integration/invariants.test.ts) es un modelo de estados. Genera secuencias aleatorias de operaciones válidas e inválidas de Administración y Caja contra la API real con PostgreSQL: iniciales, reversiones, compras, traslados, conteos, consumos, turnos, movimientos de caja y correcciones, pedidos, comandas, cancelaciones, cobros divididos con puntos, devoluciones, ajustes de puntos, reenvíos idénticos y reenvíos alterados. Después de cada secuencia no puede haber violaciones ni respuestas 500. Un reenvío idéntico debe devolver el mismo acuse sin cambiar datos, y uno alterado debe recibir 409. En la revisión se ejecutaron 300 secuencias (≈4.000 operaciones) sin violaciones. CI ejecuta 20 (`NATIVOS_INVARIANT_RUNS` cambia la cantidad).
- [`tests/integration/caja-fuzz.test.ts`](../tests/integration/caja-fuzz.test.ts) es el fuzzing de la Caja completa: el motor real del navegador contra la API real. Mezcla ventas, canjes, devoluciones y cierres con cortes de internet, respuestas perdidas o lentas, dobles toques, fallos al guardar, saltos del reloj, dos navegadores y cambios desde Administración. Al volver internet la fila se vacía y Caja y servidor coinciden en ventas, efectivo, inventario, puntos y cierres. CI ejecuta 12 secuencias; la revisión semanal, miles (`NATIVOS_FUZZ_RUNS`, `NATIVOS_FUZZ_MINUTES`). `NATIVOS_PROPERTY_SCALE` multiplica los casos de las demás propiedades.
- [`tests/invariants.test.ts`](../tests/invariants.test.ts) comprueba las reglas de dominio con fast-check. En la revisión se ejecutaron 40.000 casos por propiedad.
- [`tests/integration/invariant-counterexamples.test.ts`](../tests/integration/invariant-counterexamples.test.ts) reproduce los contraejemplos corregidos.
- `node scripts/check-invariants.ts` revisa una base existente con `DATABASE_URL`, en una transacción de solo lectura.
- En producción, el servidor ejecuta la misma revisión de solo lectura al arrancar y escribe una línea `{"event":"invariants.checked",...}` en los logs. Si la revisión no puede completarse, escribe `invariants.check_failed`.

## Dos lemas que sostienen el resto

**L1. Las escrituras de negocio son seriales.** Toda ruta que escribe en tablas de negocio toma `pg_advisory_xact_lock(7301)` antes de leer: Caja (`pos-api` `tx`), catálogo e inventario (`catalog-api` `mutate`), usuarios y sucursales (`app.ts` `mutate`), clientes, puntos, vendedores, agentes, importación Excel y notificaciones administradas. El bloqueo dura hasta el final de la transacción. En READ COMMITTED cada sentencia posterior ve todo lo confirmado antes. Por eso la ejecución equivale a una secuencia de transacciones de una en una, y una comprobación previa ("ya existe un inicial vigente", "la recepción excede lo despachado") vale como invariante global. Las únicas escrituras sin ese bloqueo son sesiones, borradores de importación Excel y la entrega de notificaciones, que bloquea su fila con `FOR UPDATE`. Ninguna toca las tablas de las reglas INV-01 a INV-27.

**L2. La historia solo crece.** Movimientos, versiones de productos y recetas, ventas, devoluciones, acuses, eventos de pedido, movimientos de caja, compras, traslados, conteos, libro de puntos y auditoría tienen disparadores que rechazan `UPDATE`, `DELETE` y `TRUNCATE`. Una regla que relaciona filas ya escritas solo puede romperse al insertar. Por L1 basta con revisar cada inserción.

Con L1 y L2, cada regla se demuestra por inducción sobre la secuencia de transacciones confirmadas. Se cumple en la base vacía, y cada ruta que inserta conserva la regla (argumento en la tabla).

## Reglas de datos (catálogo SQL)

| Id | Regla | Estado | Argumento |
| --- | --- | --- | --- |
| INV-01 | Saldo derivado = suma de movimientos por bodega y artículo | Demostrada | El disparador `inventory_balance_sync` aplica cada `INSERT` en la misma transacción. La migración 028 inicializó con la suma. `UPDATE`/`DELETE` no ocurren (L2). El respaldo excluye la tabla y la restauración la reconstruye al insertar movimientos. |
| INV-02 | Una reversión anula un inicial: mismo artículo y bodega, cantidad opuesta | Demostrada | Única ruta (`/reversals`) inserta `-old.quantity` con `old.item_id`. `reverses_id UNIQUE` impide revertir dos veces. |
| INV-03 | Como máximo un inicial vigente por bodega y artículo | Demostrada | `/initial` e importación de agentes comprueban bajo L1; la importación también dentro del lote. |
| INV-04 | El consumo de cada venta está en el inventario, en su bodega | Demostrada | Venta y movimientos se insertan en la misma transacción desde `sale.consumption` (v1 y v2). |
| INV-05 | Cada devolución reingresa solo lo recuperable que registra | Demostrada | `refund()` arma `consumption` solo con líneas recuperables de productos terminados, y la sincronización inserta exactamente esas filas. |
| INV-06 | Lo devuelto por línea ≤ lo vendido | Demostrada | `refund()` exige `prior + q ≤ qty`. `prior` se lee bajo L1. |
| INV-07 | Σ devoluciones ≤ total de la venta | Demostrada | Por línea, el importe acumulado telescopa a `roundPeso(paidAmount·n/qty)`, que en `n = qty` es `paidAmount`. Propina y envío están acotados por `tipPaid` y `shippingPaid`, y `Σ paidAmount + tipPaid + shippingPaid = total` (INV-08). |
| INV-08 | Venta: total en pesos enteros, medios aplicados = total, reparto = total, efectivo neto = recibido − cambio | Demostrada | `allocate` reparte `total/1 COP` por restos mayores y conserva la suma. `paymentTotals` aplica `due − digital` al efectivo y exige `digital ≤ due ≤ cash + digital`. |
| INV-09 | Devolución: medios = total y efectivo = −efectivo devuelto | Demostrada | `paymentTotals` con cambio obligatorio cero. |
| INV-10 | Turno cerrado: esperado = base + ventas + devoluciones + movimientos + correcciones de medio de pago, en efectivo; diferencia = contado − esperado | Demostrada | El cierre calcula ambos en una sentencia. Después del cierre nada se inserta en el turno, porque cobro, devolución, movimiento y corrección exigen `closed_at IS NULL` bajo L1. El comprobante de Caja muestra el mismo neto en efectivo (INV-D2..D7). |
| INV-11 | Movimientos de caja con signo correcto; corrección única del mismo turno, medio e importe | Demostrada | Validación en `/pos/sync` bajo L1, más el índice único `pos_cash_movement_single_correction`. |
| INV-12 | Cursor de cada navegador = último acuse; secuencias contiguas y encadenadas | Demostrada | Una operación se acepta solo si `sequence = last + 1` y `previous = last_operation_id` (o continúa un cursor archivado). El acuse y el cursor se escriben en la misma transacción. |
| INV-13 | Toda venta, devolución y evento de pedido tiene acuse | Demostrada | Se insertan en la misma transacción que su `pos_receipts`. |
| INV-14 | Saldo de puntos = suma del libro | Demostrada | Solo `loyaltyEntry` cambia `balance` y escribe el libro en la misma transacción. La inscripción parte de 0. |
| INV-15 | Traslado: despacho completo y único, recepción posterior y ≤ despachado; movimientos en la bodega correcta | Demostrada | Índice único de despacho y comprobaciones de `/dispatch` y `/receive` bajo L1. |
| INV-16 | Conteo: diferencia = contado − esperado, un ajuste con su signo | Demostrada | El esperado es el saldo leído bajo L1. Las diferencias cero no generan movimiento. |
| INV-17 | Compras y consumos internos mueven sus líneas; compra de catálogo pagada = suma de líneas | Demostrada | Inserción conjunta de cabecera, líneas y movimientos (`kind='purchase'`). `createCatalogPurchase` exige igualdad exacta. La anulación se verifica aparte en INV-24. |
| INV-18 | Versión vigente y receta activa existen; la receta activa está publicada | Demostrada | Se actualizan junto con la versión que insertan. Las versiones son inmutables. |
| INV-19 | Queda al menos un dueño activo con administración | Demostrada | Comprobación al final de `PATCH /api/users` bajo L1. Alta y setup no la reducen. |
| INV-20 | Cada sucursal tiene un dueño activo con administración que la incluye | **Contraejemplo, corregido** | Antes, un dueño podía quitarse una sucursal que solo él tenía, o desactivarse, mientras otro dueño mantenía INV-19. Los demás dueños no ven esa sucursal y `validateUser` les impide asignarla, así que quedaba sin administración para siempre. Ahora `PATCH /api/users` rechaza (`branch_without_admin`) cualquier cambio que deje sin dueño una sucursal que lo tenía. |
| INV-21 | Un pedido v2 solo se cobra mediante sus líneas | **Contraejemplo, corregido** | El cobro v1 (`sale.charge`) solo buscaba cobros previos con el mismo `orderId`. Con el identificador de un pedido v2 abierto se cobraba y el pedido seguía cobrable, con dos cobros y doble consumo. Lo mismo ocurría al guardar un pedido v2 nuevo con el identificador de un cobro v1. Ambos casos ahora reciben `order_already_charged`. La Caja web actual no envía `sale.charge`, que solo llegaría desde colas antiguas o un cliente alterado. |
| INV-22 | Ningún saldo de puntos es negativo | **Contraejemplo, corregido** (antes X1; decisión de Leo, 8-12) | Antes, un ajuste negativo o la devolución de una venta cuyos puntos ya se canjearon dejaba el saldo bajo cero. Ahora un ajuste que lo dejaría negativo recibe 409 (`insufficient_points`). Una devolución sigue aceptándose, pero revierte solo los puntos disponibles y registra en el libro el resto como `uncollected`. El canje ya exigía saldo suficiente y una venta solo resta lo canjeado. Por L1, el saldo no baja de 0. Los saldos negativos anteriores se mantienen: un ajuste positivo se admite, uno negativo no. |
| INV-23 | Un turno no cierra antes de sus ventas, devoluciones y movimientos | **Contraejemplo, corregido** (antes X2; decisión de Leo, 8-12) | Antes, el servidor guardaba la hora de cierre enviada por el navegador aunque fuera anterior a operaciones ya aceptadas. Ahora guarda el máximo entre esa hora y la última operación del turno, en la misma sentencia, bajo L1. La Caja también cierra con el máximo entre su reloj y la última hora que observó. No se rechaza el cierre, para no bloquear colas sin conexión. Los importes no cambian. |
| INV-24 | Una compra anulada tiene cada entrada contrarrestada una sola vez; una vigente, ninguna | Demostrada (13-12) | `voidPurchase` bajo L1 inserta, en la misma transacción, el registro único de `purchase_voids` y un movimiento `purchase_void` por cada entrada `purchase`, con la cantidad opuesta, la misma bodega y `reverses_id` a la entrada. El índice único `purchase_void_single_movement` impide una segunda contrapartida. Compras, anulaciones y movimientos siguen siendo de solo inserción. |
| INV-25 | Compra pagada con efectivo de la caja: una salida en su turno por lo pagado; solo una anulación la devuelve | Demostrada (13-12) | `createCatalogPurchase` bajo L1 valida el turno abierto e inserta compra y salida (`class='expense'`, `data.purchaseId`) en la misma transacción. `voidPurchase` agrega la corrección solo si el turno sigue abierto. La Caja no puede corregir esas salidas (`purchase_cash_movement`). |
| INV-26 | Corrección de medio de pago: venta del mismo turno, mismo total; mueve el efectivo esperado solo por la diferencia de efectivo | Demostrada (13-12) | `sale.payment_correction` bajo L1 exige que la venta sea del turno abierto y recalcula los medios con `correctPayments`, que conserva el total. La venta no cambia: la corrección es una fila de solo inserción en `pos_payment_corrections`. |
| INV-27 | Compra pagada con efectivo que ya salió de la caja: ligada a una sola salida de gasto de su sucursal, por lo pagado; cada salida en a lo sumo una compra vigente y nunca corregida en Caja | Demostrada (19-12) | `createCatalogPurchase` bajo L1 elige la salida con `reusableCashOutflowSql` (gasto, sin corrección, sin otra compra vigente; si viene de compra, esa compra está anulada) y exige importe igual. Inserta compra y vínculo en la misma transacción. La Caja rechaza corregir una salida ya pasada a compra (`purchase_cash_movement`). Anular la compra libera la salida. |

## Reglas garantizadas por el esquema

| Regla | Estado | Mecanismo |
| --- | --- | --- |
| Forma y signo de cada tipo de movimiento (venta ≤ 0, compra ≥ 0, referencia exclusiva) | Demostrada | `CHECK movement_shape_v11` |
| Historias inmutables y auditoría solo de inserción | Demostrada | Disparadores `protect_catalog_history` e `immutable_audit` (L2) |
| Un turno abierto por caja; una bodega por defecto y una caja activa por sucursal | Demostrada | Índices únicos parciales |
| Idempotencia de Caja: un `operation_id`, una secuencia por navegador | Demostrada | `pos_receipts` PK y `UNIQUE(device_id, installation_id, sequence)`; el reenvío con otro contenido recibe 409 (probado en el modelo) |
| Costos y ajuste de puntos solo para el dueño | Demostrada | `CHECK` de `app_users`, `validateUser` y `authorize`; propiedad INV-D8 |
| Factura única por proveedor; origen ≠ destino en traslados | Demostrada | Índice único y `CHECK` |
| Migraciones: se aplican una vez, en orden, sin cambiar las aplicadas | Demostrada | `migrate` bajo `pg_advisory_xact_lock(7300)` con checksum SHA-256 (pruebas de fundamentos) |

## Reglas de dominio (propiedades)

| Id | Regla | Estado |
| --- | --- | --- |
| INV-D1 | Dividir una línea conserva cantidad, descuento y neto, y ambas partes siguen siendo valorables con IVA entre 0 y el neto | Demostrada para precios en pesos enteros y cantidades en milésimas (ver X5) |
| INV-D2 | Reparto exacto del cobro: Σ por línea + propina + envío = total, sin partes negativas | Demostrada |
| INV-D3 | Medios aplicados = total; cambio solo desde efectivo; efectivo neto = recibido − cambio | Demostrada |
| INV-D4 | Cobrar en partes conserva cantidades, descuentos, neto y envío del pedido | Demostrada |
| INV-D5 | Devoluciones acumuladas ≤ total; devolver todo reintegra exactamente el total | Demostrada (suma telescópica) |
| INV-D6 | Puntos: reversión y restitución acumuladas no superan lo ganado y canjeado; con devolución completa son iguales | Demostrada |
| INV-D7 | El neto en efectivo del comprobante de turno coincide con la fórmula del cierre central | Demostrada |
| INV-D8 | Solo un dueño ejerce costos y ajustes de puntos, cualquiera sea su lista de permisos | Demostrada |
| — | Comisiones de vendedor: la devolución completa revierte exactamente la comisión | Demostrada por el mismo argumento telescópico de `attributeRefund` (pruebas de vendedores existentes) |

## Contraejemplos que no se corrigieron

Estas reglas parecen implícitas, pero no se cumplen por diseño. X1 y X2 pasaron a INV-22 e INV-23 por decisión de Leo.

| Id | Regla supuesta | Contraejemplo | Situación |
| --- | --- | --- | --- |
| X3 | Las existencias nunca son negativas | Vender sin inventario registrado. | Permitido a propósito (REQ-003-03). |
| X4 | Una devolución usa los medios de la venta | Se puede devolver en efectivo una venta pagada con tarjeta. | Permitido por decisión de Leo (8-12). |
| X5 | Toda línea valorable sigue siéndolo al dividirla | Con precio 0,5 COP y cantidad 1, cobrar 0,000001 exige más de seis decimales y se rechaza con un mensaje claro. | Solo ocurre con precios con decimales y cantidades fraccionarias. Con precios en pesos enteros, INV-D1 lo demuestra. |
| X6 | Solo usuarios vigentes registran operaciones | Una operación sin conexión de un usuario desactivado después de autorizarse se acepta con `reviewRequired`. | Diseño de recuperación sin conexión (REQ-007-03). |

## Sin verificar

- Contra la base de producción, el resultado queda en los logs del arranque (`invariants.checked`). Esa base solo es accesible por la red privada de Railway.
- Las transiciones de notificaciones de WhatsApp siguen cubiertas por `npm run audit:states` y sus pruebas, sin una revisión nueva.
- La auditoría local del 30-11 (`entregables/software/auditoria-invariantes-2026-11-30.md`) no está en el repositorio y no se pudo cotejar.
