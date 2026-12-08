# Nativos

Administración y Caja para Centro y Milán. El sitio local abre Administración en `/` y Caja en `/caja`.

## Desarrollo local

En Windows, con la versión de Node indicada en [package.json](package.json), ejecuta estos comandos desde el repositorio.

```powershell
npm.cmd ci
npm.cmd run start:local
```

Abre [Nativos](http://127.0.0.1:4310/) y entra con tu usuario. El primer dueño elige sus credenciales al configurar una base nueva. Conserva `.local/development` para mantener los usuarios y los datos locales.

Una instalación alojada nueva requiere `NATIVOS_SETUP_TOKEN` para registrar al primer dueño. Usa una clave aleatoria de al menos 32 bytes en base64url y compártela con el dueño por un canal privado. Puedes retirar la variable después del registro.

## Verificación local

```powershell
npm.cmd run check
npm.cmd run test:e2e
```

La [trazabilidad de pruebas de propiedades](docs/property-regressions.md) vincula las correcciones históricas con sus pruebas de dominio, API e interfaz y explica cómo repetir un contraejemplo.

El [registro de casos de aceptación](contracts/acceptance-cases.json) y el [inventario de estados](docs/state-machines.json) forman parte de `check`.

## Operación y evidencia

- [Preparar un piloto local](docs/operations/pilot-local.md).
- [Validar ventas reales y recuperación](docs/operations/real-sales-readiness.md).
- [Verificar impresoras y cajones](docs/operations/hardware-acceptance.md).
- [Conectar y administrar agentes de IA](docs/operations/agent-connections.md) y [previsualizar reportes de WhatsApp](docs/operations/whatsapp.md).
- [Consultar la evidencia histórica de verificación y publicación](https://github.com/leovelasqez/software-nativos/tree/cd495a0/docs/evidence) (retirada del repositorio el 8-12-2026; se conserva en el historial Git).

Los archivos del negocio están en `../datos/` y los resultados en `../entregables/`. [Índice de la carpeta de trabajo](../README.md).

Los contratos consumibles por clientes están en [contracts/](contracts/). El historial Git conserva el [plan funcional](https://github.com/leovelasqez/software-nativos/blob/713ce5c1d1778cc403ee44933bf5b3423d86a86c/software-nativos.md), las [especificaciones](https://github.com/leovelasqez/software-nativos/tree/713ce5c1d1778cc403ee44933bf5b3423d86a86c/specs) y las [decisiones](https://github.com/leovelasqez/software-nativos/blob/713ce5c1d1778cc403ee44933bf5b3423d86a86c/docs/decisions.md) de la versión previa a la auditoría.
