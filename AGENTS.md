<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Commit y pull request al cerrar un bloque de trabajo

Este flujo se aplica en macOS y Windows. Al cerrar un bloque con cambios, revisa el diff, ejecuta las comprobaciones pertinentes y crea un commit descriptivo que incluya únicamente los cambios del bloque.

La sesión principal sube únicamente la rama de trabajo a GitHub y abre un pull request (PR) en borrador o actualiza el PR abierto de esa misma rama. Comprueba que el último commit del PR coincide con el SHA que se pretendía publicar y comunica el SHA y el enlace del PR. Abre el PR solo si hay cambios del encargo respecto de la rama base.

Si la rama contiene cambios ajenos, el push se rechaza o el PR anterior de esa rama ya se fusionó, conserva todo el trabajo y resuelve el alcance de la rama y del PR antes de publicar. Nunca fuerces el push. Fusionar o desplegar requiere autorización expresa.

Los agentes delegados entregan su commit local a la sesión principal, que integra los subbloques del mismo encargo y centraliza su publicación en un único PR.
