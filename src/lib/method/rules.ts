/**
 * Set2Sweat · tabla de reglas del método, versión `reglas@2` (paquete P0).
 *
 * `reglas@2` cambia una regla respecto de `reglas@1`: `estimation.bulkTargetRirFeeds` queda
 * apagada (`false`) y confirmada.
 *
 * El método como datos: cada regla lleva valor, unidad, estado, uso, fuentes y motivo. El motor
 * lee esta tabla y no fija cifras por su cuenta. Aquí no hay cálculos.
 *
 * Estado (`status`) — cuánto respaldo tiene la regla:
 *   `confirmed`     confirmada: decisión de producto de la guía 03 o del anexo aprobado.
 *   `guideline`     orientativa: referencia de programación del entrenador.
 *   `uncalibrated`  por calibrar: falta un dato o una decisión, y `pending` dice cuál.
 *
 * Uso (`use`) — qué puede hacer el motor con ella:
 *   `enforced`      se aplica siempre.
 *   `reference`     sirve para proponer y explicar. Nunca bloquea ni se aplica sin aceptación.
 *   `provisional`   valor heredado que se usa rotulado «provisional» hasta calibrarlo.
 *   `off`           apagada: no se usa hasta que una versión nueva de la tabla la active.
 *
 * Ninguna calibración pendiente se automatiza: una regla `uncalibrated` solo puede ser
 * `provisional` u `off`, y una `guideline` solo puede ser `reference`. Cambiar un valor, un
 * estado o un uso exige subir `RULES_VERSION`.
 *
 * Fuentes: `guia03:<capítulo>` (guía funcional, revisión 03), `acuerdos:<apartado>` (anexo de
 * acuerdos técnicos aprobado) y `producto` (comportamiento que la app ya tiene).
 */

import { LIVE_LIMITS } from "../live-session.ts";
import { EXERCISES, RELIABLE_REPS_TO_FAILURE } from "../training-exercises.ts";
import type { ExerciseId } from "../training-exercises.ts";
import type { MuscleId } from "../training-model.ts";

// ───────────────────────────── Forma de una regla ─────────────────────────────

export type RulesVersion = `reglas@${number}`;
export const RULES_VERSION: RulesVersion = "reglas@2";

export const RULE_STATUSES = ["confirmed", "guideline", "uncalibrated"] as const;
export type RuleStatus = (typeof RULE_STATUSES)[number];

export const RULE_USES = ["enforced", "reference", "provisional", "off"] as const;
export type RuleUse = (typeof RULE_USES)[number];

export const RULE_UNITS = [
  "twelfths",
  "sets",
  "reps",
  "rir",
  "seconds",
  "minutes",
  "hours",
  "days",
  "weeks",
  "sessions",
  "kg",
  "percent",
  "percent_1rm",
] as const;
export type RuleUnit = (typeof RULE_UNITS)[number];

export type RuleSource = `guia03:${number}` | `acuerdos:${number}` | "producto";

export type RuleValue =
  | boolean
  | number
  | string
  | null
  | readonly RuleValue[]
  | { readonly [key: string]: RuleValue };

export interface MethodRule {
  /** Valor de partida · `null` = todavía no hay valor. */
  readonly value: RuleValue;
  /** Unidad del valor · `null` si es un comportamiento o mezcla varias. */
  readonly unit: RuleUnit | null;
  readonly status: RuleStatus;
  readonly use: RuleUse;
  readonly sources: readonly RuleSource[];
  /** Motivo en llano: por qué existe la regla. Es lo que se enseña al explicar una propuesta. */
  readonly reason: string;
  /** Qué falta para poder automatizarla. Obligatorio en `uncalibrated`. */
  readonly pending?: string;
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

// ───────────────────────────── Escala de aportes ─────────────────────────────

/** Doceavos que vale una serie entera. */
export const TWELFTHS_PER_SET = 12;

/** Escala de aportes de la guía: 1, ⅔, ½, ¼ y 0 de serie. En doceavos se suma sin decimales. */
export const CONTRIBUTION_SCALE = [12, 8, 6, 3, 0] as const;
export type Twelfths = (typeof CONTRIBUTION_SCALE)[number];

// ───────────────────────────── Tabla `reglas@2` ─────────────────────────────

export const RULES = deepFreeze({
  // ── Registro y hábito ──
  "tap.confirmsVisibleFields": {
    value: true,
    unit: null,
    status: "confirmed",
    use: "enforced",
    sources: ["guia03:5"],
    reason: "Un toque confirma los campos que están a la vista. Lo que no se ve no se da por dicho.",
  },
  "habit.day": {
    value: {
      minSets: 0,
      date: "local_start_date",
      sameDateCountsOnce: true,
      discardedCounts: false,
      defaultZone: "Europe/Madrid",
    },
    unit: "days",
    status: "confirmed",
    use: "enforced",
    sources: ["guia03:1", "guia03:8", "acuerdos:3"],
    reason:
      "El hábito reconoce empezar y cerrar la sesión, no la cantidad de trabajo: una fecha con sesión iniciada y finalizada suma un día, también con cero series.",
  },
  "rir.invitation": {
    value: { day: 24, changesLevel: false, mandatory: false },
    unit: "days",
    status: "confirmed",
    use: "enforced",
    sources: ["guia03:1", "guia03:8"],
    reason: "El día 24 se invita a practicar el RIR. Aceptar, posponer o rechazar no cambia el nivel ni los registros.",
  },
  "skip.staysSkipped": {
    value: true,
    unit: null,
    status: "confirmed",
    use: "enforced",
    sources: ["guia03:5", "acuerdos:2"],
    reason: "Lo que la persona omite a propósito no se rellena al confirmar las pendientes, y su posición conserva el número.",
  },
  "plan.changesNeedAcceptance": {
    value: true,
    unit: null,
    status: "confirmed",
    use: "enforced",
    sources: ["guia03:2", "guia03:7", "acuerdos:1"],
    reason: "El plan aprobado sigue vigente hasta que la persona acepta el cambio, entero o por partes. Ningún ajuste se aplica solo.",
  },
  "adherence.noDebtNoBonus": {
    value: true,
    unit: null,
    status: "confirmed",
    use: "enforced",
    sources: ["guia03:7", "guia03:8"],
    reason: "Las sesiones perdidas no se convierten en trabajo que recuperar entero, y no se premia entrenar por encima de lo previsto.",
  },
  "compliance.basis": {
    value: {
      denominator: "planned_work_positions_at_start",
      skippedStayInDenominator: true,
      substitutionCoversOnce: true,
      extrasSeparate: true,
      freeSession: "not_applicable",
    },
    unit: null,
    status: "confirmed",
    use: "enforced",
    sources: ["guia03:1", "guia03:8", "acuerdos:3"],
    reason:
      "El cumplimiento compara lo hecho con lo previsto al empezar. Las omitidas siguen contando como previstas, las extras van aparte y una sesión libre no tiene porcentaje.",
  },

  // ── Qué cuenta como serie ──
  "set.countsOnce": {
    value: true,
    unit: null,
    status: "confirmed",
    use: "enforced",
    sources: ["guia03:3", "acuerdos:4"],
    reason: "Una serie física se cuenta una vez en la sesión y cada músculo recibe un único aporte por variante.",
  },
  "set.timeBased": {
    value: { unit: "seconds", inventsRepsOrKg: false },
    unit: "seconds",
    status: "confirmed",
    use: "enforced",
    sources: ["guia03:3", "acuerdos:4"],
    reason: "Las series por tiempo se registran en segundos y cuentan como series. No se les inventan repeticiones ni kilos.",
  },
  "warmup.outsideEffectiveVolume": {
    value: true,
    unit: null,
    status: "confirmed",
    use: "enforced",
    sources: ["guia03:4", "guia03:6", "acuerdos:4"],
    reason:
      "Las aproximaciones preparan la serie de trabajo y no son trabajo efectivo: quedan fuera del recuento de series y del cumplimiento, y sí ocupan tiempo de la sesión.",
  },
  "warmup.placement": {
    value: { firstRelevantExercisePerGroup: true, afterIndirectWorkOneMayBeEnough: true },
    unit: null,
    status: "guideline",
    use: "reference",
    sources: ["guia03:5", "acuerdos:4"],
    reason:
      "La primera aproximación va en el primer ejercicio relevante de cada grupo, sobre todo si es un básico. Si el grupo ya recibió trabajo indirecto, puede bastar una.",
  },
  "reference.addsNoSets": {
    value: true,
    unit: null,
    status: "confirmed",
    use: "enforced",
    sources: ["guia03:2", "guia03:6", "acuerdos:4"],
    reason: "Una serie de referencia o un máximo probado orientan la carga. No son trabajo de la sesión y suman cero series.",
  },
  "data.missingStaysUnknown": {
    value: true,
    unit: null,
    status: "confirmed",
    use: "enforced",
    sources: ["guia03:6", "acuerdos:4"],
    reason:
      "Un dato ausente se conserva como desconocido y nunca pasa a ser cero. Sin RIR no hay 1RM estimado: se enseña la evolución de cargas y repeticiones, sin asignar un RIR oculto.",
  },
  "rir.threeSeparateData": {
    value: true,
    unit: null,
    status: "confirmed",
    use: "enforced",
    sources: ["guia03:8", "acuerdos:4"],
    reason:
      "El RIR objetivo, el valor visible confirmado y la percepción expresa son datos distintos. Solo calibra el esfuerzo lo que la persona declara; un RIR heredado sin constancia de que se viera no sirve para eso.",
  },

  // ── Aportes por músculo ──
  "contribution.scale": {
    value: CONTRIBUTION_SCALE,
    unit: "twelfths",
    status: "confirmed",
    use: "enforced",
    sources: ["guia03:3", "acuerdos:4"],
    reason:
      "Un músculo principal suma 1 serie y un auxiliar ⅔, ½ o ¼; estabilizar suma 0. En doceavos la suma es exacta y solo se redondea al mostrar.",
  },
  "contribution.byVariant": {
    value: { primary: 12, secondary: 6, basis: "catalog_primary_and_secondary_groups" },
    unit: "twelfths",
    status: "uncalibrated",
    use: "provisional",
    sources: ["guia03:3", "acuerdos:4", "producto"],
    reason:
      "Mientras no exista la tabla del entrenador se mantiene el recuento actual del producto: el grupo principal con 1 y cada secundario con ½. Un músculo sin clasificar se enseña como desconocido.",
    pending: "Tabla de aportes del entrenador para cada variante del catálogo.",
  },
  "contribution.rirWeighting": {
    value: null,
    unit: null,
    status: "uncalibrated",
    use: "off",
    sources: ["guia03:3"],
    reason: "Ponderar el aporte según el RIR es una posibilidad del método que todavía no tiene definición.",
    pending: "Definir la ponderación continua por RIR.",
  },

  // ── Estímulo, frecuencia y volumen ──
  "stimulus.relevantSets": {
    value: 2,
    unit: "sets",
    status: "guideline",
    use: "reference",
    sources: ["guia03:3", "acuerdos:4"],
    reason:
      "Con al menos 2 series equivalentes en la sesión se considera que el músculo recibió un estímulo relevante. Los aportes menores siguen a la vista.",
  },
  "stimulus.hoursBetween": {
    value: { min: 48, max: 72 },
    unit: "hours",
    status: "guideline",
    use: "reference",
    sources: ["guia03:3", "acuerdos:4"],
    reason:
      "Se buscan 48–72 horas entre estímulos relevantes del mismo músculo cuando la disponibilidad y la recuperación lo permiten. Es una referencia y no bloquea.",
  },
  "volume.weeklySets": {
    value: { min: 4, max: 16 },
    unit: "sets",
    status: "guideline",
    use: "reference",
    sources: ["guia03:3", "acuerdos:4"],
    reason:
      "Referencia inicial de series equivalentes por músculo en siete días, contando también los aportes menores. Se ajusta por prioridad y respuesta.",
  },
  "volume.beginnerBands": {
    value: {
      maintenance: { min: 4, max: 6 },
      usual: { min: 6, max: 8 },
      priority: { min: 8, max: 10 },
    },
    unit: "sets",
    status: "guideline",
    use: "reference",
    sources: ["guia03:3"],
    reason: "Bandas orientativas del principiante según el músculo sea de mantenimiento, habitual o prioritario.",
  },
  "abs.weekly": {
    value: { sets: { min: 6, max: 8 }, preferredPosition: "first", modes: ["load", "bodyweight", "time"] },
    unit: "sets",
    status: "guideline",
    use: "reference",
    sources: ["guia03:3", "acuerdos:4"],
    reason:
      "El abdomen tiene su propia referencia semanal y va al principio si la persona lo prefiere. Admite carga, autocarga o tiempo.",
  },
  "windows.agendaAndLoad": {
    value: { agenda: "iso_week", load: "last_7_days", separation: "hours_between_stimuli" },
    unit: null,
    status: "confirmed",
    use: "enforced",
    sources: ["guia03:3", "acuerdos:4"],
    reason:
      "La semana natural es la agenda, los últimos siete días son la referencia de carga y las horas entre estímulos van aparte. No se mezclan.",
  },
  "rest.bulkConfirmedNotForIntervals": {
    value: true,
    unit: null,
    status: "confirmed",
    use: "enforced",
    sources: ["acuerdos:4"],
    reason: "Las series confirmadas en bloque comparten instante y no sirven para deducir descansos exactos.",
  },

  // ── Referencias de programación por objetivo ──
  "goal.hypertrophy": {
    value: {
      sets: { min: 4, max: 8 },
      reps: { min: 8, max: 15 },
      usualReps: { min: 8, max: 12 },
      percent1rm: { min: 60, max: 85 },
      restSec: { min: 60, max: 120 },
    },
    unit: null,
    status: "guideline",
    use: "reference",
    sources: ["guia03:4", "acuerdos:4"],
    reason:
      "Referencia de hipertrofia por músculo prioritario y sesión, con el trabajo indirecto incluido. El descanso es ajustable.",
  },
  "goal.strength": {
    value: {
      sets: { min: 3, max: 5 },
      reps: { min: 3, max: 8 },
      hybridPercent1rm: { min: 75, max: 85 },
      rest: "open",
    },
    unit: null,
    status: "guideline",
    use: "reference",
    sources: ["guia03:4", "acuerdos:4"],
    reason: "Referencia de fuerza, con descanso abierto. El objetivo híbrido de fuerza e hipertrofia usa el 75–85 %.",
  },
  "goal.power": {
    value: {
      sets: { min: 3, max: 5 },
      reps: { min: 1, max: 3 },
      heavyPercent1rm: { min: 85, max: 90 },
      stopOnSpeedLoss: true,
      rest: "open",
    },
    unit: null,
    status: "guideline",
    use: "reference",
    sources: ["guia03:4", "acuerdos:4"],
    reason:
      "Referencia de potencia: se distingue la fuerza explosiva pesada de la velocidad con cargas más ligeras, y la serie termina al perder velocidad.",
  },
  "goal.endurance": {
    value: {
      sets: { min: 1, max: 3 },
      reps: { min: 15, max: 20 },
      percent1rmBelow: 60,
      restSec: 60,
    },
    unit: null,
    status: "guideline",
    use: "reference",
    sources: ["guia03:4", "acuerdos:4"],
    reason: "Referencia de resistencia, con un descanso orientativo que los multiarticulares pueden ampliar.",
  },
  "goal.bandsNotCombined": {
    value: true,
    unit: null,
    status: "confirmed",
    use: "enforced",
    sources: ["guia03:4", "acuerdos:4"],
    reason:
      "Los rangos son referencias: no se combinan mecánicamente sus extremos, y un porcentaje solo se usa con una referencia de fuerza pertinente.",
  },
  "load.maxIntensity": {
    value: { percent1rm: { min: 90, max: 100 } },
    unit: "percent_1rm",
    status: "uncalibrated",
    use: "off",
    sources: ["guia03:4", "acuerdos:4"],
    reason: "El 90–100 % queda para pruebas o intensificación específicas.",
    pending: "Validación aparte antes de proponer cargas altas.",
  },

  // ── Nivel y esfuerzo ──
  "level.beginnerWithoutRir": {
    value: true,
    unit: null,
    status: "confirmed",
    use: "enforced",
    sources: ["guia03:4", "acuerdos:4"],
    reason: "El principiante registra sus series sin estimar el RIR: primero el hábito y la técnica, con poco peso de partida.",
  },
  "rir.advancedTarget": {
    value: { min: 1, max: 2 },
    unit: "rir",
    status: "guideline",
    use: "reference",
    sources: ["guia03:4", "acuerdos:4"],
    reason: "El plan avanzado suele proponer un RIR objetivo de 1–2.",
  },
  "rir.programmedZero": {
    value: { variants: [] },
    unit: "rir",
    status: "uncalibrated",
    use: "off",
    sources: ["guia03:4", "acuerdos:4"],
    reason: "El RIR 0 programado se reserva a aislamientos de grupos pequeños elegidos expresamente.",
    pending: "Lista de aislamientos elegida por el entrenador.",
  },
  "techniques.grouped": {
    value: null,
    unit: null,
    status: "uncalibrated",
    use: "off",
    sources: ["guia03:4", "acuerdos:4"],
    reason: "Biseries, triseries y series descendentes solo entran donde sus unidades y descansos estén definidos.",
    pending: "Unidades, descansos y recuento de cada técnica agrupada.",
  },

  // ── Progresión y estimación ──
  "progression.double": {
    value: { range: { min: 8, max: 12 }, raiseAtReps: 12, returnNearReps: 8 },
    unit: "reps",
    status: "guideline",
    use: "reference",
    sources: ["guia03:4", "acuerdos:4"],
    reason:
      "Al llegar a 12 repeticiones dentro del esfuerzo previsto se propone subir un poco para volver cerca de 8. Si otra serie se sale del rango, se adapta solo esa serie.",
  },
  "progression.increment": {
    value: null,
    unit: "kg",
    status: "uncalibrated",
    use: "off",
    sources: ["guia03:4"],
    reason: "El incremento debe ser pequeño y compatible con el esfuerzo y la técnica.",
    pending: "Incremento por variante y material.",
  },
  "estimation.formula": {
    value: { id: "epley_rir@1", reliableRepsToFailure: RELIABLE_REPS_TO_FAILURE },
    unit: null,
    status: "uncalibrated",
    use: "provisional",
    sources: ["guia03:6", "producto"],
    reason:
      "El 1RM estimado usa la fórmula que el producto ya tiene, Epley con el RIR sumado a las repeticiones, y guarda fórmula, versión y serie de origen.",
    pending: "Variante de la fórmula y rango en el que es fiable.",
  },
  "estimation.bulkTargetRirFeeds": {
    value: false,
    unit: null,
    status: "confirmed",
    use: "enforced",
    sources: ["guia03:8", "acuerdos:4"],
    reason:
      "Un RIR copiado del objetivo al confirmar en bloque no es un esfuerzo declarado. No alimenta la estimación del 1RM, una marca ni la calibración: solo cuenta el valor que la persona informa a la vista.",
  },
  "load.roundingStep": {
    value: { stepKg: 2.5, direction: "down" },
    unit: "kg",
    status: "uncalibrated",
    use: "provisional",
    sources: ["guia03:6", "acuerdos:4", "producto"],
    reason: "La carga propuesta se redondea hacia abajo al paso del material. El ejemplo de la guía usa 2,5 kg.",
    pending: "Paso de redondeo por material.",
  },

  // ── Tonelaje y tiempo ──
  "tonnage.definition": {
    value: { formula: "sum_total_kg_times_reps", loadModes: ["total"], reportsCoverage: true },
    unit: "kg",
    status: "confirmed",
    use: "enforced",
    sources: ["acuerdos:4"],
    reason:
      "El tonelaje suma kilos totales conocidos por repeticiones y dice qué series cubre. No suma segundos, autocarga sin peso comparable ni cargas por lado.",
  },
  "tonnage.perSideAndBodyweight": {
    value: null,
    unit: "kg",
    status: "uncalibrated",
    use: "off",
    sources: ["acuerdos:4"],
    reason: "Sumar una carga por lado o una autocarga exige una convención comprobada. Sin ella quedan fuera y se indica la cobertura.",
    pending: "Convención para pasar de carga por lado a total y peso comparable de la autocarga.",
  },
  "time.usefulMinutes": {
    value: { subtractChangingRoom: "once" },
    unit: "minutes",
    status: "confirmed",
    use: "enforced",
    sources: ["guia03:2"],
    reason: "El plan parte del tiempo útil: lo declarado menos el vestuario, restado una sola vez.",
  },
  "duration.model": {
    value: null,
    unit: "minutes",
    status: "uncalibrated",
    use: "off",
    sources: ["guia03:2", "acuerdos:1"],
    reason: "El tiempo estimado debe contar una sola vez el calentamiento, las aproximaciones, los cambios de estación y los descansos.",
    pending: "Constantes iniciales de duración y sesiones mínimas para usar el ritmo real de la persona.",
  },

  // ── Selección y orden ──
  "selection.order": {
    value: { compoundFirst: true, tricepsAfterPush: true, bicepsAfterPull: true },
    unit: null,
    status: "guideline",
    use: "reference",
    sources: ["guia03:3", "acuerdos:4"],
    reason:
      "Primero básicos y multiarticulares; tríceps tras los empujes y bíceps tras los tirones, para proteger el rendimiento prioritario.",
  },
  "selection.priorities": {
    value: [
      "declared_restrictions",
      "available_time",
      "basics_and_priorities",
      "relevant_stimulus",
      "weekly_band",
      "hours_between_stimuli",
      "preferences_and_order",
    ],
    unit: null,
    status: "uncalibrated",
    use: "provisional",
    sources: ["guia03:2", "guia03:3", "acuerdos:1"],
    reason:
      "Cuando no cabe todo hace falta un orden para decidir qué se conserva: con poco tiempo se mantienen los básicos y se propone mover accesorios. Lo que no se cumple se dice.",
    pending: "Validar el orden de prioridades con el entrenador.",
  },

  // ── Revisión del plan ──
  "review.blockWeeks": {
    value: 4,
    unit: "weeks",
    status: "guideline",
    use: "reference",
    sources: ["guia03:7", "acuerdos:4"],
    reason: "El bloque se revisa a las cuatro semanas o cuando la persona lo pide.",
  },
  "review.stagnation": {
    value: { comparableSessions: 3 },
    unit: "sessions",
    status: "uncalibrated",
    use: "off",
    sources: ["guia03:7", "acuerdos:4"],
    reason: "Tres sesiones comparables sin mejora invitan a revisar técnica y esfuerzo. No prescriben una descarga.",
    pending: "Definir qué hace comparables dos sesiones.",
  },
  "review.deload": {
    value: { volumeReductionPercent: { min: 40, max: 50 }, beginner: "reactive", advanced: "planned_review" },
    unit: "percent",
    status: "guideline",
    use: "reference",
    sources: ["guia03:7", "acuerdos:4"],
    reason: "Como punto de partida, la descarga reduce un 40–50 % el volumen de la semana. Es una propuesta y decide la persona.",
  },
  "review.periodization": {
    value: { microcycleWeeks: 1, mesocycleWeeks: { min: 4, max: 6 }, macrocycleWeeks: { min: 12, max: 24 } },
    unit: "weeks",
    status: "guideline",
    use: "reference",
    sources: ["guia03:7", "acuerdos:4"],
    reason: "Horizontes orientativos de planificación. El largo plazo se afina cuando hay respuesta suficiente.",
  },

  // ── Mapa y logros ──
  "map.volumeScale": {
    value: { basis: "current_product_scale", encodesClinicalRisk: false },
    unit: null,
    status: "uncalibrated",
    use: "provisional",
    sources: ["guia03:3", "acuerdos:4", "producto"],
    reason: "Los colores del mapa expresan volumen y deben distinguir, por ejemplo, 5 de 16 series. No diagnostican recuperación.",
    pending: "Cortes y colores acordados con el entrenador.",
  },
  "rewards.scale": {
    value: null,
    unit: null,
    status: "uncalibrated",
    use: "off",
    sources: ["guia03:8"],
    reason: "Los hitos de partida son personales. Niveles, desafíos y recompensas se eligen aparte.",
    pending: "Escala definitiva de niveles y recompensas.",
  },

  // ── Topes de formato ──
  "limits.liveFormat": {
    value: LIVE_LIMITS,
    unit: null,
    status: "confirmed",
    use: "enforced",
    sources: ["acuerdos:5", "producto"],
    reason: "Los topes del formato actual siguen valiendo. Un rechazo se ve: no se trunca ni se pierde el borrador.",
  },
  "limits.secondsPerSet": {
    value: { min: 1, max: 3600, step: 1 },
    unit: "seconds",
    status: "uncalibrated",
    use: "provisional",
    sources: ["acuerdos:5"],
    reason:
      "Una serie por tiempo necesita un tope de formato común al editor y al servidor. Es un límite técnico, no una recomendación de entrenamiento.",
    pending: "Confirmar el tope y el paso de los segundos por serie.",
  },
} as const satisfies Record<string, MethodRule>);

export type RuleKey = keyof typeof RULES;
export const RULE_KEYS = Object.freeze(Object.keys(RULES)) as readonly RuleKey[];

// ───────────────────────────── Aportes por variante ─────────────────────────────

/** Aporte de una variante a cada músculo, en doceavos. Un músculo ausente está **sin clasificar**: no es un 0. */
export type ContributionRow = Readonly<Partial<Record<MuscleId, Twelfths>>>;

const { primary: PRIMARY, secondary: SECONDARY } = RULES["contribution.byVariant"].value;

/**
 * Tabla provisional de aportes (regla `contribution.byVariant`): el grupo principal del catálogo
 * con una serie entera y cada secundario con media. Reproduce el recuento actual del producto y
 * se sustituye por la tabla del entrenador en una versión posterior de las reglas.
 */
export const CONTRIBUTIONS: Readonly<Record<ExerciseId, ContributionRow>> = deepFreeze(
  Object.fromEntries(
    EXERCISES.map((exercise) => [
      exercise.id,
      {
        ...Object.fromEntries(exercise.secondaryGroups.map((group) => [group, SECONDARY])),
        [exercise.primaryGroup]: PRIMARY,
      },
    ]),
  ) as Record<ExerciseId, ContributionRow>,
);
