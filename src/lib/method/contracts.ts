/**
 * Set2Sweat · contratos compartidos del método (paquete P0).
 *
 * Solo tipos y listas cerradas de valores: aquí no hay fórmulas, validadores, huellas, red ni
 * almacenamiento. Los cálculos llegan con Dominio, las rutas con el servidor y el borrador con el
 * cliente. Lo que ya existe se reutiliza sin cambiar su firma: el ámbito del borrador como
 * titular, el `id` del catálogo como variante y las cifras de la serie v1.
 *
 * El transporte (orden, acuse, consulta, lecturas y códigos) es el del acuerdo de API del método
 * entre servidor y cliente. Este archivo es su única definición en TypeScript.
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
 *   C6  El titular nunca viaja en un cuerpo de red: sale del acceso verificado. Ningún dato que
 *       se envía lleva `owner`. Solo la copia local de una operación lo guarda.
 *   C7  Una revisión existente es un entero ≥ 1. `0` significa «todavía no existe» (un alta), que
 *       no es lo mismo que `null` («sin dato»).
 *   C8  La lectura vigente manda. Un acuse confirma una operación, no el estado actual: después
 *       se lee el recurso, que puede estar anulado. La revisión más reciente conocida de un
 *       recurso nunca retrocede.
 */

import type { DraftScope, SetSource, SetValues, StoredSession } from "../live-session.ts";
import type { SessionFailureReason } from "../session-repository.ts";
import type { Equipment, ExerciseId } from "../training-exercises.ts";
import type { MuscleId } from "../training-model.ts";
import type { RuleKey, RulesVersion } from "./rules.ts";

// ───────────────────────────── Versiones e identidad ─────────────────────────────

/**
 * Versión de estos contratos. Sube solo con un cambio incompatible: cuando un dato que era válido
 * deja de serlo o pasa a significar otra cosa. Añadir un campo opcional o un tipo nuevo no la
 * sube. No es el número de protocolo que el cliente envía en la cabecera ni `minClient`: esos los
 * fija la API.
 */
export const METHOD_CONTRACT_VERSION = 3;

export type CatalogVersion = `catalogo@${number}`;
/** Versión del catálogo de variantes de `training-exercises.ts`. Sube si cambia un `id` o sus grupos. */
export const CATALOG_VERSION: CatalogVersion = "catalogo@1";

/** Revisión de un recurso que existe: entero ≥ 1 que sube con cada cambio confirmado (C7). */
export type Rev = number;
/** Revisión de un recurso que todavía no existe: la de partida de un alta y la de una lectura vacía. */
export const NEW_RESOURCE_REV = 0;
/** Revisión remota observada antes de escribir: `NEW_RESOURCE_REV` en un alta o una `Rev` existente. */
export type BaseRev = number;
/** Instante ISO UTC, como `startedAt` en la sesión v1. */
export type IsoInstant = string;
/** Fecha local `AAAA-MM-DD`. Es un atributo: no identifica una sesión ni una cita. */
export type LocalDate = string;
/** Titular de un dato: `local` (invitado en este navegador) o `u:<id opaco>` (cuenta). */
export type Owner = DraftScope;
/** Variante de ejercicio. Hoy cada ejercicio del catálogo es una variante. */
export type VariantId = ExerciseId;

// ───────────────────────────── Unidad, carga y cifras ─────────────────────────────

export const SET_UNITS = ["reps", "seconds"] as const;
export type SetUnit = (typeof SET_UNITS)[number];

/**
 * Cómo se lee `weightKg`:
 * `total` = kilos totales movidos · `per_side` = kilos de un solo lado · `bodyweight` = autocarga,
 * y `weightKg` es solo el lastre añadido · `unknown` = no consta y no se puede deducir.
 * Un modo documentado se conserva: `unknown` solo se usa cuando falta, y nunca sustituye a uno
 * conocido. Qué modos entran en el tonelaje lo dice la regla `tonnage.definition`.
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
 * `visible` = la persona informó ese valor en el control que tenía a la vista. El control empieza
 * en «Sin dato»: registrar sin tocarlo guarda `null`, que no es RIR 0 ·
 * `bulk_target` = confirmación en bloque: copia del objetivo, rotulada «objetivo confirmado». No
 * es un esfuerzo declarado (regla `estimation.bulkTargetRirFeeds`) ·
 * `legacy` = serie heredada: no consta si se veía, así que no sirve para calibrar.
 */
export const RIR_SOURCES = ["visible", "bulk_target", "legacy"] as const;
export type RirSource = (typeof RIR_SOURCES)[number];

export const RIR_PERCEPTION_ANSWERS = ["value", "at_least", "unknown", "skipped"] as const;
/**
 * Percepción expresa del esfuerzo: la respuesta al reto opcional, dada después de guardar la
 * serie. `value` = un RIR exacto · `at_least` = «4 o más»: un mínimo, que no es un 4 exacto ·
 * `unknown` = «No lo sé» · `skipped` = se preguntó y se omitió, también al seguir sin responder.
 * Ninguna equivale a RIR 0. Si no se preguntó, la posición lleva `perceived: null`.
 */
export type RirPerception =
  | { answer: "value"; rir: number; answeredAt: IsoInstant }
  | { answer: "at_least"; rir: number; answeredAt: IsoInstant }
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
   * Índice original de su fila en `sets` de la sesión v1 del mismo cierre · `null` si la v1 no la
   * representa con fidelidad (serie por tiempo o aproximación). Es el índice con el que se guardó
   * la fila: ninguna corrección lo cambia ni lo reutiliza.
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
 * Identificador de una posición en una sesión heredada: `v1:` y el índice original de la serie en
 * `sets`, el mismo de `DoneSet.v1Index`. No depende del orden en pantalla ni de otras series.
 */
export type LegacyPositionId = `v1:${number}`;

/**
 * Ajuste en edición de una posición pendiente: el texto tal como está en pantalla, aunque esté
 * incompleto («62,»). Hay como mucho uno por posición. Solo vive en el borrador del navegador:
 * en un cierre es siempre `null`.
 */
export type PositionAdjustment = Partial<Record<keyof SetFigures, string>>;

export interface SessionPosition {
  /** Estable y propio de esta sesión. En una sesión heredada es un `LegacyPositionId`. */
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

// ───────────────────────────── Sesión, cierre y corrección ─────────────────────────────

export interface PlanRef {
  planId: string;
  /** Entero ≥ 1. Una versión aceptada no cambia. */
  version: number;
}

export type SessionOrigin = { kind: "routine"; plan: PlanRef; dayId: string } | { kind: "free" };

/** Lo que se fija al empezar y ya no se recalcula. No lleva titular (C6). */
export interface SessionStart {
  sessionId: string;
  /**
   * Cita estable si la sesión responde a una · `null` si no. Una cita admite un solo cierre
   * vigente por titular, y sigue reservada aunque cambien el plan o la fecha en pantalla.
   */
  occurrenceId: string | null;
  startedAt: IsoInstant;
  /** Zona IANA fijada al empezar. */
  startZone: string;
  /** Fecha local de inicio en `startZone`: la fecha de hábito. */
  habitDate: LocalDate;
  origin: SessionOrigin;
  /** Tabla de reglas con la que se hizo · `null` en una sesión heredada, anterior a toda tabla. */
  rulesVersion: RulesVersion | null;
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

/**
 * El contenido congelado de un cierre. Hay uno por sesión, también si está vacío. Su revisión y
 * su estado no van dentro: son del recurso y llegan con la lectura (`SessionRead`).
 */
export interface SessionClosure {
  start: SessionStart;
  closedAt: IsoInstant;
  mode: ClosureMode;
  /** Motivo voluntario para terminar antes. */
  endReason: string | null;
  positions: readonly SessionPosition[];
}

/** Corrige cifras de una serie ya cerrada. Solo se añaden: el registro anterior sigue trazable. */
export interface SetCorrection {
  sessionId: string;
  /** La posición original. En una sesión heredada, su `LegacyPositionId`. */
  positionId: string;
  /** Revisión de la serie que la persona tenía delante. */
  baseSetRev: Rev;
  correctedAt: IsoInstant;
  /** Solo las cifras que cambian. No cambia la variante, el número de series ni `completedAt`. */
  changes: Partial<SetFigures>;
}

// ───────────────────────────── Estado del recurso, procedencia y lecturas ─────────────────────────────

export const SESSION_STATES = ["completed", "voided", "incomplete"] as const;
/**
 * Estado vigente de una sesión como recurso: los dos de la sesión v1 y `incomplete`, cuando a un
 * cierre nuevo le falta parte de su registro. Una sesión incompleta se recupera: no da cifras y
 * nunca se degrada a sesión libre.
 */
export type SessionState = StoredSession["status"] | (typeof SESSION_STATES)[number];

export const DATA_PROVENANCES = ["method", "legacy"] as const;
/**
 * De dónde sale el dato de una sesión, que no es su estado: `method` = de un cierre del método ·
 * `legacy` = heredada verificable, que se lee como sesión libre y sin objetivos.
 */
export type DataProvenance = (typeof DATA_PROVENANCES)[number];

/** Una sesión vigente lista para calcular. */
export interface EffectiveSession {
  provenance: DataProvenance;
  /** El cierre con sus correcciones ya aplicadas. */
  closure: SessionClosure;
}

/** Dónde está una sesión: su revisión más reciente y su estado en el momento de la consulta. */
export interface SessionPointer {
  sessionId: string;
  rev: Rev;
  state: SessionState;
}

/**
 * Lectura puntual de una sesión. Solo `completed` trae datos que se pueden sumar. Quien la recibe
 * la descarta si su `rev` es menor que la más reciente que ya conoce de esa sesión (C8).
 */
export type SessionRead =
  | { sessionId: string; rev: Rev; state: "completed"; data: EffectiveSession }
  | { sessionId: string; rev: Rev; state: Exclude<SessionState, "completed">; data: null };

/**
 * Lectura de un recurso individual (perfil, entrevista, plan, borrador, referencia o medida).
 * Tres casos que no se confunden: vivo, con sus datos · todavía sin crear, con
 * `rev: NEW_RESOURCE_REV` · borrado, con `deleted: true` y sin datos. De un recurso borrado no se
 * devuelve ni se conserva ninguna cifra.
 */
export type ResourceRead<Data> =
  | { rev: Rev; data: Data; deleted?: false }
  | { rev: typeof NEW_RESOURCE_REV; data: null; deleted?: false }
  | { rev: Rev; data: null; deleted: true };

// ───────────────────────────── Plan, cita y propuesta ─────────────────────────────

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

export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;
/** Día de la semana: 1 = lunes … 7 = domingo. */
export type Weekday = (typeof WEEKDAYS)[number];

export interface PlanDay {
  dayId: string;
  name: string;
  /**
   * Día de la semana fijado para este día del plan · `null` = flexible: no tiene día fijo y su
   * fecha es solo una sugerencia · ausente = sin especificar. Si falta en un borrador anterior a
   * este campo, se conserva el que acredite la versión vigente para el mismo `dayId`, y en un día
   * nuevo queda sin especificar. El día se reconoce por `dayId`: reordenar no cambia cuál es.
   */
  weekday?: Weekday | null;
  slots: readonly PlanSlot[];
}

/** Lo que comparten un borrador de plan y una versión aceptada. */
export interface PlanContent {
  origin: "manual" | "method";
  rulesVersion: RulesVersion;
  catalogVersion: CatalogVersion;
  /** Revisión del perfil del que salió la propuesta · `null` en un plan manual, que no sale de ninguno. */
  profileRev: Rev | null;
  /**
   * Presupuesto de tiempo propio de este borrador o de esta versión · ausente o `null` = el plan no
   * trae referencia de tiempo propia. Cambiarlo es un cambio expreso del plan, que se acepta o se
   * rechaza aparte de los demás. En una propuesta, que falte no pide borrar la duración vigente, y
   * ningún cambio del plan toca la preferencia del perfil. El vestuario se descuenta una sola vez.
   */
  timeBudget?: TimeBudget | null;
  /**
   * Objetivo de sesiones por semana que la persona acepta: un entero de 1 a 7 · `null` = no se ha
   * fijado objetivo semanal · ausente = sin especificar, con el mismo trato que `weekday` en un
   * borrador anterior a este campo. Nunca se deduce de cuántos días tiene el plan: con un solo día
   * flexible, 1 es una sesión semanal y `null` es repetir la rutina sin cuota semanal.
   *
   * Junto con `weekday` es el calendario del plan: viaja con el borrador y con la versión
   * aceptada, se conserva aunque cambie la entrevista y solo cambia el dato que la persona acepta
   * de forma expresa, nunca de paso al aplicar otro ajuste.
   */
  weeklyFrequency?: number | null;
  /** Reglas que explican la propuesta. */
  reasons: readonly RuleKey[];
  days: readonly PlanDay[];
}

/** Borrador de plan. Tiene revisión propia y guardarlo no cambia el plan vigente. */
export interface PlanDraft extends PlanContent {
  planId: string;
  /** Versión aceptada de la que parte · 0 si el plan aún no tiene ninguna. */
  baseVersion: number;
}

/** Una versión aceptada del plan. Es inmutable: recuperar una anterior crea otra versión. */
export interface PlanVersion extends PlanContent {
  plan: PlanRef;
  /** Versión de la que desciende · 0 en la primera. */
  parentVersion: number;
  acceptedAt: IsoInstant;
}

/**
 * Aceptar el borrador o restaurar una versión anterior. Las dos crean una versión inmutable y
 * mueven el plan vigente a la vez. `baseVersion` es la versión vigente que la persona tenía
 * delante (0 si no había): si ya no lo es, no se activa una mezcla.
 *
 * `renewBlock: true` pide, en la misma aceptación, un bloque nuevo de citas con identificadores
 * nuevos, y solo se envía tras una confirmación expresa. Ausente mantiene el bloque vigente. No
 * existe `false`: no renovar es no enviarlo. Una restauración nunca renueva. La primera aceptación
 * de un plan crea su bloque por sí misma y tampoco lo admite. Renovar no tiene otra acción ni otra
 * ruta, y cambiar solo el indicador bajo el mismo `opId` es otro contenido: un conflicto.
 */
export type PlanAcceptance =
  | { action: "accept"; baseVersion: number; draftRev: Rev; renewBlock?: true }
  | { action: "restore"; baseVersion: number; restoreVersion: number; renewBlock?: never };

/**
 * Cita: una ocasión programada estable. Su identidad es `occurrenceId`: editar el plan o cambiar
 * la fecha no la cambia.
 */
export interface Occurrence {
  occurrenceId: string;
  plan: PlanRef;
  dayId: string;
  date: LocalDate;
}

export const OCCURRENCE_STATUSES = ["available", "completed", "voided", "incomplete"] as const;
/**
 * Situación de una cita en la agenda. Solo `available` permite empezarla ·
 * `completed` = la consumió un cierre vigente, también uno con cero series ·
 * `voided` = su sesión se anuló: ese trabajo no cuenta, y la cita ni se reabre ni admite otro
 * cierre ·
 * `incomplete` = a su cierre le falta parte del registro: se recupera, no se empieza de nuevo.
 */
export type OccurrenceStatus = (typeof OCCURRENCE_STATUSES)[number];

/** La situación de una cita, unida a ella por su identidad: nunca por su posición ni por su fecha. */
export interface OccurrenceState {
  occurrenceId: string;
  status: OccurrenceStatus;
}

/**
 * Agenda del bloque vigente de un plan. No repite lo que ya fija la versión: la frecuencia y el
 * día de la semana se leen en el plan.
 */
export interface PlanAgenda {
  /**
   * Fecha civil local desde la que se cuenta el bloque. Revisar o restaurar el plan dentro del
   * mismo bloque la conserva; solo un bloque nuevo estrena otra.
   */
  anchorDate: LocalDate;
  /** Una entrada, y solo una, por cada cita de la misma lectura. Su orden no significa nada. */
  states: readonly OccurrenceState[];
}

/**
 * Lectura del plan vigente: el plan, sus citas y su agenda, los tres de una misma lectura. Sin
 * plan no hay citas ni agenda. Es la única lectura con agenda: las demás siguen en `ResourceRead`.
 * Si algo no cuadra (falta la agenda, a una cita le falta su estado o lo tiene repetido, o la
 * lectura es anterior a un cambio ya conocido), no se interpreta: se vuelve a leer.
 */
export type CurrentPlanRead =
  | { rev: Rev; data: PlanVersion; occurrences: readonly Occurrence[]; agenda: PlanAgenda }
  | { rev: typeof NEW_RESOURCE_REV; data: null; occurrences: readonly []; agenda: null };

export const PROPOSAL_DECISIONS = ["pending", "accepted", "rejected"] as const;
export type ProposalDecision = (typeof PROPOSAL_DECISIONS)[number];

export interface ProposalChange {
  changeId: string;
  /** Qué cambiaría, en llano. */
  summary: string;
  reasons: readonly RuleKey[];
  /** Cambios que deben aceptarse antes que este. */
  dependsOn: readonly string[];
  decision: ProposalDecision;
}

/**
 * Propuesta de ajuste del plan. Se acepta por partes y no toca el entrenamiento ya hecho. Sus
 * cambios son la diferencia entre la versión de partida y una revisión concreta del borrador.
 */
export interface PlanProposal {
  proposalId: string;
  /** Versión de partida: si ya no es la vigente, no se activa una mezcla. */
  base: PlanRef;
  /**
   * Revisión exacta, ya guardada, del borrador que se propone. Si el borrador guardado ya no está
   * en esa revisión, la propuesta no se aplica, ni entera ni en parte, y no pisa el borrador.
   */
  draftRev: Rev;
  changes: readonly ProposalChange[];
}

/**
 * Las decisiones sobre una propuesta, que se validan juntas. Las rechazadas se conservan y, si
 * nada cambia, el plan vigente no se mueve.
 */
export interface ProposalDecisions {
  proposalId: string;
  /** La versión de plan de la que partió la propuesta. */
  base: PlanRef;
  decisions: readonly { changeId: string; decision: Exclude<ProposalDecision, "pending"> }[];
}

// ───────────────────────────── Perfil y entrevista ─────────────────────────────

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

/** Perfil editable. No lleva titular, rol ni cuota (C6). */
export interface MethodProfile {
  level: MethodLevel;
  detail: DetailLevel;
  timeBudget: TimeBudget | null;
  /** `null` = sin declarar. */
  equipment: readonly Equipment[] | null;
}

/**
 * Pasos de la entrevista, en su orden: una pregunta por paso y el nivel primero. `priorities`,
 * `preferences` y `references` solo se preguntan si cambian el plan.
 */
export const INTERVIEW_STEPS = [
  "level",
  "goals",
  "priorities",
  "equipment",
  "preferences",
  "avoid",
  "references",
  "schedule",
  "time",
] as const;
export type InterviewStep = (typeof INTERVIEW_STEPS)[number];

export const INTERVIEW_GOALS = ["habit", "hypertrophy", "strength"] as const;
/** Recuperar el hábito, ganar músculo o ganar fuerza. Se pueden combinar. */
export type InterviewGoal = (typeof INTERVIEW_GOALS)[number];

export const SCHEDULE_KINDS = ["fixed_days", "variable_shifts", "when_possible"] as const;
export type ScheduleKind = (typeof SCHEDULE_KINDS)[number];

/** Disponibilidad: días fijos, turnos variables o entrenar cuando se pueda. */
export type InterviewSchedule =
  | { kind: "fixed_days"; /** 1 = lunes … 7 = domingo. */ weekdays: readonly number[] }
  | { kind: Exclude<ScheduleKind, "fixed_days">; /** `null` = sin aclarar. */ sessionsPerWeek: number | null };

/** Lo que responde cada paso. */
export interface InterviewValues {
  level: MethodLevel;
  goals: readonly InterviewGoal[];
  /** Prioridad de zona o de movimiento. */
  priorities: { muscles: readonly MuscleId[]; variants: readonly VariantId[] };
  equipment: readonly Equipment[];
  preferences: readonly VariantId[];
  /** Movimientos que evitar: una restricción declarada, sin cribado ni reglas de salud. */
  avoid: readonly VariantId[];
  /** `referenceId` de las series recientes que aporta un perfil avanzado. No suman series. */
  references: readonly string[];
  schedule: InterviewSchedule;
  time: TimeBudget;
}

export const INTERVIEW_ANSWER_STATES = ["answered", "unknown", "skipped", "invalidated"] as const;
export type InterviewAnswerState = (typeof INTERVIEW_ANSWER_STATES)[number];

/**
 * Una respuesta y su estado: `answered` = respondida, y un cero respondido es un dato ·
 * `unknown` = «No lo sé» · `skipped` = omitida a propósito · `invalidated` = otro cambio la
 * invalidó: conserva lo que había para nombrarla antes de repetirla, y no alimenta el plan.
 * Un paso todavía sin preguntar no tiene entrada en `answers`. Ningún estado equivale a otro.
 */
export type InterviewAnswer<Value> =
  | { state: "answered"; value: Value }
  | { state: "unknown" }
  | { state: "skipped" }
  | { state: "invalidated"; value: Value | null };

export type InterviewAnswers = { readonly [Step in InterviewStep]?: InterviewAnswer<InterviewValues[Step]> };

/** La entrevista de una persona: dónde va y qué ha respondido. Atrás conserva lo respondido. */
export interface Interview {
  /** Paso en el que se reabre · `done` = terminada: toca ver la propuesta. */
  step: InterviewStep | "done";
  answers: InterviewAnswers;
}

// ───────────────────────────── Referencias y medidas ─────────────────────────────

export const REFERENCE_KINDS = ["recent_set", "tested_max"] as const;
export type ReferenceKind = (typeof REFERENCE_KINDS)[number];

/** Serie reciente o máximo probado que orienta la carga. Tiene fecha propia y no suma series. */
export interface StrengthReference {
  referenceId: string;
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

/**
 * Medida personal opcional, mientras existe. Una medida borrada no tiene este objeto: su lectura
 * es `{ rev, data: null, deleted: true }`. Su cifra no se exige ni se conserva en ninguna copia,
 * se retira de los derivados y no se reimporta sola.
 */
export interface Measure {
  measureId: string;
  type: MeasureType;
  measuredOn: LocalDate;
  value: number;
  unit: "kg" | "cm";
  origin: "manual" | "import";
}

// ───────────────────────────── Transporte: orden, acuse y consulta ─────────────────────────────

/**
 * Las escrituras del método: verbo y plantilla de ruta, separados por un espacio. Las rutas
 * cuelgan de `/api/v2`. Es también la clase (`kind`) que figura en el acuse.
 */
export const OPERATION_KINDS = [
  "PUT /profile",
  "PUT /interview",
  "PUT /plans/{planId}/draft",
  "POST /plans/{planId}/versions",
  "POST /plans/{planId}/proposals",
  "POST /plans/{planId}/decisions",
  "POST /closures",
  "POST /sessions/{sessionId}/corrections",
  "POST /sessions/{sessionId}/void",
  "PUT /references/{id}",
  "DELETE /references/{id}",
  "PUT /measures/{id}",
  "DELETE /measures/{id}",
] as const;
export type OperationKind = (typeof OPERATION_KINDS)[number];

/** Lo que viaja en `data` con cada escritura. Anular y borrar llevan `null`. Nada lleva titular (C6). */
export interface OperationData extends Record<OperationKind, unknown> {
  "PUT /profile": MethodProfile;
  "PUT /interview": Interview;
  "PUT /plans/{planId}/draft": PlanDraft;
  "POST /plans/{planId}/versions": PlanAcceptance;
  "POST /plans/{planId}/proposals": PlanProposal;
  "POST /plans/{planId}/decisions": ProposalDecisions;
  "POST /closures": SessionClosure;
  "POST /sessions/{sessionId}/corrections": SetCorrection;
  "POST /sessions/{sessionId}/void": null;
  "PUT /references/{id}": StrengthReference;
  "DELETE /references/{id}": null;
  "PUT /measures/{id}": Measure;
  "DELETE /measures/{id}": null;
}

/** El verbo de una clase de operación: su primera palabra. */
export type OperationVerb<Kind extends OperationKind = OperationKind> = Kind extends `${infer Verb} ${string}`
  ? Verb
  : never;

/** `resourceId` de los recursos únicos por titular: el perfil y la entrevista. */
export const SELF_RESOURCE_ID = "self";

/**
 * La orden: el cuerpo JSON exacto de una escritura. No lleva titular (C6).
 * `baseRev` es la revisión remota observada, que no es la del borrador local, la versión del plan
 * ni el protocolo. Repetir una orden conserva sus bytes.
 */
export interface OperationCommand<Kind extends OperationKind = OperationKind> {
  /** Identificador opaco de la intención: único por titular y estable al repetir. */
  opId: string;
  baseRev: BaseRev;
  /** Ámbito de deduplicación con el que se congeló. Un envío incierto nunca lo cambia. */
  dedupScope: string;
  /** 128 bits aleatorios en hexadecimal, uno por operación. No se guarda en el acuse. */
  nonce: string;
  data: OperationData[Kind];
  /** Solo en una importación del método: de dónde viene el dato, con identificadores opacos. */
  source?: { originId: string; sourceId: string };
}

/**
 * Acuse: confirma una operación, no el estado vigente (C8). Es inmutable por titular y no lleva
 * cuerpos, cifras de entrenamiento, medidas ni credenciales.
 */
export interface OperationReceipt {
  opId: string;
  kind: OperationKind;
  /** Sesión, plan, propuesta, referencia o medida · `SELF_RESOURCE_ID` en perfil y entrevista. */
  resourceId: string;
  /** Revisión en la que quedó el recurso al confirmar esta operación. Puede haber avanzado después. */
  appliedRev: Rev;
  /** SHA-256 en hexadecimal del verbo, la ruta desde `/api` y el cuerpo exacto, separados por saltos de línea. */
  fingerprint: string;
}

export const OPERATION_OUTCOMES = ["created", "existing"] as const;
/** Respuesta a una escritura aceptada: `created` = acuse nuevo · `existing` = el original, que por sí solo no suma trabajo. */
export interface OperationResult {
  outcome: (typeof OPERATION_OUTCOMES)[number];
  receipt: OperationReceipt;
}

export const LOOKUP_STATUSES = ["recorded", "absent", "unknown"] as const;
export type LookupStatus = (typeof LOOKUP_STATUSES)[number];

interface LookupCommon {
  opId: string;
  /** Ámbito de deduplicación vigente · `null` = sin cobertura: no se puede repetir. */
  dedupScope: string | null;
  /** Solo en la consulta de un cierre: dónde está hoy su sesión · `null` si no consta. */
  current?: SessionPointer | null;
}

/**
 * Respuesta de «Comprobar ahora», que solo lee:
 * `recorded` = hay acuse: se compara y después se lee el recurso vigente ·
 * `absent` = una consulta completa acredita que no hay acuse. `retryAllowed` permite un reintento
 * manual idéntico solo con el mismo ámbito no nulo, el titular verificado y la escritura
 * habilitada ·
 * `unknown` = sin conclusión: el pendiente se conserva y no se repite.
 * Una consulta fallida o ilegible tampoco permite repetir.
 */
export type ReceiptLookup =
  | (LookupCommon & { status: "recorded"; receipt: OperationReceipt; retryAllowed: false })
  | (LookupCommon & { status: "absent"; receipt: null; retryAllowed: boolean })
  | (LookupCommon & { status: "unknown"; receipt: null; retryAllowed: false });

/**
 * Capacidades del método para un titular verificado. Un campo ausente no concede nada.
 * `methodReadable` sin `methodEnabled` permite consultar el estado y los acuses, y no reactiva
 * ninguna escritura.
 */
export interface MethodCapabilities {
  minClient: number;
  methodReadable?: boolean;
  methodEnabled?: boolean;
  dedupScope?: string | null;
}

/**
 * Códigos de error de la API del método, con el nombre que da el servidor. No tienen alias: quien
 * los recibe los usa tal cual.
 */
export const METHOD_API_ERROR_CODES = [
  "invalid",
  "client_outdated",
  "session_mismatch",
  "operation_conflict",
  "revision_conflict",
  "session_conflict",
  "occurrence_conflict",
  "dedup_unavailable",
  "resource_deleted",
  "cursor_stale",
  "import_conflict",
] as const;
export type MethodApiErrorCode = (typeof METHOD_API_ERROR_CODES)[number];

// ───────────────────────────── Copia local de una operación ─────────────────────────────

/**
 * La operación tal como se guarda en el dispositivo, separada del borrador, antes de enviarla: la
 * orden congelada más lo que solo existe en local. Mismo titular, `opId` y huella devuelven el
 * acuse original; otro contenido bajo la misma clave es un conflicto.
 */
export interface OperationEnvelope<Kind extends OperationKind = OperationKind> {
  /** Titular verificado al congelar. Solo local: en la red sale del acceso, nunca del cuerpo (C6). */
  owner: Owner;
  /** Generación de acceso de este navegador al congelar. Una respuesta de otra generación se descarta, también en A → B → A. */
  accessGeneration: number;
  /** Versión de estos contratos con la que se guardó. */
  contractVersion: number;
  kind: Kind;
  verb: OperationVerb<Kind>;
  /** Ruta concreta desde `/api`, sin host ni consulta. */
  path: string;
  /** Bytes UTF-8 exactos del JSON de `command`: lo que se envía y lo que se repite. Mandan sobre `command`. */
  body: string;
  /** Huella de `verb`, `path` y `body`, la que debe traer el acuse. */
  fingerprint: string;
  /** El destino que debe traer el acuse. */
  resourceId: string;
  command: OperationCommand<Kind>;
}

/** Una operación guardada de cualquier clase, discriminada por `kind`. */
export type AnyOperationEnvelope = { [Kind in OperationKind]: OperationEnvelope<Kind> }[OperationKind];

export const PENDING_OPERATION_STATES = [
  "local",
  "queued",
  "uncertain",
  "acknowledged",
  "confirmed",
  "rejected",
  "conflict",
] as const;
/**
 * Estado de una operación guardada en el dispositivo. Cada una se resuelve por separado y nunca
 * cambia otro borrador:
 * `local` = invitado: confirmada en su propio almacenamiento, sin cola de servidor ·
 * `queued` = guardada: todavía no ha salido o su envío sigue en curso ·
 * `uncertain` = el envío terminó sin acuse fiable. Recargar, volver a primer plano o recuperar
 * red no la reenvían: solo cabe consultar ·
 * `acknowledged` = el acuse coincide, pero la lectura vigente aún no alcanza la revisión más
 * reciente conocida o llega incompleta. Se protege la copia, no se suma nada y solo cabe volver a
 * leer ·
 * `confirmed` = acuse coincidente y lectura vigente alcanzada. Es compatible con que la sesión
 * esté hoy anulada: entonces el pendiente queda resuelto y no suma ·
 * `rejected` = rechazo definitivo sin escritura. Se conserva la copia, y cambiar el contenido
 * exige otra operación ·
 * `conflict` = se conservan las dos versiones para compararlas.
 */
export type PendingOperationState = (typeof PENDING_OPERATION_STATES)[number];

/**
 * Causas de interfaz que no son un código de la API. `uncertain` = no hubo respuesta fiable: no
 * es un rechazo.
 */
export const METHOD_INTERFACE_CAUSES = ["uncertain"] as const;
/**
 * Causa de un fallo tal como la trata la interfaz: las que ya usan los repositorios de sesión y
 * las propias del método. El código de la API, si lo hay, viaja aparte y sin renombrar.
 */
export type MethodFailureReason = SessionFailureReason | (typeof METHOD_INTERFACE_CAUSES)[number];

// ───────────────────────────── Salida de los cálculos de sesión ─────────────────────────────

/**
 * Totales de una sesión efectiva. Los calcula Dominio; aquí solo se fija su forma.
 * Un recuento vacío que se conoce es `0`. `null` queda para lo que no se puede saber o no
 * aplica: el denominador de una sesión libre y una métrica sin datos comparables.
 */
export interface SessionTotals {
  /** Series de trabajo hechas, por repeticiones o por tiempo. Sin aproximaciones. */
  workSets: number;
  /** Segundos de las series por tiempo · 0 si no hay ninguna. */
  workSeconds: number;
  /**
   * Σ kilos × repeticiones de las series que cubre `tonnageCoverage`. 0 kg es un resultado
   * válido · `null` solo si hay series de trabajo y ninguna tiene una carga comparable.
   */
  tonnageKg: number | null;
  /** Cuántas series de trabajo entran en el tonelaje, de cuántas hechas. */
  tonnageCoverage: { counted: number; of: number };
  /** Posiciones previstas al empezar que tienen serie, sobre las previstas · `null` en sesión libre. */
  compliance: { done: number; planned: number } | null;
  /** Series de trabajo de posiciones `extra`. */
  extras: number;
}
