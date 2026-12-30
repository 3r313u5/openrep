# Set2Sweat

**Set2Sweat** (antes **OpenRep**) es una aplicación web para preparar rutinas, registrar series desde el móvil y seguir el progreso por ejercicio y grupo muscular. La versión **0.2.0** está en producción. El repositorio conserva el nombre `openrep`.

[Abrir Set2Sweat](https://set2sweat.51.170.62.89.sslip.io) · [Portfolio](https://portfolio.51.170.62.89.sslip.io) · [Especificación del proyecto](docs/PROJECT-SPEC.md)

## Cómo empezar

- **Como invitado**, elige «Entrar como invitado». Puedes crear una rutina, entrenar y consultar el historial en ese navegador. Para volver a tus datos, abre la misma dirección en el mismo perfil del navegador. Cambiar de dominio, protocolo o puerto cambia el almacenamiento local.
- **Con cuenta**, la consulta y el guardado del nuevo método de entrenamiento tienen permisos separados. La escritura se activa individualmente. Si ves «Solo consulta», no podrás guardar cambios en el método con esa cuenta. Puedes probarlo como invitado. Con la escritura activa, los registros confirmados en el servidor se pueden consultar desde otros dispositivos.
- **Al crear una cuenta o iniciar sesión**, los datos de invitado se quedan en el navegador. Si tienes permiso de escritura, abre «Tu cuenta» y elige «Traer datos de este navegador» para revisar qué puedes copiar. Se conservan los originales y la sesión a medias sigue en modo invitado.

La importación tiene límites. Por ejemplo, del nuevo método puedes traer una rutina manual compatible como borrador y sesiones libres sin correcciones. Las sesiones vinculadas a la rutina y las que ya corregiste se quedan en el navegador del invitado.

## Preparar una rutina

En **Plan**, elige «Crear la mía» para montar la rutina a mano o «Preparar mi rutina» para recibir una propuesta. La entrevista pregunta por tu nivel, objetivos, prioridades, material, ejercicios preferidos y movimientos que quieres evitar. Puedes aportar una marca reciente, elegir días fijos, turnos variables o «Cuando pueda», e indicar el tiempo disponible.

Abre «Series y motivos» para ver por qué se propone cada ejercicio. En «Desglose del tiempo» verás el **mínimo conocido** y qué falta por estimar. Por ejemplo, si solo se conocen los descansos, todavía falta el tiempo de trabajo. En «Afinar tiempos en segundos» puedes indicar tu ritmo para esta visita. Cuando se conocen todos los tiempos necesarios, la aplicación muestra una duración orientativa.

Puedes editar la propuesta o guardarla como borrador. «Usar esta rutina» la activa. Si después la revisas, puedes comparar los cambios y elegir cuáles aplicar. Cambiar los días o la frecuencia requiere aceptar la rutina completa.

## Sesión en vivo

1. En **Hoy**, empieza la sesión de la rutina, reanuda la que tienes abierta o elige «Sesión libre» para entrenar sin plan. También se conserva el acceso `/#entrenamiento`.
2. Registra cada serie por repeticiones o por tiempo. Puedes consultar marcas anteriores, cambiar de ejercicio y añadir, omitir o sustituir series. En el nivel avanzado puedes indicar las repeticiones en reserva (RIR). La guía del press de banca permite alternar entre pectoral y tríceps y pausar la animación.
3. Si quedan series, el descanso puede mostrar una cuenta atrás o el tiempo transcurrido. Puedes ampliar la cuenta atrás con «+15 s», terminar el descanso o deshacer el último registro.
4. Revisa lo hecho antes de guardar. Puedes cerrar una sesión parcial o confirmar en bloque las series pendientes que también hiciste. El RIR objetivo confirmado en bloque queda diferenciado del esfuerzo que tú declaras.

**Límites.** Hasta 15 variantes por sesión, incluidas las sustituciones y sus ejercicios de origen, y 20 series por variante. Las repeticiones van de 1 a 30 y las series por tiempo, de 1 a 3 600 segundos enteros. El peso admite de 0 a 1 000 kg en pasos de 0,25 kg, el RIR de 0 a 10 en pasos de 0,5 y el descanso fijado de 0 a 600 segundos en pasos de 15. El servidor admite 50 sesiones por semana y 5 000 por cuenta, incluidas las anuladas.

## Historial y progreso

En **Perfil → Historial**, abre una sesión guardada, elige «Corregir» en una serie hecha y pulsa «Guardar corrección» tras revisar las cifras. Esta opción requiere permiso de escritura. Si ya hay un cambio pendiente, comprueba primero su resultado.

| Serie | Qué puedes corregir |
| --- | --- |
| Por repeticiones | Peso y repeticiones. En el nivel avanzado, también el RIR percibido de las series del nuevo método. |
| Por tiempo | Segundos. |
| Serie del registro anterior incorporada al método | Peso y repeticiones. El RIR antiguo permanece sin verificar. |

La corrección actualiza la marca y los totales que dependan de esa cifra. Por ejemplo, si pasas de 8 a 10 repeticiones con 50 kg de carga total, el tonelaje sube de 400 a 500 kg y sigue contando como una serie. Se conservan el ejercicio, la unidad, la fecha y el número de series. Para retirar la sesión completa, pulsa «Anular sesión» y confirma. Si procedía de una rutina, su cita no vuelve a abrirse.

- **Ejercicios** muestra la cronología por variante, unidad y tipo de carga. Puedes consultar la última marca, el máximo probado y la mejor estimación de una repetición máxima (1RM) cuando hay datos suficientes. Las referencias y medidas personales son opcionales.
- **Volumen muscular** compara la actividad «Realizada» de los últimos siete días con la «Planificada» de la rutina. El mapa muestra 15 grupos de frente y de espalda. En la vista detallada puedes consultar el aporte de cada ejercicio. Cada serie de trabajo cuenta una vez en el total físico. El reparto provisional por músculo suma una serie al principal y media a cada secundario. Las aproximaciones quedan fuera del volumen de trabajo.
- **Días de entreno** cuenta una vez cada fecha de inicio con al menos una sesión guardada, incluso si se cerró sin series. Si anulas la única sesión de ese día, la fecha deja de contar. Descartar una sesión en curso tampoco suma un día.

## Registro semanal anterior

El mapa de **Perfil** se calcula con las sesiones del método. Las anotaciones semanales anteriores se consultan aparte en **Perfil → Ajustes → Resumen y anotaciones semanales**. En cuentas con acceso al método son de solo lectura y no se suman a la actividad de las sesiones.

Como invitado o con el registro anterior habilitado, puedes editar las semanas y usar **Plan → Herramientas de entrenamiento**. El registro semanal incluye las siguientes funciones.

- **Mapa corporal interactivo.** Dos siluetas SVG propias (frontal y trasera) con los 15 grupos musculares. Cada zona se colorea según su volumen relativo al máximo de la semana y se puede seleccionar con ratón, dedo o teclado.
- **Inspector del músculo.** Ajustes rápidos (`+0,5`, `+1`, `+2`, `+3`, `−0,5`), «Poner a 0», «Sin dato» y entrada numérica validada.
- **Registro por ejercicio.** Un catálogo de 38 ejercicios, cada uno con un grupo principal y cero o más secundarios. Las series que añadas se suman a lo anotado a mano.
- **Directo o Total contable (1 + 0,5).** El mapa puede enseñar las series directas o sumarles la mitad de las secundarias. El inspector muestra siempre el desglose: a mano, de ejercicios, secundarias y total contable.
- **Sustituciones sin red.** ¿Máquina ocupada? «Sustituir» en un ejercicio registrado propone hasta cuatro alternativas del catálogo local, marca el material que hoy no tienes y mueve las series al elegido.
- **Calculadora de intensidad.** 1RM estimado a partir de una serie (peso, repeticiones y RIR), su RPE y una tabla de cargas para otros objetivos. No guarda nada.
- **Sesión rápida.** *Empuje*, *Tirón*, *Pierna* o *Full Body*: un reparto de series editable que se suma a la semana en un clic. El reparto que estés retocando se guarda como borrador local y se recupera si recargas o se corta la cobertura.
- **Salud y recuperación.** Seis pilares (Sueño, Nutrición, Hidratación, Pasos, Movilidad, Energía / Recuperación) de 0 a 10, valor actual frente a meta, con radar y barras.
- **Semanas.** Anterior / actual / siguiente y selector de fecha; cualquier día se normaliza al lunes ISO de su semana según el reloj de `Europe/Madrid`.
- **Semana de ejemplo.** En la primera visita, el resumen y el mapa muestran un ejemplo sin guardarlo. Tus anotaciones empiezan en blanco. «Cargar semana de ejemplo» sustituye los valores de la semana por los del ejemplo y los guarda. «Empezar en blanco» vacía esos valores. Puedes deshacer el último cambio. Las sesiones en vivo terminadas se guardan aparte.

### Cómo se cuentan las anotaciones semanales

En el registro semanal se distingue `null` (sin dato) de `0` (descanso anotado).

| Valor  | Significado                         | En el mapa                |
| ------ | ----------------------------------- | ------------------------- |
| `null` | Sin registrar: nadie lo ha anotado  | Trama y borde discontinuo |
| `0`    | Cero explícito: descanso anotado    | Gris sólido               |
| `> 0`  | Series efectivas (pasos de 0,5)     | Escala de cinco tramos    |

El modelo nunca convierte un valor en otro: ni al validar, ni al guardar, ni al sumar una sesión. Por eso el total de una semana vacía es «—» y no `0`, restar sobre «sin dato» no crea un cero, y un valor inválido (`7.3`, `-1`, `"abc"`) se rechaza en vez de redondearse.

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

Cada serie física cuenta una vez (+1 al principal, +0,5 contable a cada secundario). Evita anotar la misma serie en dos fuentes porque el mapa no lo detecta. El inspector rotula la suma «De ejercicios y sesiones (principal)». La vista de ejemplo inicial se omite si ya hay sesiones terminadas en ese registro semanal.

### Sesiones de la versión anterior

La PR 5 de OpenRep introdujo el registro en vivo. En el modo de compatibilidad se mantienen las siguientes opciones.

1. **Empezar.** «Empezar sesión» y, con «Añadir a la sesión», eliges ejercicios del catálogo (hasta 15). Cada uno precarga el objetivo de su última marca o, si no hay, 3 series × 10 repeticiones, RIR 2 y 90 s de descanso, sin peso. Se retoca en «Cambiar el objetivo de…».
2. **Series y marcas.** La tira señala la serie actual, las completadas y las pendientes. Deslízala si hay más de las que caben. «Sesión anterior» muestra la serie equivalente de la última marca o la última serie disponible. En «RIR de esta serie y marcas anteriores» puedes ver la fecha, los valores y el 1RM estimado cuando hay datos suficientes.
3. **Registrar serie.** Toca el peso o las repeticiones para escribir el valor, o usa los botones − y +. Arrastra la escala de peso o pulsa sus flechas del teclado para ajustar de 0,25 en 0,25 kg. Si dejas el campo vacío, queda sin dato. «Técnica y músculos» conserva lo que estabas editando. En press de banca puedes alternar entre pectoral y tríceps y pausar la animación. Con movimiento reducido se abre una imagen fija.
4. **Descanso.** Tras registrar aparecen «Deshacer registro» y una cuenta atrás con «+15 s» y «Saltar». El descanso se calcula con una hora absoluta y se recupera al recargar. Pausar el cronómetro superior solo detiene la medición visible en esa pestaña. Al acabar el descanso se avisa en pantalla y a los lectores de pantalla, con vibración si el dispositivo la admite.
5. **Wake Lock.** Mientras la sesión está activa pide mantener la pantalla encendida («Pantalla encendida»). Solo funciona en contexto seguro (HTTPS o `localhost`): por HTTP en red local, o en un navegador sin soporte, avisa con «Tu navegador no permite mantener la pantalla encendida» y todo lo demás sigue igual.
6. **Ejercicios y cierre.** Toca el nombre de la rutina para ir a las opciones de la sesión. Puedes cambiar de ejercicio, quitar series en «Series hechas» y guardar solo lo hecho con «Terminar sesión (N series)». **«Completar como planificado (+N series)»** añade las series pendientes con los valores del objetivo, las marca como «planificada» y termina.
7. **Anular.** En «Sesiones de esta semana», «Anular» retira la sesión del mapa tras confirmarlo. Esta lista anterior solo ofrece la anulación. Para corregir una serie, abre la sesión incorporada al [historial del método](#historial-y-progreso).

Los borradores de este registro siguen en `openrep.live.v1:local` o `openrep.live.v1:u:<id>`. Si hay una sesión a medias, «Trasladar y reanudar sesión» permite continuar en el método. Como invitado, en «Historial de la versión anterior» puedes incorporar el historial local sin borrar los originales. Si un cierre quedó sin confirmar, comprueba su estado antes de darlo por guardado.

**Persistencia y API del registro anterior**

- Sin cuenta: `openrep.sessions.v1` (`{ version, sessions }`), con la misma política que `openrep.v2`: si no se puede leer, el historial se bloquea y «Guardar y sustituir» copia antes el original a `openrep.sessions.v1.backup`. No se poda nunca, porque cambiaría el mapa de semanas pasadas.
- Con cuenta: la migración `002_live_sessions` crea `workout_sessions` y `workout_sets` (clave `(user_id, id)`; `NULL` = sin dato, `0 kg` y `RIR 0` explícitos). Las sesiones no se copian dentro de `weekly_exercise_sets`, así que un `PUT /api/weeks` con datos antiguos de otro dispositivo no puede borrarlas.
- `GET /api/sessions?week=YYYY-MM-DD`, `POST /api/sessions` (1 a 20 sesiones, todo o nada, con `created` o `existing` por sesión; `409 session_conflict` si el mismo `id` llega con otro contenido), `POST /api/sessions/:id/void` (idempotente; otra cuenta → 404) y `GET /api/sessions/marks`. El servidor recalcula la semana ISO (la del inicio de la sesión, reloj de Madrid) y rechaza `startedAt` a más de 24 h en el futuro.

### Sustituciones en el registro semanal

`substitutesFor` es una consulta ordenada sobre el catálogo, sin red y sin modelos: para la misma situación propone siempre lo mismo. Van primero los ejercicios con el mismo grupo principal y el mismo patrón de movimiento («Mismo gesto»), luego los que solo comparten grupo principal («Mismo grupo»). Dentro de cada nivel gana el que usa otro material, después el que comparte más grupos secundarios y, a igualdad, el orden del catálogo. Los que solo trabajan el grupo de apoyo se proponen únicamente si no queda ninguno de los anteriores, y avisando de que no dan series directas. Sustituir mueve todas las series o ninguna: si no caben en el destino (tope de 60), no se hace.

## Guardado e instalación

- **Nuevo método.** El navegador guarda en IndexedDB (`openrep.method`) la actividad del invitado, la sesión en curso y las operaciones pendientes, separadas por usuario. El borrador activo se reanuda en ese dispositivo. La cuenta necesita conexión para confirmar los cambios en el servidor. Si falta la confirmación, «Comprobar ahora» consulta el recibo sin repetir el envío. Si hay conflicto, revisa las versiones antes de decidir.
- **Sesión rápida.** El borrador usa `openrep.draft.v2:local` o `openrep.draft.v2:u:<id>` en `localStorage`. Un invitado puede recuperar un borrador anterior de `openrep.draft.v1`.
- **Tema y versión.** Puedes elegir «Oscuro», «Claro» o «Como el sistema». La preferencia se guarda en `openrep.theme`. El **Panel técnico** muestra la versión de la aplicación.

`src/app/manifest.ts` genera `/manifest.webmanifest` con los iconos de `public/icons/`. Set2Sweat conserva la identidad de instalación de OpenRep en el mismo origen, con `id`, `scope` y `start_url` en `/`. Puedes añadir la web a la pantalla de inicio del móvil. Hace falta red para cargar la página, ya que todavía no hay *service worker*.

**Pendiente.** La planificación nutricional por anclas, la conexión con TimeTuck y la exportación al calendario en formato `.ics` forman parte de la [hoja de ruta](docs/PROJECT-SPEC.md#6-hoja-de-ruta).

## Intensidades

`training-exercises.ts` estima el 1RM con la fórmula de Epley, sumando el RIR a las repeticiones: `1RM = peso × (1 + (reps + RIR) / 30)`, y una repetición al fallo es el propio 1RM. La carga para un objetivo es la inversa exacta y se redondea siempre **hacia abajo** al múltiplo de 2,5 kg. Un dato no válido devuelve `null`, nunca `0`. Por encima de 12 repeticiones hasta el fallo la interfaz avisa de que la estimación pierde fiabilidad.

## Puesta en marcha

Usa Node.js 22.6 o superior para las pruebas con `--experimental-strip-types`. Para `npm run test:integration` se usa Node.js 24 con Playwright y Chromium. Consulta los [requisitos de las pruebas de integración](tests/integration/README.md).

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
│  ├─ draft.ts                Borrador local de la sesión rápida por usuario
│  ├─ api-repository.ts       El mismo contrato TrainingRepository contra la API de la cuenta
│  ├─ method/                 Rutinas, agenda, sesiones, historial, métricas y reglas de progreso
│  ├─ method-client/          IndexedDB, acceso a la API, importación y operaciones pendientes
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
│  ├─ OpenRepApp.tsx          Composición y acciones del espacio de entrenamiento
│  ├─ navigation/             Acceso, navegación y selección del registro disponible
│  ├─ method/                 Hoy, entrevista, edición y revisión de rutinas
│  ├─ profile/                Historial, correcciones, volumen muscular y ajustes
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
   └─ api/                    Rutas con manejadores en src/lib/server/ (api.ts y method-api.ts)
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

Este contrato corresponde a las anotaciones semanales. Lo implementan la API de la cuenta (`api-repository.ts`) y el repositorio local, que usa la clave `openrep.v2` de `localStorage`.

```json
{ "version": 2, "weeks": { "2026-11-30": { "volume": { "pectoral": 12, "abs": 0, "biceps": null }, "goals": { "sueno": { "current": 6, "target": 8 } }, "exercises": { "press_banca": 4 } } } }
```

**Varias pestañas.** El almacén relee las semanas antes de guardar y escribe las modificadas (`dirtyWeeks`). Si detecta que otra pestaña cambió la misma semana, avisa de un conflicto y conserva la edición en pantalla.

**Datos dañados.** Si el JSON guardado no se puede leer (incluida una clave `openrep.v2` vacía) o contiene valores, semanas o claves que el modelo no reconoce, Set2Sweat muestra un aviso y el repositorio **bloquea la escritura**. Puedes seguir editando en memoria. Al pulsar «Guardar y sustituir», el repositorio guarda primero el original en `openrep.v2.backup` y comprueba que la copia coincide. Si no puede crearla, cancela la sustitución y conserva el original.

**Migración desde `openrep.v1`.** Las primeras versiones de OpenRep guardaban seis objetivos de equilibrio (Descanso, Ocio, Trabajo, Ejercicio, Relaciones, Proyectos propios) bajo `openrep.v1`. Mientras no exista `openrep.v2`, Set2Sweat lee esa clave y trae las series tal cual, con `null` y `0` intactos. Un aviso explica que los objetivos antiguos carecen de un pilar equivalente y sus valores no se trasladan. El primer cambio se guarda en `openrep.v2` y conserva `openrep.v1` intacta. El formato anterior nunca bloquea el guardado, ni siquiera si está dañado. Actualizar desde la sesión móvil de OpenRep, que ya usa `openrep.v2`, no requiere migración.

## Cuentas y servidor

La capa servidor vive en `src/lib/server/`. Sin `DATABASE_URL` ni `OPENREP_PGLITE_DIR`, `/api/auth/me` responde `backendConfigured: false` y solo funciona el uso como invitado. Configurar la base de datos permite crear cuentas. El guardado del nuevo método requiere además habilitar la escritura en el despliegue y en cada cuenta. El nivel de cuota y los interruptores del Panel Dev no conceden este acceso.

| Variable | Uso |
| --- | --- |
| `DATABASE_URL` | Cadena de conexión de PostgreSQL. El esquema se crea al inicializar la base de datos. |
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
| `method_policy`, `method_accounts`, `method_receipts` | Permisos del método, activación por cuenta y recibos de operaciones |
| `method_documents`, `method_versions`, `method_current`, `method_proposals` | Perfil, entrevista, referencias, medidas, rutina vigente, versiones y propuestas |
| `method_agenda`, `method_occurrences`, `method_blocks` | Agenda, citas y bloques de entrenamiento |
| `method_sessions`, `method_closures`, `method_corrections` | Índice de sesiones, cierres originales y correcciones por serie |
| `quota_usage_weekly` | Consumo de IA y voz por semana (lunes ISO de Madrid) |
| `feature_flags` | Interruptores de las fases siguientes |

El servidor valida las semanas con las mismas reglas que el navegador. Si una contiene un valor no válido, rechaza la petición entera.

**Niveles y cuota semanal.** `demo` (Gratis, cuota configurada de 3 pruebas de IA a la semana y ninguna de voz), `standard` (Premium), `developer` y `unlimited`. La cuota se consume en una sola sentencia SQL, de modo que dos peticiones simultáneas no pueden gastar la misma unidad, y vuelve a empezar cada lunes. Todavía no hay funciones de IA que la gasten: el Panel Dev tiene «Probar IA» y «Probar voz» para verificar los límites.

**API de cuentas, registro anterior y administración.** `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`, `GET` y `PUT /api/weeks`, `GET` y `POST /api/sessions`, `GET /api/sessions/marks`, `POST /api/sessions/:id/void`, `GET /api/health` y, solo para la propietaria, `/api/dev/overview`, `/api/dev/users/:id`, `/api/dev/flags/:key` y `/api/dev/quota-check`.

**API del método.** `GET /api/v2/capabilities` indica si la cuenta puede consultar (`methodReadable`) y guardar (`methodEnabled`). Las rutas bajo `/api/v2/` incluyen perfil, entrevista, planes, medidas y referencias. Para el historial se usan `POST /api/v2/closures`, `GET /api/v2/history`, `POST /api/v2/sessions/:sessionId/corrections` y `POST /api/v2/sessions/:sessionId/void`. `GET /api/v2/operations/:opId` permite comprobar el resultado de una operación.

**Anotaciones sin confirmar.** Si falla la lectura de la cuenta, se bloquea la edición. Si falla el guardado de una semana, conserva la pestaña abierta hasta comprobar el resultado. Una edición que solo existe en pantalla se pierde al cerrarla.

## Accesibilidad y diseño

- El mapa de Perfil tiene controles para recorrer los músculos y etiquetas de texto que distinguen cero, falta de datos y falta de clasificación. El mapa semanal anterior también permite seleccionar cada zona con teclado.
- `contrast.test.ts` comprueba las combinaciones de color de la paleta que cubren sus pruebas en ambos temas.
- Un script aplica el tema antes del primer pintado. Con `prefers-reduced-motion`, la guía de press de banca del método muestra una imagen fija.
- **Sin runtime 3D.** El maniquí es SVG dibujado a mano: unos pocos kB, nítido a cualquier tamaño.

## Stack

Next.js 16 (App Router, salida `standalone`) · React 19 · TypeScript · Tailwind CSS 4 · `node:test` · PostgreSQL (`pg`) y Redis (`ioredis`) opcionales, con PGlite solo para desarrollo y pruebas.
Tipografías: Space Grotesk, Plus Jakarta Sans y JetBrains Mono vía `next/font/google`.

## Privacidad

Como invitado, tus registros permanecen en el navegador salvo que decidas copiarlos a una cuenta. Los datos confirmados de la cuenta se guardan en la base de datos del despliegue. La contraseña se guarda como hash. La semana de ejemplo contiene datos ficticios.
