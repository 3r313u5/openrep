# Set2Sweat · Especificación Maestra del Proyecto

> **En producción · Set2Sweat 0.2.0.** La aplicación web ofrece rutinas personalizadas, sesiones libres, registro móvil y seguimiento por ejercicio y grupo muscular. El [README](../README.md) explica cómo empezar y cómo se guardan los datos. Los apartados 5 y 7 conservan decisiones y referencias históricas de OpenRep.

---

## 1. Visión y propósito

Set2Sweat permite decidir qué entrenar, registrar lo que se hizo y consultar el progreso. La interfaz se organiza en tres vistas.

| Vista | Funciones del método actual |
| --- | --- |
| **Hoy** | Consultar la agenda, empezar una sesión con o sin rutina, reanudarla en el mismo dispositivo y comprobar cierres pendientes. |
| **Plan** | Preparar una rutina a mano o a partir de una entrevista, editarla, guardar un borrador y revisar cambios antes de activarlos. |
| **Perfil** | Comparar volumen realizado y planificado, consultar el historial y la evolución por ejercicio, corregir series y gestionar referencias, medidas y ajustes. |

Como invitado puedes usar el método en el navegador. Con cuenta, el permiso de escritura se activa individualmente. El registro semanal de OpenRep se conserva por separado para consultar anotaciones anteriores y, cuando corresponda, editarlas.

---

## 2. Reglas del dominio

1. **`null !== 0`.** Una cifra ausente sigue sin dato. Un peso de 0 kg o un RIR de 0 son valores explícitos. En las anotaciones manuales de volumen, 0 representa descanso anotado.
2. **Series y volumen.** Cada serie de trabajo hecha cuenta una vez en el total físico. El reparto por músculo es provisional y se calcula en doceavos de serie. El grupo principal (`primaryGroup`) recibe 12/12 y cada secundario (`secondaryGroups`), 6/12. Las aproximaciones se excluyen. La interfaz distingue cero, falta de datos y falta de clasificación.
3. **Fechas.** Cada fecha de inicio con al menos un cierre válido cuenta como un día de entreno, incluso con varias sesiones o un cierre vacío. Se usa la zona de inicio (`Europe/Madrid` por defecto). El mapa de los últimos siete días y la semana de agenda que empieza el lunes son periodos distintos.
4. **Planes y actividad.** La propuesta, el borrador, las referencias y la rutina activa no suman trabajo realizado. El cierre conserva la versión y los objetivos de partida. Omitir una serie no la convierte en trabajo hecho. Una sesión descartada o anulada queda fuera de los totales.
5. **Esfuerzo y progresión.** El RIR objetivo, el percibido y las respuestas del reto de RIR se registran por separado. El color del mapa expresa volumen. Las propuestas de ajuste se revisan antes de aplicarlas.
6. **Separación de datos.** Los registros de invitado pertenecen al navegador. El servidor comprueba la identidad de la cuenta y separa los registros por `user_id`. Una importación requiere selección y confirmación.

---

## 3. Pilares funcionales

### 3.1 Entrenamiento, historial y progreso

**Durante la sesión.** El catálogo reúne 38 ejercicios. La sesión admite series por repeticiones o segundos, objetivos por serie, aproximaciones y trabajo adicional. Se puede consultar la última marca, sustituir una serie, omitirla o deshacer el registro. Hay descansos abiertos y con cuenta atrás. «Técnica y músculos» incluye la guía animada del press de banca con vistas de pectoral y tríceps. Con movimiento reducido se muestra una imagen fija.

**Cierre.** Se revisan las series hechas, omitidas, quitadas y pendientes. El usuario puede guardar solo lo hecho o confirmar las pendientes que realizó. Las confirmadas en bloque mantienen la procedencia de los objetivos. El registro anterior de la PR 5 de OpenRep conserva «Completar como planificado».

**Correcciones.** En el historial del método, con escritura disponible y sin cambios pendientes para esa sesión, se puede rectificar una serie hecha. El sistema comprueba la revisión de la sesión y la de la serie, conserva el cierre original y aplica las correcciones en orden.

| Caso | Edición desde el historial |
| --- | --- |
| Repeticiones | Peso y repeticiones. En nivel avanzado también se puede indicar o borrar el RIR percibido en series del método. |
| Tiempo | Segundos enteros. |
| Sesión del registro anterior incorporada al método | Peso y repeticiones. El RIR heredado queda sin verificar. |

Se recalculan las métricas afectadas. Corregir una cifra conserva la identidad, el ejercicio, la unidad, el instante de registro y la cantidad de series. La anulación retira toda la sesión y mantiene cerrada la cita de la rutina. La lista anterior «Sesiones de esta semana» ofrece anulación, sin edición por serie.

**Métricas.** La cronología agrupa las marcas por variante, unidad y tipo de carga. El tonelaje suma peso × repeticiones de las series de trabajo con carga total comparable e indica cuántas entran en el cálculo. Los segundos se suman aparte. La estimación de 1RM usa la fórmula de Epley cuando la serie o referencia aporta los datos necesarios. El mapa de Perfil muestra actividad realizada o planificada en 15 grupos musculares. Las anotaciones manuales quedan fuera de ese cálculo.

**Límites.** Se admiten hasta 15 variantes por sesión, contando las previstas y sus sustituciones, y 20 series por variante. Cada serie admite entre 1 y 30 repeticiones o entre 1 y 3 600 segundos. El peso admite pasos de 0,25 kg hasta 1 000 kg, el RIR pasos de 0,5 de 0 a 10 y el descanso fijado pasos de 15 segundos hasta 600. El límite del servidor es de 50 sesiones por semana y 5 000 por cuenta, incluidas las anuladas.

### 3.2 Entrevista y planificación de rutinas

«Crear la mía» abre el editor manual. «Preparar mi rutina» guía al usuario por la entrevista, que puede continuar más adelante. Las respuestas se pueden revisar.

| Datos | Uso |
| --- | --- |
| Nivel y objetivos | Principiante o avanzado. Recuperar el hábito, ganar fuerza o ganar músculo. |
| Prioridades, material, preferencias y movimientos que evitar | Selección de ejercicios y explicación de las propuestas en «Series y motivos». |
| Referencias opcionales | Orientar la carga inicial si hay datos suficientes. |
| Disponibilidad y tiempo | Días fijos, turnos variables o «Cuando pueda». Del tiempo disponible se descuenta el vestuario cuando está incluido. |

«Desglose del tiempo» suma las duraciones conocidas y señala las que faltan. El **mínimo conocido** puede superar ya el tiempo disponible. Para obtener una **duración orientativa** hay que completar los tiempos necesarios en «Afinar tiempos en segundos». El ritmo personal puede incluir calentamiento general, aproximaciones, trabajo por repeticiones, cambios de ejercicio y descansos abiertos. Se aplica a esa visita y se excluye el descanso posterior a la última serie.

Se puede editar la propuesta, volver a las respuestas o guardar un borrador. Si se ofrece una alternativa más corta, el usuario decide si la adopta. «Usar esta rutina» activa el plan. Al revisar una rutina vigente se comparan los cambios y sus motivos. Aplicar solo una parte conserva el calendario vigente. Cambiar días o frecuencia requiere aceptar la rutina completa.

### 3.3 Planificación nutricional prevista

La planificación por anclas y el registro detallado de comidas están pendientes. El diseño original contempla los dos modos siguientes.

- **Modo Anclas (por defecto):** marco energético orientativo diferenciado entre día de entreno y día de descanso, proteína diaria objetivo, 3–4 anclas diarias con variantes repetibles, exclusiones/alergias declaradas y **«opción cansancio»** en 1 toque para días de baja energía.
- **Modo detallado (opcional):** registro puntual o diario de calorías y macros por comida para quien desee seguimiento cuantitativo.

### 3.4 Los 6 pilares de salud y recuperación

El registro semanal anterior permite anotar un valor actual y una meta de 0 a 10 por pilar. Como invitado se puede editar. En las cuentas con acceso al método estas anotaciones se consultan en modo de solo lectura. Los seis pilares sustituyeron a los ámbitos generales de la v0.

| Slug | Pilar | Qué mide (escala 0–10 / meta) |
|---|---|---|
| `sueno` | **Sueño** | Descanso nocturno percibido y regularidad |
| `nutricion` | **Nutrición** | Adherencia a las comidas y a la proteína |
| `hidratacion` | **Hidratación** | Hábito diario de líquidos |
| `pasos` | **Pasos** | Actividad cotidiana no estructurada |
| `movilidad` | **Movilidad** | Trabajo articular y descarga |
| `energia` | **Energía / Recuperación** | Sensación declarada previa/posterior |

### 3.5 Integraciones previstas

- **TimeTuck y calendario.** El diseño prevé vincular las cuentas para enviar sesiones planificadas y completadas sin duplicar la autorización de Google Calendar. También se contempla exportar archivos `.ics`. La agenda actual es interna de Set2Sweat.
- **`HealthConnector`.** Quedan pendientes la conexión con Oura y Fitbit, la recepción de resúmenes de Apple Health y Health Connect y el registro diario por fuente. El estado de tolerancia del diseño original se declararía de forma explícita.

### 3.6 Móvil, almacenamiento y conexión

La aplicación web se puede añadir a la pantalla de inicio. El manifiesto `/manifest.webmanifest` mantiene `id`, `scope` y `start_url` en `/`. El tema puede ser oscuro, claro o el del sistema. Se conservan las claves `openrep.*` en el mismo origen y perfil del navegador.

El método usa IndexedDB para la actividad del invitado, el borrador de sesión y las operaciones pendientes. Una cuenta necesita conexión para confirmar los cambios. Ante un resultado incierto, el cliente permite consultar el recibo de la operación. El usuario puede revisar las versiones en conflicto. La carga inicial requiere red. El *service worker* y el arranque sin conexión siguen pendientes.

### 3.7 Cuentas, permisos y Panel Dev

| Acceso | Comportamiento |
| --- | --- |
| Invitado | Rutinas, sesiones, correcciones e historial locales. El ejemplo del registro semanal es ficticio y se muestra sin guardarlo en la primera visita sin datos. |
| Cuenta con lectura del método | Consulta de los datos disponibles. Las anotaciones semanales anteriores se muestran por separado. |
| Cuenta con escritura del método | Además de la consulta, permite guardar rutinas, sesiones y cambios en el servidor e importar datos admitidos del navegador. |
| Cuenta propietaria | Panel Dev para consultar el sistema y administrar cuentas, niveles, cuotas e interruptores. La escritura del método tiene su propio control. |

La cuenta se crea sin copiar automáticamente los datos del invitado. La importación conserva los originales y excluye ejemplos, borradores y sesiones por confirmar. Del método se pueden copiar referencias, medidas, una rutina manual compatible como borrador independiente y sesiones libres cerradas sin correcciones. Las sesiones vinculadas a una rutina, las corregidas y la sesión en curso del invitado permanecen en su navegador.

Los niveles `demo`, `standard`, `developer` y `unlimited` tienen cuotas configuradas de IA y voz para pruebas administrativas. La entrevista actual se basa en reglas. El asistente de voz y texto y la planificación nutricional con IA siguen pendientes.

---

## 4. Modelo de datos vigente

El [esquema del servidor](../src/lib/server/migrations.ts) conserva las tablas de OpenRep y añade las migraciones `003_method` y `004_agenda`. El [README](../README.md#cuentas-y-servidor) detalla la configuración y las rutas de la API.

| Ámbito | Persistencia |
| --- | --- |
| Cuentas y permisos | `users`, `user_sessions`, `quota_usage_weekly`, `feature_flags`. La política del método y la habilitación individual se comprueban en `method_policy` y `method_accounts`. |
| Rutinas y perfil | `method_documents`, `method_versions`, `method_current` y `method_proposals`. El catálogo base reside en [training-exercises.ts](../src/lib/training-exercises.ts). |
| Agenda | `method_agenda`, `method_occurrences` y `method_blocks`. |
| Actividad | `method_sessions`, `method_closures` y `method_corrections`. Las lecturas combinan el cierre original y sus correcciones. Una anulación prevalece sobre respuestas anteriores. |
| Operaciones e importación | `method_receipts`, `method_sources` y `method_milestones`. Cada operación se identifica para evitar duplicados. |
| Registro anterior | `training_weeks`, `weekly_muscle_overrides`, `weekly_exercise_sets`, `health_pillars_weekly`, `workout_sessions` y `workout_sets`. Las sesiones compatibles pueden tener una representación anterior sin contarse dos veces. |

`GET /api/v2/capabilities` separa `methodReadable` de `methodEnabled`. La instalación inicial permite leer el método y deja desactivada la escritura. Para guardar se requiere la política de escritura del despliegue, la activación individual y un ámbito válido para evitar operaciones duplicadas.

---

## 5. Decisiones originales de OpenRep (`OR-D1` a `OR-D8`)

Se conservan los acuerdos de diseño como referencia histórica. Incluyen funciones previstas y una distribución por niveles que aún no se ofrece. La entrevista disponible y los permisos vigentes se describen en el apartado 3.

| # | Decisión | Acuerdo fijado |
|---|---|---|
| **OR-D1** | **Identidad de producto** | Hub completo de **entrenamiento, recuperación y salud** conectado con TimeTuck (registro ágil, mapa muscular, entrevista personalizada, intensidades, nutrición y asistente digital Premium) |
| **OR-D2** | **Registro en vivo + adaptaciones** | Fusión de **Sesión en vivo móvil-first** (objetivo precargado + 1 toque + descanso) + **«Completar como planificado»** + **cápsula HUD voz/texto** (mismo lenguaje visual que TimeTuck) para dictar series o adaptar en 1 clic |
| **OR-D3** | **Mapa Corporal e intensidades** | Selector **`Directo / Total contable (1 + 0,5)`**, desglose separado en inspector sin doble conteo físico y motor determinista de **RIR/RPE, e1RM (%1RM) y doble progresión conservadora** |
| **OR-D4** | **Entrevista y seguridad** | Entrevista de **9 bloques (`0`–`8`)** con filtro inicial de seguridad sin diagnosticar; estado de tolerancia siempre declarado por el usuario y validación explícita antes de aplicar cambios |
| **OR-D5** | **Planificación nutricional** | **Modo Anclas por defecto** (día entreno/descanso, proteína objetivo, 3–4 anclas repetibles, exclusiones y «opción cansancio») + **modo detallado opcional** de macros/kcal |
| **OR-D6** | **6 pilares de salud** | Reemplazo total por **6 pilares 100 % salud/rendimiento**: *Sueño, Nutrición, Hidratación, Pasos, Movilidad, Energía/Recuperación* (Trabajo/Ocio/Proyectos solo en TimeTuck) |
| **OR-D7** | **Integraciones + PWA** | **Puente previsto de Set2Sweat a TimeTuck** (sin revisión dominical obligatoria y con `.ics` opcional), **`HealthConnector`** (Oura/Fitbit OAuth e ingesta móvil Apple Health/Health Connect) y **PWA en dos escalones** (primero sustituciones locales, borrador y manifiesto, después service worker y cola en IndexedDB) |
| **OR-D8** | **Multiusuario y Premium** | BD `openrep` en `postgres-shared` + `redis-shared`; Gratis incluye **2–3 adaptaciones IA/semana**, mapa, sesión en vivo, sustituciones offline y 6 pilares; Premium (`Panel Dev` o BYOK) desbloquea entrevista, Coach voz/texto y nutrición IA |

---

## 6. Hoja de ruta

La publicación de Set2Sweat reúne el registro móvil introducido en la PR 5, la guía animada de press de banca, la planificación de rutinas, el progreso por ejercicio y las correcciones del historial. Las estimaciones iniciales por fases han quedado desfasadas.

| Área pendiente | Alcance previsto |
| --- | --- |
| Nutrición | Comidas de referencia para entrenamiento y descanso y registro detallado opcional. |
| Agenda externa | Conexión con TimeTuck y exportación `.ics`. |
| Asistencia | Entrevista conversacional ampliada, dictado y adaptaciones por voz y texto. |
| Salud | Conectores externos y registro diario por fuente. |
| Uso sin conexión | Carga de la aplicación sin red y ampliación del funcionamiento local. |
| Volumen muscular | Calibración del aporte por variante de ejercicio. |

---

## 7. Historial de OpenRep antes de la fase 1

Esta lista conserva el estado de partida del repositorio `openrep` y las recomendaciones originales para la fase 1.

- **Lo que ya existe y debe preservarse:**
  - `src/lib/training-model.ts`: dominio puro sin React ni DOM con `null !== 0`, semanas ISO en `Europe/Madrid`, validación estricta (`VOLUME_STEP = 0.5`).
  - `src/lib/storage.ts` y `src/components/OpenRepApp.tsx`: contrato asíncrono `TrainingRepository` (`load()` / `save()`) con protección ante datos corruptos y fusión por `dirtyWeeks`.
  - `src/components/BodyMap.tsx` y `src/components/body-map-paths.ts`: siluetas SVG frontal/trasera de los 15 grupos musculares.
  - **Tests obligatorios existentes (`npm test`):** `src/lib/training-model.test.ts`, `src/lib/body-map.test.ts`, **`src/lib/contrast.test.ts`** (lee tokens de `src/app/globals.css` y exige contraste WCAG AA $\ge 4.5:1$ en ambos temas — no alterar tokens sin pasar este test).
- **Primeros pasos recomendados al iniciar Fase 1:**
  1. Confirmar que `npm test`, `npx tsc --noEmit`, `npx eslint src` y `npm run build` pasan antes de empezar.
  2. Definir el mapa de sustitución de `GOAL_ROWS` hacia los 6 pilares de salud (`sueno`, `nutricion`, `hidratacion`, `pasos`, `movilidad`, `energia`) migrando limpiamente cualquier clave previa `openrep.v1` sin disparar falso bloqueo por datos corruptos.
  3. Añadir la capa servidor (`src/lib/server/`) siguiendo la arquitectura verificada de TimeTuck (PostgreSQL `pg`, `ioredis`, `@electric-sql/pglite` solo `devDependency`, `next.config.ts` con `serverExternalPackages: ["pg", "ioredis"]`, `AUTH_SECRET`, `OPENREP_OWNER_EMAIL` + `OPENREP_OWNER_SECRET`, cabecera `X-OpenRep-User`, límites de cuota semanales `quota_usage_weekly`).
  4. Ampliar `training-model.ts` (o crear `src/lib/training-exercises.ts`) con el catálogo inicial de ejercicios, grupos principal/secundarios, cálculo `Directo / Total contable (1 + 0,5)`, motor determinista de sustituciones rápidas e intensidades (`e1RM`, `RIR`).
