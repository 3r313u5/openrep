# OpenRep

Seguimiento semanal de **volumen de entrenamiento** y **pilares de salud**, en una sola pantalla. Funciona sin cuenta, con los datos en tu navegador; si el despliegue tiene base de datos, también con cuenta y el historial en el servidor.

OpenRep es una demo pública de micro-producto: [← Portfolio](https://portfolio.51.170.62.89.sslip.io).

## Qué hace

- **Mapa corporal interactivo.** Dos siluetas SVG propias (frontal y trasera) con los 15 grupos musculares. Cada zona se colorea según su volumen relativo al máximo de la semana y se puede seleccionar con ratón, dedo o teclado.
- **Inspector del músculo.** Ajustes rápidos (`+0,5`, `+1`, `+2`, `+3`, `−0,5`), «Poner a 0», «Sin dato» y entrada numérica validada.
- **Registro por ejercicio.** Un catálogo de 38 ejercicios, cada uno con un grupo principal y cero o más secundarios. Las series que añadas se suman a lo anotado a mano.
- **Directo o Total contable (1 + 0,5).** El mapa puede enseñar las series directas o sumarles la mitad de las secundarias. El inspector muestra siempre el desglose: a mano, de ejercicios, secundarias y total contable.
- **Sustituciones sin red.** ¿Máquina ocupada? «Sustituir» en un ejercicio registrado propone hasta cuatro alternativas del catálogo local, marca el material que hoy no tienes y mueve las series al elegido.
- **Calculadora de intensidad.** 1RM estimado a partir de una serie (peso, repeticiones y RIR), su RPE y una tabla de cargas para otros objetivos. No guarda nada.
- **Sesión rápida.** *Empuje*, *Tirón*, *Pierna* o *Full Body*: un reparto de series editable que se suma a la semana en un clic. El reparto que estés retocando se guarda como borrador local y se recupera si recargas o se corta la cobertura.
- **Instalable en el móvil.** Con «Añadir a pantalla de inicio» se abre a pantalla completa, con su icono.
- **Salud y recuperación.** Seis pilares (Sueño, Nutrición, Hidratación, Pasos, Movilidad, Energía / Recuperación) de 0 a 10, valor actual frente a meta, con radar y barras.
- **Semanas.** Anterior / actual / siguiente y selector de fecha; cualquier día se normaliza al lunes ISO de su semana según el reloj de `Europe/Madrid`.
- **Datos demo.** «Cargar semana demo» rellena la semana con datos genéricos inventados; «Empezar en blanco» la vacía. Hay un «Deshacer» para el último cambio.
- **Cuentas (opcional).** Si el despliegue tiene base de datos, la barra superior ofrece «Iniciar sesión» y «Crear cuenta», que se abren en una ventana sobre la página; con sesión, enseña tu cuenta, «Cerrar sesión» y, para la propietaria, «Panel Dev» a un clic. Al crear la cuenta se copian las semanas de ese navegador. Sin base de datos, esos botones no aparecen y todo sigue en local.
- **Panel Dev.** Solo para la cuenta propietaria: estado del sistema, cuentas con su nivel y cuota semanal, y flags.
- **Tema oscuro (por defecto) y claro**, sin parpadeo al cargar.

## La regla del dominio: `null !== 0`

| Valor  | Significado                         | En el mapa                |
| ------ | ----------------------------------- | ------------------------- |
| `null` | Sin registrar: nadie lo ha anotado  | Trama y borde discontinuo |
| `0`    | Cero explícito: descanso anotado    | Gris sólido               |
| `> 0`  | Series efectivas (pasos de 0,5)     | Escala de cinco tramos    |

El modelo nunca convierte un valor en otro: ni al validar, ni al guardar, ni al sumar una sesión. Por eso el total de una semana vacía es «—» y no `0`, restar sobre «sin dato» no crea un cero, y un valor inválido (`7.3`, `-1`, `"abc"`) se rechaza en vez de redondearse.

## Contabilidad de series

Cada ejercicio declara **un** grupo principal y cero o más secundarios, así que cada serie física cuenta una sola vez:

| Dato | Cómo se calcula |
| ---- | --------------- |
| Directas | Anotadas a mano en el grupo + series de los ejercicios que lo tienen como principal |
| Secundarias | Series de los ejercicios que lo tienen como secundario |
| Total contable | Directas + 0,5 × secundarias |

Los totales de la semana («Series totales», máximo, media) son siempre de series directas, se mire el mapa como se mire. El total contable es una convención de recuento, no una equivalencia fisiológica; por eso nunca se enseña sin su desglose. Un grupo sin ninguna fuente sigue siendo «sin dato», y trabajar de secundario no inventa series directas.

Por ejercicio no existe el cero: se guardan enteros de 1 a 60 y, al quitar las series, el ejercicio vuelve a «sin registrar». El descanso explícito se sigue anotando en el grupo.

## Sustituciones

`substitutesFor` es una consulta ordenada sobre el catálogo, sin red y sin modelos: para la misma situación propone siempre lo mismo. Van primero los ejercicios con el mismo grupo principal y el mismo patrón de movimiento («Mismo gesto»), luego los que solo comparten grupo principal («Mismo grupo»). Dentro de cada nivel gana el que usa otro material, después el que comparte más grupos secundarios y, a igualdad, el orden del catálogo. Los que solo trabajan el grupo de apoyo se proponen únicamente si no queda ninguno de los anteriores, y avisando de que no dan series directas. Sustituir mueve todas las series o ninguna: si no caben en el destino (tope de 60), no se hace.

## Borrador local e instalación

El borrador de la sesión rápida vive en `openrep.draft.v1`, aparte de los datos de entrenamiento (`openrep.v2`): se escribe en cada retoque, se borra al registrar o descartar, y si no se puede leer se ignora sin bloquear nada. `src/app/manifest.ts` genera `/manifest.webmanifest` con los iconos de `public/icons/`. No hay service worker: instalada, la app necesita red para cargar; lo que funciona sin red una vez abierta es lo que ya vive en el navegador.

## Intensidades

`training-exercises.ts` estima el 1RM con la fórmula de Epley, sumando el RIR a las repeticiones: `1RM = peso × (1 + (reps + RIR) / 30)`, y una repetición al fallo es el propio 1RM. La carga para un objetivo es la inversa exacta y se redondea siempre **hacia abajo** al múltiplo de 2,5 kg. Un dato no válido devuelve `null`, nunca `0`. Por encima de 12 repeticiones hasta el fallo la interfaz avisa de que la estimación pierde fiabilidad.

## Puesta en marcha

Requiere Node.js 22.6 o superior (los tests usan `--experimental-strip-types`).

```bash
npm install
npm run dev      # http://localhost:3000
```

| Comando            | Qué hace                                                    |
| ------------------ | ----------------------------------------------------------- |
| `npm run dev`      | Servidor de desarrollo                                      |
| `npm test`         | Tests de dominio, ejercicios, persistencia, mapa, contraste y servidor (`node:test`) |
| `npx tsc --noEmit` | Comprobación de tipos                                       |
| `npx eslint src`   | Lint                                                        |
| `npm run build`    | Build de producción (`output: "standalone"`)                |

### Docker

```bash
docker build -t openrep .
docker run --rm -p 3000:3000 openrep
```

## Arquitectura

```
src/
├─ lib/                       Dominio y persistencia (sin React)
│  ├─ training-model.ts       Catálogos, semanas, validación, contabilidad por grupo, sesiones, demo
│  ├─ training-exercises.ts   Catálogo de ejercicios, sustituciones y motor de intensidades (e1RM, RIR, RPE)
│  ├─ draft.ts                Borrador local de la sesión rápida (clave aparte, nunca bloquea)
│  ├─ api-repository.ts       El mismo contrato TrainingRepository contra la API de la cuenta
│  ├─ quotas.ts               Roles, niveles y cuota semanal (dominio puro)
│  ├─ server/                 Capa servidor: db (pg o PGlite), redis, crypto, auth, migraciones,
│  │                          repositorios SQL, manejadores de la API y sus tests de integración
│  ├─ storage.ts              loadTraining / saveTraining y contrato TrainingRepository
│  ├─ training-store.ts       Almacén observable para useSyncExternalStore
│  ├─ training-model.test.ts  Batería principal
│  ├─ training-exercises.test.ts  Catálogo, registro por ejercicio, contabilidad, sustituciones e intensidades
│  ├─ draft.test.ts           Borrador: ida y vuelta, descarte de lo no válido, independencia de los datos
│  ├─ body-map.test.ts        Cobertura y geometría de las zonas del mapa
│  └─ contrast.test.ts        Contraste AA de la paleta en ambos temas
├─ components/                Interfaz
│  ├─ OpenRepApp.tsx          Composición y acciones (único punto que elige repositorio)
│  ├─ use-session.ts          Sesión en el cliente, llamadas a la API y aviso entre pestañas
│  ├─ AccountPanel.tsx        Ventana de entrar, crear cuenta y ficha de la cuenta
│  ├─ Modal.tsx               Ventana sobre la página (<dialog> nativo)
│  ├─ DevPanel.tsx            Panel de la cuenta propietaria
│  ├─ BodyMap.tsx             Siluetas SVG, leyenda y lista de grupos
│  ├─ body-map-paths.ts       Geometría del maniquí (solo datos)
│  ├─ MuscleInspector.tsx     Desglose del grupo, ajustes rápidos y entrada directa
│  ├─ ExercisePanel.tsx       Registro semanal por ejercicio y sustituciones
│  ├─ StrengthCalculator.tsx  Calculadora de 1RM estimado y cargas por RIR
│  ├─ QuickSession.tsx        Registrador de sesión rápida, con borrador recuperable
│  ├─ BalancePanel.tsx        Seis pilares de salud y radar
│  ├─ WeekBar.tsx             Navegación de semanas, demo / en blanco, estado de guardado
│  └─ Header.tsx, ThemeToggle.tsx, TechPanel.tsx, SummaryStats.tsx, Stepper.tsx
└─ app/                       layout.tsx, page.tsx, manifest.ts, apple-icon.png, globals.css (tokens de ambos temas)
   └─ api/                    Rutas finas: cada una delega en un manejador de src/lib/server/api.ts
```

### Persistencia: `TrainingRepository`

```ts
interface TrainingRepository {
  load(): Promise<LoadResult>;
  save(weeks: Weeks, options?: SaveOptions): Promise<SaveResult>;
}

interface SaveOptions {
  overwrite?: boolean;              // confirmación explícita para sustituir datos dañados
  dirtyWeeks?: readonly string[];   // semanas modificadas en esta sesión
}

type SaveResult =
  | { ok: true; weeks: Weeks }      // todo lo que ha quedado guardado
  | { ok: false; reason: "blocked" | "unavailable" | "backup-failed" };
```

La interfaz solo conoce este contrato. Lo implementan dos repositorios: la API de la cuenta (`api-repository.ts`) cuando hay sesión y, sin ella, `localStorage` bajo la clave `openrep.v2`:

```json
{ "version": 2, "weeks": { "2026-11-30": { "volume": { "pectoral": 12, "abs": 0, "biceps": null }, "goals": { "sueno": { "current": 6, "target": 8 } }, "exercises": { "press_banca": 4 } } } }
```

**Varias pestañas.** Un guardado normal no vuelca todo lo que hay en memoria: relee `openrep.v2`, escribe encima solo las semanas modificadas en esa pestaña (`dirtyWeeks`) y devuelve la unión, de modo que una pestaña nunca borra las semanas que otra acaba de guardar. Además, el almacén escucha el evento `storage` y se pone al día cuando otra pestaña cambia la clave. Si dos pestañas editan la misma semana, gana la última escritura de esa semana.

**Datos dañados.** Si el JSON guardado no se puede leer (incluida una clave `openrep.v2` vacía), o contiene valores, semanas o claves que el modelo no reconoce, OpenRep muestra un aviso y el repositorio **se bloquea**: no sobrescribe ni borra nada. Puedes seguir editando en memoria; solo al pulsar «Guardar y sustituir» se escribe, y antes se guarda una copia del contenido original en `openrep.v2.backup` y se comprueba que coincide. Si esa copia no se puede crear (por ejemplo, por falta de espacio), la sustitución se cancela y el original queda intacto. La protección vive en el repositorio, no en los componentes, así que ninguna pantalla puede saltársela por descuido.

**Migración desde `openrep.v1`.** La versión anterior guardaba seis objetivos de equilibrio (Descanso, Ocio, Trabajo, Ejercicio, Relaciones, Proyectos propios) bajo `openrep.v1`. Mientras no exista `openrep.v2`, OpenRep lee esa clave y trae las series tal cual, con `null` y `0` intactos. Los valores de los objetivos antiguos no se trasladan, porque no tienen un pilar equivalente, y un aviso lo explica. El primer cambio se guarda en `openrep.v2`; `openrep.v1` nunca se escribe ni se borra, así que hace de copia de lo anterior. Por eso el formato anterior nunca bloquea el guardado, ni siquiera si está dañado.

## Cuentas y servidor

La capa servidor vive en `src/lib/server/` y sigue la arquitectura de TimeTuck. Es opcional: **sin `DATABASE_URL` la aplicación funciona entera en modo local**, no ofrece cuentas y `/api/auth/me` responde `backendConfigured: false`.

| Variable | Uso |
| --- | --- |
| `DATABASE_URL` | Cadena de conexión de PostgreSQL. Sin ella, modo local. El esquema se crea solo al arrancar. |
| `DATABASE_SSL` | Opcional: `require` o `no-verify`. Sin indicarlo decide la propia cadena de conexión. |
| `REDIS_URL` | Redis o Valkey para el freno de intentos y el reflejo de la cuota semanal. Sin ella se usa la memoria del proceso. Las sesiones nunca se guardan en caché. |
| `AUTH_SECRET` | Obligatorio en producción cuando hay base de datos: al menos 16 caracteres y 8 distintos. Cifrará con AES-256-GCM las credenciales de las integraciones de fases posteriores. |
| `OPENREP_OWNER_EMAIL` | Correo de la cuenta propietaria. Por sí solo no concede nada. |
| `OPENREP_OWNER_SECRET` | Código de activación del propietario, con las mismas exigencias que `AUTH_SECRET`. Se pide al registrar ese correo. |
| `OPENREP_PGLITE_DIR` | Solo desarrollo y pruebas, sin `DATABASE_URL`: carpeta de datos de PGlite, o `memory`. |

```bash
# Probar las cuentas en local sin instalar PostgreSQL
OPENREP_PGLITE_DIR=memory OPENREP_OWNER_EMAIL=owner@example.test OPENREP_OWNER_SECRET=codigo-local-de-prueba-42 npm run dev

# Pasar la batería de integración contra un PostgreSQL real (la base debe estar vacía)
OPENREP_TEST_DATABASE_URL=postgres://usuario:clave@localhost:5432/openrep_test npm test
```

**Cuentas y sesiones.** Contraseñas con scrypt y sal por cuenta. La sesión es un token opaco en una cookie `HttpOnly`, `SameSite=Lax` y `Secure` bajo HTTPS; la base guarda solo su huella SHA-256 y cada petición se valida contra PostgreSQL, así que desactivar una cuenta surte efecto en su siguiente petición. Las escrituras con cabecera `Origin` de otro sitio se rechazan, y la cabecera `X-OpenRep-User` corta la escritura de una pestaña que cree operar para otra cuenta (`409 session_mismatch`). El acceso tiene freno de intentos por dirección y correo.

**Propietario.** El rol `developer` es exclusivo de la cuenta cuyo correo coincide con `OPENREP_OWNER_EMAIL`, y solo si se registró con `OPENREP_OWNER_SECRET` (el correo no se verifica, así que coincidir no basta). El Panel Dev no asciende a nadie ni permite desactivar a la propietaria.

**Datos.** Cada consulta filtra por la cuenta autenticada.

| Tabla | Contenido |
| --- | --- |
| `users`, `user_sessions` | Identidad, rol, nivel y límites semanales; sesiones por huella de token |
| `training_weeks` | Una fila por semana guardada (una semana vaciada a propósito sigue existiendo) |
| `weekly_muscle_overrides` | Series anotadas a mano por grupo. «Sin dato» es que no hay fila; `0` es descanso explícito |
| `health_pillars_weekly` | Valor actual y meta de cada pilar; cualquiera de los dos puede ser `NULL` |
| `weekly_exercise_sets` | Registro semanal por ejercicio (1 a 60) |
| `quota_usage_weekly` | Consumo de IA y voz por semana (lunes ISO de Madrid) |
| `feature_flags` | Interruptores de las fases siguientes |

El servidor valida cada semana con el mismo dominio que el navegador y no arregla nada: si una semana trae un valor no válido, rechaza la petición entera. Si dos dispositivos editan la misma semana, gana la última escritura de esa semana.

**Niveles y cuota semanal.** `demo` (Gratis: 3 adaptaciones de IA a la semana, sin voz), `standard` (Premium), `developer` y `unlimited`. La cuota se consume en una sola sentencia SQL, de modo que dos peticiones simultáneas no pueden gastar la misma unidad, y vuelve a empezar cada lunes. Todavía no hay funciones de IA que la gasten: el Panel Dev tiene «Probar IA» y «Probar voz» para verificar los límites.

**API.** `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`, `GET` y `PUT /api/weeks`, `GET /api/health` y, solo para la propietaria, `/api/dev/overview`, `/api/dev/users/:id`, `/api/dev/flags/:key` y `/api/dev/quota-check`.

**Sin conexión.** Si los datos de la cuenta no se pueden cargar, la interfaz no deja editar (para no escribir encima de lo que no ha visto) y ofrece «Reintentar». Si falla un guardado, lo editado sigue en pantalla, se avisa y se reintenta solo al volver la conexión. Cerrar la pestaña antes de eso pierde ese cambio: la cola persistente es de una fase posterior.

## Accesibilidad y diseño

- **Mapa navegable por teclado.** Cada zona es un `role="button"` con `aria-pressed` y un nombre que incluye sus series («Pectoral: 13 series», «Aductores: 0 series (descanso explícito)», «Abductores: sin dato»). Tab para recorrer, Enter o Espacio para seleccionar. La lista «Los 15 grupos» ofrece lo mismo con botones grandes.
- **El color no es el único canal.** «Sin registrar» usa trama y borde discontinuo, y la escala es monótona en luminosidad.
- **Contraste ≥ 4.5:1** en todos los textos y estados de los dos temas. No es una promesa: `contrast.test.ts` lee los tokens de `globals.css`, compone las capas translúcidas y falla si alguna combinación baja del umbral.
- **Tema sin errores de hidratación.** Un script síncrono fija `data-theme` en `<html>` antes del primer pintado y el conmutador lee ese atributo con `useSyncExternalStore`.
- **`prefers-reduced-motion`** desactiva las transiciones, y no hay desbordamiento horizontal en móvil (390 × 844).
- **Sin runtime 3D.** El maniquí es SVG dibujado a mano: unos pocos kB, nítido a cualquier tamaño.

## Stack

Next.js 16 (App Router, salida `standalone`) · React 19 · TypeScript · Tailwind CSS 4 · `node:test` · PostgreSQL (`pg`) y Redis (`ioredis`) opcionales, con PGlite solo para desarrollo y pruebas.
Tipografías: Space Grotesk, Plus Jakarta Sans y JetBrains Mono vía `next/font/google`.

## Privacidad

Sin cuenta, todo lo que registras se guarda únicamente en el `localStorage` de tu navegador y no sale de él. Con cuenta, tus semanas se guardan en la base de datos del despliegue, asociadas a tu correo; la contraseña se guarda como hash y el servidor nunca la devuelve. No hay analítica. La semana demo es genérica e inventada.
