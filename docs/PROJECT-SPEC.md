# Set2Sweat · Especificación Maestra del Proyecto

> **Fase 2 en curso · Set2Sweat 0.2.0.** OpenRep pasa a llamarse Set2Sweat. La sesión en vivo de la PR 5 conserva el historial, los borradores y las marcas. La actualización incorpora una vista específica para entrenar desde el móvil y una guía animada del press de banca. Siguen pendientes la nutrición por anclas, la integración con TimeTuck y la exportación `.ics`.

---

## 1. Visión y propósito

**Set2Sweat** reúne el registro de entrenamientos, el mapa semanal de volumen muscular y los seis pilares de salud. La hoja de ruta incluye la conexión con **TimeTuck** y las demás prestaciones previstas en esta especificación.

1. **Mapa corporal SVG propio e interactivo (15 grupos musculares)** con semántica estricta **`null !== 0`** y vista dual **`Directo / Total contable (1 + 0,5)`**.
2. **Registro en el gimnasio y registro exprés.** La sesión móvil muestra las marcas previas y el temporizador de descanso. También permite «Completar como planificado». El dictado y las adaptaciones por voz y texto quedan para una fase posterior.
3. **Motor determinista de intensidades:** cálculo transparente de **RIR/RPE**, **e1RM estimado (`%1RM`)**, tonelaje y **doble progresión conservadora**.
4. **Entrevista personalizada en 9 bloques (`0`–`8`)** + **planificación nutricional por anclas** (con modo detallado opcional).
5. **6 pilares de salud y recuperación** + conector **`HealthConnector`** (Oura Ring, Fitbit e ingesta segura desde móviles Apple Health / Health Connect).
6. **Puente directo con TimeTuck:** sincronización desacoplada de sesiones planificadas/completadas entre bases aisladas (sin duplicar Google OAuth).
7. **Multiusuario aislado + frontera Gratis vs Premium + Panel de Desarrollador** sobre infraestructura compartida privada (`postgres-shared` y `redis-shared`).

---

## 2. Invariantes no negociables del dominio

1. **`null !== 0` en todo el sistema:**
   - `null` = sin dato / no registrado; `0` = cero explícito (descanso anotado).
   - Nunca convertir `null` en `0` ni viceversa al validar, sumar sesiones, calcular semanas o ingestar wearables.
2. **Contabilidad muscular transparente:**
   - Cada ejercicio declara **1 grupo principal** (`primaryGroup`) y **0 o más secundarios** (`secondaryGroups`).
   - Cada serie física realizada cuenta **una sola vez** en el total físico de sesión y semana.
   - El mapa corporal ofrece selector **`Directo / Total contable (1 + 0,5)`**; el inspector detalla siempre directas y secundarias por separado (contribución contable ≠ equivalencia fisiológica).
3. **Seguridad y autorregulación (nunca diagnosticar):**
   - El estado diario de tolerancia (**Verde / Amarillo / Rojo / Escalar**) lo **declara siempre el usuario**; nunca se deduce automáticamente un semáforo a partir de cifras de sueño, pasos o wearables.
   - Cualquier señal de alarma detiene la planificación y deriva a valoración profesional.
   - Dolor articular localizado sustituye inmediatamente ese ejercicio en la sesión del día.
4. **Progresión conservadora y cero deuda:**
   - Doble progresión: consolidar repeticiones dentro del rango objetivo con RIR de seguridad antes de subir el incremento mínimo de carga.
   - Sin regla automática `+2 series`; sesión omitida = **`0` deuda** (no hay revisión dominical obligatoria ni compresión de sesiones).
5. **Privacidad y limpieza pública:**
   - Aislamiento estricto por `user_id` en PostgreSQL y Redis; cualquier visitante anónimo entra en un entorno demo 100 % genérico e inventado.

---

## 3. Pilares funcionales

### 3.1 Entrenamiento en vivo, mapa corporal e intensidades

- **Vías de registro actuales y previstas**
  1. **Sesión en vivo.** La vista móvil muestra las series completadas, la actual y las pendientes. Permite ajustar peso, repeticiones y RIR, consultar la última marca, registrar con un toque y controlar el descanso. En press de banca, «Técnica y músculos» permite alternar entre pectoral y tríceps y pausar la animación. Con movimiento reducido se muestra inicialmente una imagen fija.
  2. **Registro exprés post-entreno:** botón *«Completar como planificado»* para cerrar toda la sesión si se entrenó sin mirar el móvil.
  3. **Cápsula HUD de voz y texto, prevista.** Permitirá dictar series (*«banca 3 de 8 con 70, RIR 2»*) o pedir adaptaciones al instante.
- **Adaptaciones en tiempo real (dos velocidades):**
  - **Sustituciones instantáneas offline (0 ms, estilo Fitbod):** catálogo local por patrón motor, grupo principal y material disponible para resolver máquina ocupada sin depender de red ni LLM.
  - **Adaptaciones combinadas con asistente (IA):** reorganizar por poco tiempo (**Sesión Mínima Viable ~25 min**), fatiga acumulada o molestia articular en tarjeta previa confirmable en **1 clic**.
- **Motor determinista de intensidades:**
  - Estimación de **e1RM** (`%1RM` relativo a referencia), seguimiento de **RIR/RPE**, tonelaje efectivo y sugerencias de doble progresión tras varias exposiciones estancadas y recuperadas.
  - **Movilidad y cardio:** modalidad, minutos e intensidad (`null` si no se registra), contabilizados aparte sin generar series musculares.

### 3.2 Entrevista personalizada (9 bloques `0`–`8`)

Sistema estructurado paso a paso sobre borrador versionado (`planId` + `version`), retomable sin repetir bloques ya cerrados (`desconocido = null`, una respuesta modifica el borrador sin aprobarlo ni marcarlo realizado):

| Bloque | Contenido | Regla clave |
|---|---|---|
| **0 · Seguridad y estado actual** | Dolor, lesiones, síntomas, enfermedad/parón, restricciones, tolerancia | Alarmas detienen planificación; nunca diagnosticar |
| **1 · Objetivos** | Hasta 3 ordenados, prioridad muscular y experiencia | Base para repartir volumen |
| **2 · Disponibilidad** | Tiempo real por sesión, material disponible, días y margen | Activa SMV cuando falta tiempo |
| **3 · Estructura** | Ciclo continuo o semanal; frecuencia individualizada | 48–72 h es orientativo, nunca regla rígida |
| **4 · Volumen** | Series objetivo por porción: principal y secundarios explícitos | Sin duplicar totales ni repartir artificialmente |
| **5 · Ejercicios** | Identidad estable, series físicas, reps, RIR, descanso (`null` admitido) | Biserie/triserie cuentan cada ejercicio; dropset con convención explícita |
| **6 · Movilidad / cardio** | Modalidad, minutos e intensidad o `null` | Sin series musculares |
| **7 · Progresión** | Criterios de subida mínima, mantenimiento o recorte | Sin deuda por sesiones omitidas |
| **8 · Validación** | Resumen de objetivos por ciclo + primeras sesiones + avisos | Aprobación explícita antes de activar |

### 3.3 Planificación nutricional por anclas (+ modo detallado opcional)

- **Modo Anclas (por defecto):** marco energético orientativo diferenciado entre día de entreno y día de descanso, proteína diaria objetivo, 3–4 anclas diarias con variantes repetibles, exclusiones/alergias declaradas y **«opción cansancio»** en 1 toque para días de baja energía.
- **Modo detallado (opcional):** registro puntual o diario de calorías y macros por comida para quien desee seguimiento cuantitativo.

### 3.4 Los 6 pilares de salud y recuperación

Reemplazan los 6 ámbitos generales de la v0 (Trabajo, Ocio y Proyectos propios pasan exclusivamente a **TimeTuck**):

| Slug | Pilar | Qué mide (escala 0–10 / meta) |
|---|---|---|
| `sueno` | **Sueño** | Descanso nocturno percibido y regularidad |
| `nutricion` | **Nutrición** | Adherencia a anclas y objetivo proteico |
| `hidratacion` | **Hidratación** | Hábito diario de líquidos |
| `pasos` | **Pasos** | Actividad cotidiana no estructurada |
| `movilidad` | **Movilidad** | Trabajo articular y descarga |
| `energia` | **Energía / Recuperación** | Sensación declarada previa/posterior |

Además, check-in explícito con `source.id` (`manual`, `oura`, `fitbit`, `mobile_bridge`) conservando cada origen por separado sin sumar fuentes competidoras en el mismo día.

### 3.5 Integraciones: Puente TimeTuck + `HealthConnector`

- **Puente previsto entre las API de Set2Sweat y TimeTuck**
  - Bases aisladas (`openrep` y `timetuck` en `postgres-shared`); enlace autorizado por usuario mediante token/vinculación entre cuentas.
  - Envía sesiones planificadas y su actualización al completarse (título, horario/duración, enlace directo a la sesión). Si el usuario conectó Google Calendar en TimeTuck (Fase 2A), TimeTuck lo propaga automáticamente sin duplicar OAuth.
  - Sin revisión dominical obligatoria; reprogramación flexible bajo demanda. Exportación `.ics` de solo lectura disponible como alternativa sin cuenta TimeTuck.
- **`HealthConnector` (wearables y salud móvil):**
  - **Oura Ring API v2** y **Fitbit Web API:** OAuth 2.0 en servidor con tokens cifrados (`AES-256-GCM`), sincronización incremental bajo demanda o webhook.
  - **Apple Health (iOS/iPadOS) y Health Connect (Android):** endpoint autenticado de ingesta (`/api/health-sync/ingest`) con clave por dispositivo para recibir resúmenes desde **Atajos (Apple Shortcuts)** o **Health Sync / Tasker** (supliendo la restricción de navegadores web para leer HealthKit/Health Connect).

### 3.6 Móvil y PWA Offline-First en 2 escalones (estilo Fitbod)

1. **Escalón 1 (fases 1–2).** La aplicación instalable conserva el mismo origen y `/manifest.webmanifest`, con `id`, `scope` y `start_url` en `/`. Mantiene las claves `openrep.*` y la elección de tema claro u oscuro. Tras cargar la página, la sesión ofrece *Wake Lock* cuando está disponible, temporizador de descanso, borrador local automático y catálogo local de sustituciones. Cada sesión se identifica con un UUID para evitar duplicados.
2. **Escalón 2 (Fase 4):** Service Worker disciplinado (`network-first` para la shell Next.js, exclusión estricta de `/api/*`), caché de plan y catálogo en IndexedDB y cola `outbox` idempotente al recuperar conexión.

### 3.7 Multiusuario, frontera Gratis vs Premium y Panel Dev

Sigue el patrón arquitectónico auditado en TimeTuck Fase 1 (`postgres-shared` + `redis-shared`, sesiones validadas en PostgreSQL sin caché de sesión y cabecera `X-OpenRep-User` entre pestañas):

| Nivel | Incluye | Límites / Notas |
|---|---|---|
| **Demo anónimo** | Mapa corporal, sesión demo editable, calculadora e1RM/RIR y 6 pilares en `localStorage` | Datos 100 % genéricos en navegador; 0 llamadas LLM |
| **Gratis (cuenta `demo`)** | Historial multi-semana en PostgreSQL, sesiones en vivo, sustituciones offline estilo Fitbod, mapa `Directo / 1+0,5`, nutrición manual básica y **2–3 adaptaciones IA/semana** | Cuota semanal controlada en `quota_usage_weekly` + Redis |
| **Premium (`standard` / `unlimited` / `developer`, o BYOK propia)** | **Entrevista IA de 9 bloques**, generación/ajuste de mesociclo, **Coach IA en tiempo real por voz/texto** (cápsula HUD con cascada `BYOK → Gemini → Web Speech`, silencioso salvo «Escuchar» o «Responder en voz alta») y **planificador nutricional IA** | Activado por tier en **Panel Dev** o mediante clave BYOK propia cifrada (`AES-256-GCM`) |
| **Propietario (`developer`)** | Todo lo anterior + **Panel Dev** exclusivo (`OPENREP_OWNER_EMAIL` + `OPENREP_OWNER_SECRET`) | Gestión de usuarios, tiers, cuotas semanales/diarias, flags e inspector `health_sync_logs` / `timetuck_sync_logs` |

---

## 4. Modelo de datos conceptual (BD `openrep`)

| Entidad | Responsabilidad principal | Campos clave |
|---|---|---|
| `users`, `user_sessions` | Identidad, rol (`user`\|`developer`), tier y sesiones | `id`, `email`, `role`, `ai_quota_tier`, `weekly_ai_limit`, `default_zone`, `theme`, `voice_provider_pref` |
| `exercise_catalog` | Catálogo base + ejercicios propios + sustitutos | `id`, `user_id`, `name`, `movement_pattern`, `primary_group`, `secondary_groups_json`, `equipment`, `substitute_ids_json` |
| `training_plans`, `plan_interviews` | Mesociclos y borrador versionado de entrevista 0–8 | `id`, `user_id`, `plan_id`, `version`, `current_block`, `draft_json`, `safety_flags_json`, `status` |
| `workout_sessions`, `workout_sets` | Sesiones planificadas/realizadas y series idempotentes | `id`, `user_id`, `week_monday`, `state` (`verde`\|`amarillo`\|`rojo`), `status`, `exercise_id`, `reps`, `weight_kg`, `rir`, `rest_sec`, `client_op_id` |
| `weekly_muscle_overrides` | Anotaciones manuales en mapa manteniendo `null !== 0` | `user_id`, `week_monday`, `muscle_id`, `direct_sets` (`NULL`\|`NUMERIC`) |
| `health_pillars_weekly`, `recovery_checkins` | 6 pilares semanales y check-in diario por fuente | `user_id`, `week_monday`, `pillar_id`, `observed_day`, `source_id`, `sleep_min`, `steps`, `energy`, `declared_state` |
| `nutrition_plans`, `nutrition_logs` | Marco energético, anclas, exclusiones y registro | `user_id`, `protein_target_g`, `anchors_json`, `exclusions_json`, `fatigue_mode_json`, `detailed_mode` |
| `health_connections`, `health_sync_logs` | Oura/Fitbit OAuth cifrado + tokens ingesta móvil | `user_id`, `provider`, `encrypted_tokens`, `ingest_token_hash`, `last_synced_at`, `status` |
| `timetuck_links` | Puente API por usuario hacia TimeTuck | `user_id`, `timetuck_base_url`, `encrypted_link_token`, `auto_push_sessions`, `last_sync_at` |
| `quota_usage_weekly`, `feature_flags` | Cuota semanal gratuita (`2–3/sem`), voz y flags | `user_id`, `week_monday`, `ai_requests`, `voice_requests`, `key`, `enabled_global`, `enabled_for_developers` |

---

## 5. Decisiones cerradas (`OR-D1` a `OR-D8`)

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

## 6. Hoja de ruta y estimaciones

El primer bloque de la Fase 2 implementa el registro de series en un toque, el temporizador, el borrador por cuenta y la actualización del mapa. Las sesiones completadas tienen un historial independiente del registro semanal. El flujo y su almacenamiento se describen en el [README](../README.md).

| Fase | Alcance principal | Estimación orientativa | Criterio de cierre |
|---|---|---|---|
| **Fase 1 · Fundación + Modelo de sesiones y 6 pilares** | BD `openrep` (`postgres-shared`/`redis-shared`), auth multiusuario + Panel Dev, migración a 6 pilares de salud, catálogo de ejercicios (`primaryGroup`/`secondaryGroups`, selector `Directo / 1+0,5`), calculadora e1RM/RIR, sustituciones deterministas offline, `manifest.json` + borrador local | **~1,5–2 h** | Registro/login aislado, `9` tests nuevos + batería existente en verde, AA verificado en `contrast.test.ts` y Panel Dev operativo |
| **Fase 2 · Sesión en vivo + Nutrición por anclas + Puente TimeTuck** | Sesión móvil de Set2Sweat (registro en un toque, descanso, *Wake Lock*, «Completar como planificado» y guía de press de banca). Pendientes la nutrición por anclas (macros opcionales), el puente a TimeTuck y la exportación `.ics` | **~2–2,5 h** | Sesión completa registrable en <1 toque/serie con refresco automático del mapa y exportación a TimeTuck sin duplicados |
| **Fase 3 · Entrevista 9 bloques + Coach HUD voz/texto + Nutrición IA** | Entrevista conversacional `0`–`8`, cápsula HUD compartida con TimeTuck (voz BYOK/Gemini/Web Speech, silencioso por defecto), cuota semanal `2–3/sem` en gratis + desbloqueo Premium, adaptaciones en tiempo real y generación de planes tras validación | **~2–3 h** | Entrevista completa retomable, adaptaciones en tiempo real funcionando y cuotas semanales verificadas en Redis/PostgreSQL |
| **Fase 4 · `HealthConnector` + PWA Offline-First Escalón 2** | OAuth Oura Ring + Fitbit, endpoint `/api/health-sync/ingest` para Atajos iOS / Health Connect Android, Service Worker `network-first` + cola `outbox` en IndexedDB | **~2–2,5 h** | Ingesta multi-fuente sin duplicados ni inferencia médica y registro de sesión completo 100 % funcional sin cobertura |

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
