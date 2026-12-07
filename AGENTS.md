<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Cierre de un bloque de implementación

Este flujo se aplica en macOS y Windows. Para los encargos de implementación de OpenRep, Dani autoriza a la sesión principal a completar el flujo ordinario de publicación, fusión y despliegue dentro del alcance del encargo, sin pedir otra confirmación. Respeta las restricciones expresas y pide autorización antes de avanzar si surge un cambio de alcance en producción, datos o credenciales, o una operación de riesgo que exceda lo autorizado.

1. Al cerrar un bloque con cambios, revisa el diff, ejecuta las comprobaciones pertinentes y crea un commit descriptivo que incluya únicamente los cambios del bloque. Sube solo la rama de trabajo a GitHub y abre un pull request (PR) en borrador si hay cambios del encargo respecto de `main`. Reutiliza el PR abierto de esa rama y mantenlo en borrador mientras trabajas. Si hay cambios ajenos, el push se rechaza o el PR anterior ya se fusionó, conserva todo el trabajo y resuelve el alcance de la rama y del PR antes de publicar. Nunca fuerces un push.
2. Verifica que el PR apunta a `main`, que el SHA de su rama coincide con el que validaste y que se cumplen los checks, revisiones y protecciones aplicables. Cuando estén conformes, marca el PR como listo y fusiona ese SHA. Si algo falla o cambia el SHA, resuélvelo dentro del encargo y repite las comprobaciones antes de fusionar. Respeta las protecciones de GitHub durante todo el flujo.
3. Identifica el SHA integrado en `main` y comprueba el pipeline habitual de OpenRep para ese commit. Si se dispara un despliegue automático, sigue esa ejecución hasta su resultado. Si el flujo habitual requiere iniciarlo, ejecútalo para el SHA integrado. Tras el despliegue, comprueba el servicio con una verificación focal. Si el proyecto carece de destino de despliegue configurado, verifica `main` e indica que el despliegue no aplica.
4. Registra el enlace del PR, el SHA en `main`, el resultado del despliegue y de la verificación del servicio. Si algún paso queda bloqueado, registra el bloqueo concreto.

Los agentes delegados entregan su commit local a la sesión principal. Esta integra los subbloques del mismo encargo en un único PR y se encarga de todas las operaciones externas.
