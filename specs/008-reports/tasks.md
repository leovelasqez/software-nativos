# Tareas — Informes y exportaciones, incremento 6

Estado: completado salvo costo/margen bloqueado por DEC-005. Ver `plan.md` y `spec.md`.

| ID | Entregable concreto | Requisitos / escenarios | Depende de | Evidencia esperada | Estado |
| --- | --- | --- | --- | --- | --- |
| TASK-INC6-REP-01 | Contrato de filtros, totales y exportación | REQ-008-01/03/04; AC-008-01/03/04 | Plan | `contracts/reports-v1.*` | Diseño completado |
| TASK-INC6-REP-02 | Consultas autorizadas y antigüedad por sucursal | REQ-008-01/04; AC-008-02/03 | 01 | Dominio e integración PostgreSQL | Verificado — consultas por sucursal/período, cajero autorizado sin costos/márgenes y paginación 120/20 en `reports.test.ts` |
| TASK-INC6-REP-03 | Generador XLSX completo y descargable | REQ-008-03/04; AC-008-01/04 | 02 | Prueba 120/20 y archivo validado | Verificado — `reports.test.ts` valida XLSX 120/20 |
| TASK-INC6-REP-04 | Pantalla de informes y evidencia accesible | REQ-008-01/03/04 | 02–03 | E2E, temas, móvil, teclado | Verificado — E2E abre Informes y descarga el XLSX |
| TASK-INC6-REP-05 | Costos/margen promedio | REQ-008-02; AC-008-02/04 | DEC-005 | Decisión, pruebas y contrato ampliado | Bloqueado |

- [x] TASK-UAT-REP-01 — Corregir NAT-UAT-03 y verificar selectores completos en navegador (REQ-008-01/04; AC-008-05). Catálogo 254/120/120, filtro, Excel y sede verificados; [evidencia](../../docs/evidence/correccion-flujos-2026-09-25.md).
- [x] TASK-008-06 — Exponer nombres, presentaciones y opciones históricas para las líneas devueltas y la referencia al comprobante original. `node --test --test-concurrency=1 tests/integration/reports.test.ts` verificó consulta, totales y Excel con PostgreSQL aislado (AC-008-06).
- [x] TASK-008-07 — Mostrar las líneas de producto directamente en Ventas. Verificación en Edge con cobros y devoluciones sintéticos a 1335 y 390 px, en ambos temas, con apertura del comprobante por teclado (AC-008-06).
