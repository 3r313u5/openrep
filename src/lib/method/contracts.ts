/**
 * Set2Sweat · contratos compartidos del método (paquete P0).
 *
 * Solo tipos y listas cerradas de valores: aquí no hay fórmulas, validadores, red ni
 * almacenamiento. Los cálculos llegan con Dominio, las rutas con el servidor y el borrador con el
 * cliente. Lo que ya existe se reutiliza sin cambiar su firma: el ámbito del borrador como
 * titular, el `id` del catálogo como variante y las cifras de la serie v1.
 *
 * Reglas que atraviesan el módulo:
 *
 *   C1  `null` = «sin dato» y `0` = «cero explícito», igual que en la sesión v1 (I1). Vale para
 *       kilos, RIR, segundos y minutos de vestuario. Ningún paso convierte uno en otro.
 *   C2  Sesión, cita y operación tienen identificadores distintos por titular. La fecha no
 *       identifica nada: dos sesiones pueden empezar el mismo día.
 *   C3  El RIR son tres datos que no se copian entre sí: objetivo (`target.rir`), visible
 *       confirmado (`done.rir`, con `done.rirSource`) y percepción expresa (`perceived`).
 *   C4  Una serie se mide en repeticiones o en segundos, nunca en las dos. Una serie por tiempo
 *       no lleva repeticiones ni kilos inventados.
 *   C5  El número de una posición no cambia: quitar u omitir nunca renumera.
 */

import type { DraftScope, SetSource, SetValues, StoredSession } from "../live-session.ts";
import type { SessionFailureReason } from "../session-repository.ts";
import type { Equipment, ExerciseId } from "../training-exercises.ts";
import type { RuleKey, RulesVersion } from "./rules.ts";

// ───────────────────────────── Versiones e identidad ─────────────────────────────

/** Versión de estos contratos. Sube cuando cambia la forma de un dato compartido. */
export const METHOD_CONTRACT_VERSION = 1;

export type CatalogVersion = `catalogo@${number}`;
/** Versión del catálogo de variantes de `training-exercises.ts`. Sube si cambia un `id` o sus grupos. */
export const CATALOG_VERSION: CatalogVersion = "catalogo@1";

/** Revisión de un objeto: entero ≥ 1 que sube de uno en uno con cada cambio confirmado. */
export type Rev = number;
/** Instante ISO UTC, como `startedAt` en la sesión v1. */
export type IsoInstant = string;
/** Fecha local `AAAA-MM-DD`. Es un atributo: no identifica una sesión ni una cita. */
export type LocalDate = string;
/** Titular de un dato: `local` (invitado en este navegador) o `u:<id opaco>` (cuenta). */
export type Owner = DraftScope;
/** Variante de ejercicio. Hoy cada ejercicio del catálogo es una variante. */
export type VariantId = ExerciseId;

/**
 * Lo que fija toda operación privada antes de salir. El servidor comprueba el titular contra la
 * sesión autenticada y la revisión dentro de su transacción. El cliente descarta la respuesta si
 * su generación de acceso ya no es esta, también al pasar por A → B → A.
 */
export interface OperationStamp {
  owner: Owner;
  /** Sube en cada entrada, salida o cambio de cuenta de este navegador. */
  accessGeneration: number;
  /** Revisión de partida del objeto que se cambia · `null` si la operación lo crea. */
  baseRev: Rev | null;
}

// ───────────────────────────── Unidad, carga y cifras ─────────────────────────────

export const SET_UNITS = ["reps", "seconds"] as const;
export type SetUnit = (typeof SET_UNITS)[number];

/**
 * Cómo se lee `weightKg`:
 * `total` = kilos totales movidos · `per_side` = kilos de un solo lado · `bodyweight` = autocarga,
 * y `weightKg` es solo el lastre añadido · `unknown` = no consta (series heredadas).
 * Qué modos entran en el tonelaje lo dice la regla `tonnage.definition`.
 */
export const LOAD_MODES = ["total", "per_side", "bodyweight", "unknown"] as const;
export type LoadMode = (typeof LOAD_MODES)[number];

/** Cifras de una serie: las de la sesión v1 (`reps`, `weightKg`, `rir`) más los segundos. */
export interface SetFigures extends SetValues {
  /** Entero ≥ 1 en una serie por tiempo · `null` en una serie por repeticiones (C4). */
  seconds: number | null;
}

/** Objetivo de una posición. Aquí `rir` es el RIR **objetivo**: `null` en el plan de un principiante. */
export interface PositionTarget extends SetFigures {
  /** Segundos de descanso, con las reglas de la sesión v1 · `null` = sin temporizador. */
  restSec: number | null;
}

/**
 * De dónde sale el `rir` de una serie hecha:
 * `visible` = el control de RIR estaba a la vista al tocar y la persona confirmó ese valor ·
 * `bulk_target` = confirmación en bloque: copia del objetivo, rotulada «objetivo confirmado» ·
 * `legacy` = serie heredada: no consta si se veía, así que no sirve para calibrar.
 */
export const RIR_SOURCES = ["visible", "bulk_target", "legacy"] as const;
export type RirSource = (typeof RIR_SOURCES)[number];

/**
 * Percepción expresa del esfuerzo: la respuesta al reto opcional, dada después de guardar la
 * serie. «No lo sé» y omitir son respuestas válidas y no equivalen a RIR 0.
 */
export type RirPerception =
  | { answer: "value"; rir: number; answeredAt: IsoInstant }
  | { answer: "unknown"; answeredAt: IsoInstant }
  | { answer: "skipped"; answeredAt: IsoInstant };

/** Una serie hecha. */
export interface DoneSet extends SetFigures {
  /** Revisión de la serie: 1 al registrarla y una más por cada corrección. */
  rev: Rev;
  /** Cuándo se hizo. Una corrección no lo cambia. */
  completedAt: IsoInstant;
  /** `tap` = registrada una a una · `plan` = confirmada en bloque al cerrar. */
  source: SetSource;
  /** De dónde sale `rir` · `null` si y solo si `rir` es `null` (C1 y C3). */
  rirSource: RirSource | null;
  /**
   * Índice de su fila en `sets` de la sesión v1 del mismo cierre · `null` si la v1 no la
   * representa con fidelidad (serie por tiempo o aproximación).
   */
  v1Index: number | null;
}

// ───────────────────────────── Posiciones de la sesión ─────────────────────────────

export const POSITION_KINDS = ["work", "warmup"] as const;
/** `work` = serie de trabajo · `warmup` = aproximación: fuera del volumen efectivo. */
export type PositionKind = (typeof POSITION_KINDS)[number];

export const POSITION_ORIGINS = ["planned", "extra"] as const;
/** `planned` = prevista al empezar · `extra` = añadida después: se cuenta aparte del cumplimiento. */
export type PositionOrigin = (typeof POSITION_ORIGINS)[number];

export const POSITION_STATES = ["pending", "done", "skipped", "removed"] as const;
/**
 * `skipped` = omitida a propósito: no se rellena al confirmar las pendientes ·
 * `removed` = quitada: se puede recuperar. Ninguna de las dos renumera (C5).
 */
export type PositionState = (typeof POSITION_STATES)[number];

/**
 * Ajuste en edición de una posición pendiente: el texto tal como está en pantalla, aunque esté
 * incompleto («62,»). Hay como mucho uno por posición. Solo vive en el borrador del navegador:
 * en un cierre es siempre `null`.
 */
export type PositionAdjustment = Partial<Record<keyof SetFigures, string>>;

export interface SessionPosition {
  /** Estable y propio de esta sesión. Con `sessionId`, es la clave de la serie. */
  positionId: string;
  /** Número previsto, desde 1. Una extra toma el siguiente libre (C5). */
  ordinal: number;
  kind: PositionKind;
  origin: PositionOrigin;
  /** Hueco del plan del que sale · `null` en una extra o en una sesión libre. */
  slotId: string | null;
  /** Variante prevista al empezar · `null` en una extra. No cambia al sustituir. */
  plannedVariant: VariantId | null;
  /** Variante vigente: la que se va a hacer o la que se hizo de verdad. */
  variant: VariantId;
  unit: SetUnit;
  loadMode: LoadMode;
  target: PositionTarget | null;
  /** Última propuesta mostrada. Aquí `rir` sigue siendo objetivo, no un dato de la persona. */
  proposal: SetFigures | null;
  adjustment: PositionAdjustment | null;
  state: PositionState;
  /** La serie registrada · `null` mientras no esté `done`. Deshacer devuelve estos valores. */
  done: DoneSet | null;
  /** `null` = no se preguntó. */
  perceived: RirPerception | null;
}

// ───────────────────────────── Sesión, cierre, operación y acuse ─────────────────────────────

export interface PlanRef {
  planId: string;
  /** Entero ≥ 1. Una versión aceptada no cambia. */
  version: number;
}

export type SessionOrigin = { kind: "routine"; plan: PlanRef; dayId: string } | { kind: "free" };

/** Lo que se fija al empezar y ya no se recalcula. */
export interface SessionStart {
  sessionId: string;
  owner: Owner;
  /** Cita estable si la sesión responde a una · `null` si no. Una cita admite un solo cierre vigente. */
  appointmentId: string | null;
  startedAt: IsoInstant;
  /** Zona IANA fijada al empezar. */
  startZone: string;
  /** Fecha local de inicio en `startZone`: la fecha de hábito. */
  habitDate: LocalDate;
  origin: SessionOrigin;
  rulesVersion: RulesVersion;
  catalogVersion: CatalogVersion;
  /**
   * `positionId` de las posiciones de trabajo previstas al empezar: el denominador del
   * cumplimiento · `null` en una sesión libre, que no tiene porcentaje.
   */
  plannedAtStart: readonly string[] | null;
}

export const CLOSURE_MODES = ["complete", "partial", "empty"] as const;
/**
 * Lo declara quien cierra y debe coincidir con las posiciones; si no coincide, el cierre no es
 * válido. `empty` = ninguna serie hecha, ni en kilos ni por tiempo: exige confirmación expresa.
 */
export type ClosureMode = (typeof CLOSURE_MODES)[number];

/** Un cierre por sesión, también si está vacío. */
export interface SessionClosure {
  start: SessionStart;
  /** 1 al cerrar; una más por cada corrección o baja. */
  rev: Rev;
  closedAt: IsoInstant;
  mode: ClosureMode;
  /** Motivo voluntario para terminar antes. */
  endReason: string | null;
  positions: readonly SessionPosition[];
  status: StoredSession["status"];
}

/** Corrige cifras de una serie ya cerrada. Solo se añaden: el registro anterior sigue trazable. */
export interface SetCorrection {
  sessionId: string;
  /** En una sesión heredada, `v1:<índice original en sets>`. */
  positionId: string;
  /** Revisión de la serie que la persona tenía delante. */
  baseSetRev: Rev;
  correctedAt: IsoInstant;
  /** Solo las cifras que cambian. No cambia la variante, el número de series ni `completedAt`. */
  changes: Partial<SetFigures>;
}

export type SessionOperation =
  | { kind: "close"; closure: SessionClosure }
  | { kind: "correct"; correction: SetCorrection }
  | { kind: "void"; sessionId: string };

/**
 * La operación exacta que se guarda en el dispositivo, separada del borrador, antes de enviarla.
 * Mismo titular, `operationId` y `contentHash` devuelven el acuse anterior; otro contenido bajo
 * la misma clave es un conflicto.
 */
export interface OperationEnvelope {
  operationId: string;
  stamp: OperationStamp;
  contractVersion: number;
  sessionId: string;
  appointmentId: string | null;
  /** Huella del contenido exacto de `operation`. */
  contentHash: string;
  operation: SessionOperation;
}

/** Acuse mínimo por operación. No lleva medidas ni ningún otro dato de salud. */
export interface OperationReceipt {
  operationId: string;
  owner: Owner;
  sessionId: string;
  appointmentId: string | null;
  kind: SessionOperation["kind"];
  /** Revisión en la que quedó la sesión. */
  rev: Rev;
  contentHash: string;
  recordedAt: IsoInstant;
}

/**
 * Respuesta de «Comprobar ahora», que solo lee. Un acuse encontrado no basta: después se relee el
 * estado vigente, porque una baja posterior prevalece sobre un acuse antiguo.
 */
export type ReceiptLookup = { found: true; receipt: OperationReceipt } | { found: false };

export const PENDING_OPERATION_STATES = [
  "local",
  "queued",
  "uncertain",
  "confirmed",
  "rejected",
  "conflict",
] as const;
/**
 * Estado de una operación guardada en el dispositivo:
 * `local` = invitado: confirmada en su propio almacenamiento, sin cola de servidor ·
 * `queued` = guardada en el dispositivo: todavía no ha salido o su envío sigue en curso ·
 * `uncertain` = el envío terminó sin acuse fiable: recargar, volver a primer plano o recuperar
 * red no la reenvían; solo cabe comprobar y, con ausencia confirmada y garantía contra
 * duplicados vigente, un reintento idéntico por acción ·
 * `confirmed` = acuse coincidente y estado vigente releído · `rejected` y `conflict` conservan
 * la copia.
 */
export type PendingOperationState = (typeof PENDING_OPERATION_STATES)[number];

export const SESSION_READ_STATES = ["method", "legacy", "incomplete"] as const;
/**
 * Cómo llega una sesión al único lector: `method` = con su cierre completo · `legacy` = heredada
 * verificable: se lee como libre y sin objetivos · `incomplete` = a un cierre nuevo le falta
 * parte de su registro: se recupera y no da recuentos; nunca se degrada a sesión libre.
 */
export type SessionReadState = (typeof SESSION_READ_STATES)[number];

/** Motivos de fallo que este contrato añade a los que ya usan los repositorios de sesión. */
export const METHOD_FAILURE_REASONS = ["stale", "appointment_taken", "outdated_client", "uncertain"] as const;
/**
 * `stale` = la revisión de partida ya no es la vigente: se conserva la edición para resolverla ·
 * `appointment_taken` = la cita ya tiene un cierre vigente: el segundo queda como conflicto
 * recuperable · `outdated_client` = el cliente debe actualizarse · `uncertain` = no hubo
 * respuesta fiable: no es un rechazo. De los heredados, `mismatch` sigue siendo «otro titular».
 */
export type MethodFailureReason = SessionFailureReason | (typeof METHOD_FAILURE_REASONS)[number];

// ───────────────────────────── Plan, cita y revisión ─────────────────────────────

export interface PlanSlot {
  /** Propio de su día: la copia de un día estrena identificadores. */
  slotId: string;
  ordinal: number;
  kind: PositionKind;
  variant: VariantId;
  unit: SetUnit;
  loadMode: LoadMode;
  target: PositionTarget;
}

export interface PlanDay {
  dayId: string;
  name: string;
  slots: readonly PlanSlot[];
}

/** Una versión aceptada del plan. Es inmutable: recuperar una anterior crea otra versión. */
export interface PlanVersion {
  plan: PlanRef;
  owner: Owner;
  parentVersion: number | null;
  origin: "manual" | "method";
  rulesVersion: RulesVersion;
  catalogVersion: CatalogVersion;
  /** Revisión del perfil del que salió la propuesta · `null` en un plan manual. */
  profileRev: Rev | null;
  /** Reglas que explican la propuesta. */
  reasons: readonly RuleKey[];
  days: readonly PlanDay[];
  acceptedAt: IsoInstant;
}

/** Entrenamiento programado. Su identidad es `appointmentId`: cambiar la fecha o el plan no la cambia. */
export interface Appointment {
  appointmentId: string;
  owner: Owner;
  rev: Rev;
  plan: PlanRef;
  dayId: string;
  date: LocalDate;
}

export const REVIEW_DECISIONS = ["pending", "accepted", "rejected"] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

export interface ReviewChange {
  changeId: string;
  /** Qué cambiaría, en llano. */
  summary: string;
  reasons: readonly RuleKey[];
  /** Cambios que deben aceptarse antes que este. */
  dependsOn: readonly string[];
  decision: ReviewDecision;
}

/** Propuesta de ajuste del plan. Se acepta por partes y no toca el entrenamiento ya hecho. */
export interface PlanReview {
  reviewId: string;
  owner: Owner;
  rev: Rev;
  /** Versión de partida: si ya no es la vigente, no se activa una mezcla. */
  base: PlanRef;
  changes: readonly ReviewChange[];
}

// ───────────────────────────── Perfil, referencias y medidas ─────────────────────────────

export const METHOD_LEVELS = ["beginner", "advanced"] as const;
export type MethodLevel = (typeof METHOD_LEVELS)[number];

export const DETAIL_LEVELS = ["simple", "detailed"] as const;
/** Detalle visual. Se cambia aparte del nivel y del tema. */
export type DetailLevel = (typeof DETAIL_LEVELS)[number];

export interface TimeBudget {
  /** Minutos totales que la persona reserva. */
  declaredMinutes: number;
  /** Minutos de vestuario incluidos en ese total · 0 = no incluye ninguno · `null` = sin aclarar. */
  changingRoomMinutes: number | null;
}

export interface MethodProfile {
  owner: Owner;
  rev: Rev;
  level: MethodLevel;
  detail: DetailLevel;
  timeBudget: TimeBudget | null;
  /** `null` = sin declarar. */
  equipment: readonly Equipment[] | null;
}

export const REFERENCE_KINDS = ["recent_set", "tested_max"] as const;
export type ReferenceKind = (typeof REFERENCE_KINDS)[number];

/** Serie reciente o máximo probado que orienta la carga. Tiene fecha propia y no suma series. */
export interface StrengthReference {
  referenceId: string;
  owner: Owner;
  rev: Rev;
  kind: ReferenceKind;
  variant: VariantId;
  loadMode: LoadMode;
  date: LocalDate;
  figures: SetFigures;
}

/** 1RM estimado: siempre derivado, con su fórmula, su versión de reglas y su origen. */
export interface OneRepMaxEstimate {
  variant: VariantId;
  valueKg: number;
  /** Identificador de la fórmula, el de la regla `estimation.formula`. */
  formula: string;
  rulesVersion: RulesVersion;
  from: { kind: "set"; sessionId: string; positionId: string } | { kind: "reference"; referenceId: string };
}

export const MEASURE_TYPES = ["body_weight", "waist", "hip", "arm"] as const;
export type MeasureType = (typeof MEASURE_TYPES)[number];

/** Medida personal opcional. Una borrada se retira de los derivados y no se reimporta sola. */
export interface Measure {
  measureId: string;
  owner: Owner;
  rev: Rev;
  type: MeasureType;
  measuredOn: LocalDate;
  value: number;
  unit: "kg" | "cm";
  origin: "manual" | "import";
  status: "active" | "deleted";
}

// ───────────────────────────── Salida de los cálculos de sesión ─────────────────────────────

/** Totales de una sesión efectiva. Los calcula Dominio; aquí solo se fija su forma. */
export interface SessionTotals {
  /** Series de trabajo hechas, por repeticiones o por tiempo. Sin aproximaciones. */
  workSets: number;
  /** Segundos de las series por tiempo · `null` si no hay ninguna. */
  workSeconds: number | null;
  /** Σ kilos × repeticiones de las series que cubre `tonnageCoverage` · `null` si no cubre ninguna. */
  tonnageKg: number | null;
  /** Cuántas series de trabajo entran en el tonelaje, de cuántas hechas. */
  tonnageCoverage: { counted: number; of: number };
  /** Posiciones previstas al empezar que tienen serie, sobre las previstas · `null` en sesión libre. */
  compliance: { done: number; planned: number } | null;
  /** Series de trabajo de posiciones `extra`. */
  extras: number;
}
