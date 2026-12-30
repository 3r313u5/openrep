# Integración de datos del método

`npm test` comprueba el dominio, el catálogo y las pruebas de Node. **`npm run test:integration`** ejecuta aparte el grupo D de P0 en Chromium. También admite uno o más identificadores exactos, por ejemplo `npm run test:integration -- RC-13 RC-18`. Para validar el conjunto hacen falta ambos comandos completos.

Usar una copia de pruebas con Node 24, las dependencias del proyecto ya disponibles, Playwright y su Chromium local. Playwright es una herramienta externa a las dependencias de OpenRep. Si Node no lo resuelve como `playwright`, indicar en `PLAYWRIGHT_MODULE` la ruta absoluta de su módulo local. Si el navegador está en otra caché, indicar `PLAYWRIGHT_BROWSERS_PATH`. Se comprobó con Node 24.22.1, Playwright 1.62.1 y Chromium 151.

Ejecutar en un proceso limpio, sin credenciales, variables de OpenRep, PostgreSQL, Redis o configuración de producción. No se cargan archivos de entorno ni se instala nada. Cada ejecución abre una PGlite nueva en memoria y un puerto efímero en 127.0.0.1. Cada caso registra una cuenta ficticia propia y usa contextos de navegador desechables. No admite una URL de servidor. Una selección desconocida, la falta de herramientas, un entorno incompatible o una aserción fallida dan código distinto de cero.

| Caso | Qué contrasta |
| --- | --- |
| RC-06 | Corrección persistida de 600 a 625 kg, cierre vacío y baja. |
| RC-13 | Pérdida de respuesta tras confirmar, consulta fallida, recarga y reintento explícito con y sin garantía. |
| RC-14 | Dos perfiles, cita reprogramada con identidad estable, conflicto recuperable y dos libres el mismo día. |
| RC-16 | Resolver dos pendientes en orden inverso con otra sesión activa, descanso y texto parcial. |
| RC-17 | Acuse real con detalle atrasado o incompleto inducido, copia protegida hasta releer la revisión vigente. |
| RC-18 | Retener el 200 mientras otra pestaña lee, suspender escritura y comprobar que el acuse no la reactiva. |
| RC-20 | Decisión parcial sobre la revisión vista, calendario aceptado y rechazo de edición concurrente. |

El navegador carga `createMethodClient` y los módulos originales de TypeScript sin empaquetar. El servidor ejecuta los manejadores HTTP y las migraciones reales. Las interrupciones y sustituciones de lectura se acotan en `data.mjs`. La visita de prueba conserva un titular fijo. El cambio de cuenta, las vistas de Next, el foco y dos conexiones independientes a PostgreSQL requieren recorridos adicionales.
