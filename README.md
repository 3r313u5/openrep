# Set2Sweat

**Set2Sweat** es el nuevo nombre de **OpenRep**. La versión **0.2.0** renueva la sesión móvil de la misma aplicación. Puedes registrar tus entrenamientos, consultar el volumen semanal por músculo y seguir seis pilares de salud. Sin cuenta, los datos se guardan en el navegador. Si el despliegue tiene base de datos, también puedes usar una cuenta con historial en el servidor.

Para continuar un entrenamiento al actualizar, abre la misma dirección en el mismo perfil del navegador y recarga la página. Se conservan el tema, la semana, las marcas, el historial y el borrador de la sesión en curso. Otra dirección, incluso si solo cambia el puerto, tiene su propio almacenamiento local. Puedes consultar la versión en el **Panel técnico**.

[← Portfolio](https://portfolio.51.170.62.89.sslip.io)

## Qué hace

- **Mapa corporal interactivo.** Dos siluetas SVG propias (frontal y trasera) con los 15 grupos musculares. Cada zona se colorea según su volumen relativo al máximo de la semana y se puede seleccionar con ratón, dedo o teclado.
- **Inspector del músculo.** Ajustes rápidos (`+0,5`, `+1`, `+2`, `+3`, `−0,5`), «Poner a 0», «Sin dato» y entrada numérica validada.
- **Registro por ejercicio.** Un catálogo de 38 ejercicios, cada uno con un grupo principal y cero o más secundarios. Las series que añadas se suman a lo anotado a mano.
- **Directo o Total contable (1 + 0,5).** El mapa puede enseñar las series directas o sumarles la mitad de las secundarias. El inspector muestra siempre el desglose: a mano, de ejercicios, secundarias y total contable.
- **Sustituciones sin red.** ¿Máquina ocupada? «Sustituir» en un ejercicio registrado propone hasta cuatro alternativas del catálogo local, marca el material que hoy no tienes y mueve las series al elegido.
- **Calculadora de intensidad.** 1RM estimado a partir de una serie (peso, repeticiones y RIR), su RPE y una tabla de cargas para otros objetivos. No guarda nada.
- **Sesión en vivo (móvil primero).** Registras cada serie con un toque, con descanso automático y la pantalla encendida; al terminar, las series se suman al mapa una sola vez. [Detalle abajo](#sesión-en-vivo).
- **Sesión rápida.** *Empuje*, *Tirón*, *Pierna* o *Full Body*: un reparto de series editable que se suma a la semana en un clic. El reparto que estés retocando se guarda como borrador local y se recupera si recargas o se corta la cobertura.
- **Instalable en el móvil.** Con «Añadir a pantalla de inicio» se abre a pantalla completa, con su icono.
- **Salud y recuperación.** Seis pilares (Sueño, Nutrición, Hidratación, Pasos, Movilidad, Energía / Recuperación) de 0 a 10, valor actual frente a meta, con radar y barras.
- **Semanas.** Anterior / actual / siguiente y selector de fecha; cualquier día se normaliza al lunes ISO de su semana según el reloj de `Europe/Madrid`.
- **Semana de ejemplo.** En la primera visita, el resumen y el mapa muestran un ejemplo sin guardarlo. Tus anotaciones empiezan en blanco. «Cargar semana de ejemplo» sustituye los valores de la semana por los del ejemplo y los guarda. «Empezar en blanco» vacía esos valores. Puedes deshacer el último cambio. Las sesiones en vivo terminadas se guardan aparte.
- **Cuentas (opcional).** Si el despliegue tiene base de datos, la barra superior ofrece «Iniciar sesión» y «Crear cuenta», que se abren en una ventana sobre la página; con sesión, enseña tu cuenta, «Cerrar sesión» y, para la propietaria, «Panel Dev» a un clic. Al crear la cuenta se copian las semanas y las sesiones en vivo de ese navegador. Sin base de datos, esos botones no aparecen y todo sigue en local.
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

**Fuentes del mapa.** Se suman al leer tres fuentes independientes, y ninguna escribe en las otras:

| Fuente | Dónde vive | La escribe |
| --- | --- | --- |
| Anotación manual por grupo | `openrep.v2` / `weekly_muscle_overrides` | Inspector, sesión rápida |
| Registro semanal por ejercicio (1 a 60) | `openrep.v2` / `weekly_exercise_sets` | «Ejercicios de la semana» |
| Sesiones en vivo terminadas | `openrep.sessions.v1` / `workout_sessions` y `workout_sets` | Sesión en vivo |

Cada serie física cuenta una vez (+1 al principal, +0,5 contable a cada secundario). Evita anotar la misma serie en dos fuentes porque el mapa no lo detecta. El inspector rotula la suma «De ejercicios y sesiones (principal)». La vista de ejemplo inicial se omite si ya hay sesiones terminadas esa semana.

## Sesión en vivo

En la primera visita, «Ver entrenamiento» lleva desde la portada de Set2Sweat al panel «Sesión en vivo». También puedes ir directamente a `/#entrenamiento`. Al reanudar una sesión se omite la portada. El logotipo de la cabecera permite abrirla de nuevo. El tema oscuro o claro se elige en ambas vistas y se recuerda en `openrep.theme`.

1. **Empezar.** «Empezar sesión» y, con «Añadir a la sesión», eliges ejercicios del catálogo (hasta 15). Cada uno precarga el objetivo de su última marca o, si no hay, 3 series × 10 repeticiones, RIR 2 y 90 s de descanso, sin peso. Se retoca en «Cambiar el objetivo de…».
2. **Series y marcas.** La tira señala la serie actual, las completadas y las pendientes. Deslízala si hay más de las que caben. «Sesión anterior» muestra la serie equivalente de la última marca o la última serie disponible. En «RIR de esta serie y marcas anteriores» puedes ver la fecha, los valores y el 1RM estimado cuando hay datos suficientes.
3. **Registrar serie.** Toca el peso o las repeticiones para escribir el valor, o usa los botones − y +. Arrastra la escala de peso o pulsa sus flechas del teclado para ajustar de 0,25 en 0,25 kg. Si dejas el campo vacío, queda sin dato. «Técnica y músculos» conserva lo que estabas editando. En press de banca puedes alternar entre pectoral y tríceps y pausar la animación. Con movimiento reducido se abre una imagen fija.
4. **Descanso.** Tras registrar aparecen «Deshacer registro» y una cuenta atrás con «+15 s» y «Saltar». El descanso se calcula con una hora absoluta y se recupera al recargar. Pausar el cronómetro superior solo detiene la medición visible en esa pestaña. Al acabar el descanso se avisa en pantalla y a los lectores de pantalla, con vibración si el dispositivo la admite.
5. **Wake Lock.** Mientras la sesión está activa pide mantener la pantalla encendida («Pantalla encendida»). Solo funciona en contexto seguro (HTTPS o `localhost`): por HTTP en red local, o en un navegador sin soporte, avisa con «Tu navegador no permite mantener la pantalla encendida» y todo lo demás sigue igual.
6. **Ejercicios y cierre.** Toca el nombre de la rutina para ir a las opciones de la sesión. Puedes cambiar de ejercicio, quitar series en «Series hechas» y guardar solo lo hecho con «Terminar sesión (N series)». **«Completar como planificado (+N series)»** añade las series pendientes con los valores del objetivo, las marca como «planificada» y termina.
7. **Anular.** En «Sesiones de esta semana», «Anular» (con confirmación) retira esa sesión del mapa. Las sesiones terminadas no se editan: se anulan.

**Borrador por cuenta.** La sesión en curso se guarda en cada toque, solo en este navegador, y se recupera al recargar: `openrep.live.v1:local` sin cuenta y `openrep.live.v1:u:<id>` con ella (el `<id>` es opaco, nunca el correo). Al cerrar sesión el borrador queda fuera de vista y vuelve al entrar en la misma cuenta; una cuenta nunca ve ni toca el borrador de otra ni el local. Si un borrador activo tiene más de 12 h pregunta antes de reanudarse. Descartar es siempre una acción deliberada, con confirmación si hay series, y solo descarta la sesión que se confirmó: si otra pestaña la cambió entretanto, no se toca.

**Varias pestañas y dispositivos.** Al guardar o anular una sesión, las demás pestañas de la misma cuenta releen mapa, historial y marcas gracias a una señal sin datos (`openrep.live.signal.v1:<ámbito>`, solo un instante y ruido). Cualquier pestaña los relee también al volver a ser visible, y así ve lo guardado desde otro dispositivo. No hay sondeo periódico, y una respuesta antigua nunca pisa una más reciente.

**Registrar no necesita red.** Una vez cargada la página, empezar, registrar y descansar funcionan sin conexión. Terminar con cuenta sí la necesita: «Terminar» congela la carga exacta y la envía; si falla, la sesión sigue en el dispositivo, se reintenta sola al volver la conexión o a la pestaña, y también se puede forzar con «Reintentar». El envío es idempotente por UUID de sesión, de modo que doble toque, recarga o reintento nunca cuentan dos veces.

**Persistencia y API.**

- Sin cuenta: `openrep.sessions.v1` (`{ version, sessions }`), con la misma política que `openrep.v2`: si no se puede leer, el historial se bloquea y «Guardar y sustituir» copia antes el original a `openrep.sessions.v1.backup`. No se poda nunca, porque cambiaría el mapa de semanas pasadas.
- Con cuenta: la migración `002_live_sessions` crea `workout_sessions` y `workout_sets` (clave `(user_id, id)`; `NULL` = sin dato, `0 kg` y `RIR 0` explícitos). Las sesiones no se copian dentro de `weekly_exercise_sets`, así que un `PUT /api/weeks` con datos antiguos de otro dispositivo no puede borrarlas.
- `GET /api/sessions?week=YYYY-MM-DD`, `POST /api/sessions` (1 a 20 sesiones, todo o nada, con `created` o `existing` por sesión; `409 session_conflict` si el mismo `id` llega con otro contenido), `POST /api/sessions/:id/void` (idempotente; otra cuenta → 404) y `GET /api/sessions/marks`. El servidor recalcula la semana ISO (la del inicio de la sesión, reloj de Madrid) y rechaza `startedAt` a más de 24 h en el futuro.

**Límites.** 15 ejercicios por sesión; objetivo de 1 a 20 series y como mucho 20 hechas por ejercicio; repeticiones de 1 a 30; peso de 0 a 1000 kg (pasos de 0,25); RIR de 0 a 10 (pasos de 0,5); descanso de 0 a 600 s (pasos de 15). 50 sesiones por semana (contando las anuladas) y 5 000 por cuenta. Sin service worker no hay carga sin conexión, y no hay cola persistente, sesión compartida entre dispositivos ni edición de sesiones terminadas.

**Garantías.** `null !== 0` en todo el recorrido (un peso `0` es «sin carga», un RIR `null` es «sin dato» y nunca se trata como 0); la semana de una sesión es la de su inicio, aunque termine el lunes; cada sesión cuenta una vez; y toda fila y consulta es de la cuenta autenticada.

> **Fase 2 en curso.** La sesión en vivo se incorporó a OpenRep en la PR 5. Set2Sweat 0.2.0 renueva los temas claro y oscuro e incorpora una vista específica para entrenar en el móvil y una guía animada del press de banca. Siguen pendientes la nutrición por anclas, la integración con TimeTuck y la exportación al calendario.

## Sustituciones

`substitutesFor` es una consulta ordenada sobre el catálogo, sin red y sin modelos: para la misma situación propone siempre lo mismo. Van primero los ejercicios con el mismo grupo principal y el mismo patrón de movimiento («Mismo gesto»), luego los que solo comparten grupo principal («Mismo grupo»). Dentro de cada nivel gana el que usa otro material, después el que comparte más grupos secundarios y, a igualdad, el orden del catálogo. Los que solo trabajan el grupo de apoyo se proponen únicamente si no queda ninguno de los anteriores, y avisando de que no dan series directas. Sustituir mueve todas las series o ninguna: si no caben en el destino (tope de 60), no se hace.

## Borrador local e instalación

El borrador de la sesión rápida se comparte en el mismo navegador y origen bajo `openrep.draft.v1`. Se guarda con cada retoque y se borra al registrar o descartar. Si es ilegible se ignora. La sesión en vivo mantiene un borrador independiente por cuenta y otro para el uso sin cuenta.

`src/app/manifest.ts` genera `/manifest.webmanifest` con los iconos de `public/icons/`. Set2Sweat conserva la identidad de instalación de OpenRep en el mismo origen, con `id`, `scope` y `start_url` en `/`. La app instalada necesita red para cargar la página porque aún no hay service worker. Una vez abierta, puedes seguir trabajando con los datos locales sin conexión.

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
│  ├─ training-model.ts       Catálogos, semanas, validación, contabilidad por grupo, sesiones, ejemplo
│  ├─ training-exercises.ts   Catálogo de ejercicios, sustituciones y motor de intensidades (e1RM, RIR, RPE)
│  ├─ draft.ts                Borrador local de la sesión rápida (clave aparte, nunca bloquea)
│  ├─ api-repository.ts       El mismo contrato TrainingRepository contra la API de la cuenta
│  ├─ live-session.ts         Dominio puro de la sesión en vivo: borrador, series, marcas, descanso, validación
│  ├─ live-draft.ts           Borrador por ámbito (`local` o `u:<id>`) en localStorage
│  ├─ session-repository.ts   Historial de sesiones (local) y contrato SessionRepository
│  ├─ session-api-repository.ts  El mismo contrato contra /api/sessions
│  ├─ live-controller.ts      Controlador por ámbito: envío idempotente, reintentos, marcas
│  ├─ wake-lock.ts            Wake Lock sin excepciones, con estados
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
│  ├─ LiveSession.tsx, live/  Sesión en vivo: tarjeta de ejercicio, descanso, historial y anulación
│  ├─ BalancePanel.tsx        Seis pilares de salud y radar
│  ├─ WeekBar.tsx             Navegación de semanas, ejemplo / en blanco, estado de guardado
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

**Datos dañados.** Si el JSON guardado no se puede leer (incluida una clave `openrep.v2` vacía) o contiene valores, semanas o claves que el modelo no reconoce, Set2Sweat muestra un aviso y el repositorio **bloquea la escritura**. Puedes seguir editando en memoria. Al pulsar «Guardar y sustituir», el repositorio guarda primero el original en `openrep.v2.backup` y comprueba que la copia coincide. Si no puede crearla, cancela la sustitución y conserva el original. Esta protección se aplica a todas las pantallas.

**Migración desde `openrep.v1`.** Las primeras versiones de OpenRep guardaban seis objetivos de equilibrio (Descanso, Ocio, Trabajo, Ejercicio, Relaciones, Proyectos propios) bajo `openrep.v1`. Mientras no exista `openrep.v2`, Set2Sweat lee esa clave y trae las series tal cual, con `null` y `0` intactos. Un aviso explica que los objetivos antiguos carecen de un pilar equivalente y sus valores no se trasladan. El primer cambio se guarda en `openrep.v2` y conserva `openrep.v1` intacta. El formato anterior nunca bloquea el guardado, ni siquiera si está dañado. Actualizar desde la sesión móvil de OpenRep, que ya usa `openrep.v2`, no requiere migración.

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
| `workout_sessions`, `workout_sets` | Sesiones en vivo terminadas (o anuladas) y sus series; migración `002_live_sessions` |
| `quota_usage_weekly` | Consumo de IA y voz por semana (lunes ISO de Madrid) |
| `feature_flags` | Interruptores de las fases siguientes |

El servidor valida cada semana con el mismo dominio que el navegador y no arregla nada: si una semana trae un valor no válido, rechaza la petición entera. Si dos dispositivos editan la misma semana, gana la última escritura de esa semana.

**Niveles y cuota semanal.** `demo` (Gratis: 3 adaptaciones de IA a la semana, sin voz), `standard` (Premium), `developer` y `unlimited`. La cuota se consume en una sola sentencia SQL, de modo que dos peticiones simultáneas no pueden gastar la misma unidad, y vuelve a empezar cada lunes. Todavía no hay funciones de IA que la gasten: el Panel Dev tiene «Probar IA» y «Probar voz» para verificar los límites.

**API.** `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`, `GET` y `PUT /api/weeks`, `GET` y `POST /api/sessions`, `GET /api/sessions/marks`, `POST /api/sessions/:id/void`, `GET /api/health` y, solo para la propietaria, `/api/dev/overview`, `/api/dev/users/:id`, `/api/dev/flags/:key` y `/api/dev/quota-check`.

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

Sin cuenta, todo lo que registras se guarda únicamente en el `localStorage` de tu navegador y no sale de él. Con cuenta, tus semanas y sesiones en vivo se guardan en la base de datos del despliegue, asociadas a tu correo; la contraseña se guarda como hash y el servidor nunca la devuelve. No hay analítica. La semana demo es genérica e inventada.
