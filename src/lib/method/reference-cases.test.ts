/**
 * Set2Sweat · casos de referencia del método (paquete P0).
 *
 * Cada caso fija una entrada y la salida exacta que se espera. Este archivo es a la vez los datos
 * (`REFERENCE_CASES`, exportados para Dominio, el cliente y el servidor) y su prueba, y separa
 * cuatro cosas distintas:
 *
 *   A · Lógica ejecutable hoy     una función que el producto ya tiene da la salida del caso.
 *   B · Coherencia de contratos   la tabla de reglas, las listas cerradas y los ejemplos de
 *                                 transporte cumplen sus invariantes.
 *   C · Coherencia de los casos   las cifras y los pasos de cada caso cuadran entre sí. Las
 *                                 ayudas de contraste de esta prueba NO son la lógica de Dominio
 *                                 ni el controlador del cliente.
 *   D · Pendiente                 `test.todo`: la salida esperada existe y la función aún no. Dice
 *                                 si la debe Dominio, el cliente o el servidor.
 *
 * Un caso solo figura como ejecutado si esta prueba lo ejecuta con una función del producto.
 * Todos los datos son ficticios, también las huellas: P0 no calcula huellas. Quien importe este
 * archivo desde otra prueba registra también estas comprobaciones en su proceso; por eso van
 * agrupadas bajo «P0 ·».
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, test } from "node:test";
import { isDeepStrictEqual } from "node:util";

import {
  LIVE_LIMITS,
  addExercise,
  completeAsPlanned,
  freezeDraft,
  parseSetValues,
  pendingPlannedSets,
  recordSet,
  startDraft,
} from "../live-session.ts";
import type { LiveDraft, LiveResult, SetSource } from "../live-session.ts";
import type { SessionFailureReason } from "../session-repository.ts";
import { EXERCISES, estimateOneRepMax, loadForReps, roundLoadDown } from "../training-exercises.ts";
import { MUSCLES, SECONDARY_WEIGHT, emptyWeek, muscleAccounts } from "../training-model.ts";
import type { ExerciseCounts, MuscleId } from "../training-model.ts";
import {
  CATALOG_VERSION,
  CLOSURE_MODES,
  DATA_PROVENANCES,
  DETAIL_LEVELS,
  INTERVIEW_ANSWER_STATES,
  INTERVIEW_GOALS,
  INTERVIEW_STEPS,
  LOAD_MODES,
  LOOKUP_STATUSES,
  MEASURE_TYPES,
  METHOD_API_ERROR_CODES,
  METHOD_CONTRACT_VERSION,
  METHOD_INTERFACE_CAUSES,
  METHOD_LEVELS,
  NEW_RESOURCE_REV,
  OPERATION_KINDS,
  OPERATION_OUTCOMES,
  PENDING_OPERATION_STATES,
  POSITION_KINDS,
  POSITION_ORIGINS,
  POSITION_STATES,
  PROPOSAL_DECISIONS,
  REFERENCE_KINDS,
  RIR_PERCEPTION_ANSWERS,
  RIR_SOURCES,
  SCHEDULE_KINDS,
  SELF_RESOURCE_ID,
  SESSION_STATES,
  SET_UNITS,
} from "./contracts.ts";
import type {
  AnyOperationEnvelope,
  ClosureMode,
  DoneSet,
  EffectiveSession,
  Interview,
  IsoInstant,
  LegacyPositionId,
  LoadMode,
  LocalDate,
  Measure,
  MethodApiErrorCode,
  MethodCapabilities,
  MethodProfile,
  OperationCommand,
  OperationData,
  OperationEnvelope,
  OperationKind,
  OperationReceipt,
  OperationResult,
  Owner,
  PendingOperationState,
  PlanContent,
  PlanDay,
  PlanDraft,
  PlanProposal,
  PlanSlot,
  PlanVersion,
  PositionState,
  ReceiptLookup,
  ResourceRead,
  Rev,
  RirPerception,
  RirSource,
  SessionClosure,
  SessionPosition,
  SessionRead,
  SessionStart,
  SessionTotals,
  SetCorrection,
  SetFigures,
  SetUnit,
  StrengthReference,
  TimeBudget,
  VariantId,
} from "./contracts.ts";
import {
  CONTRIBUTIONS,
  CONTRIBUTION_SCALE,
  RULES,
  RULES_VERSION,
  RULE_KEYS,
  RULE_STATUSES,
  RULE_UNITS,
  RULE_USES,
  TWELFTHS_PER_SET,
} from "./rules.ts";
import type { MethodRule, RuleSource, RuleValue } from "./rules.ts";

// ───────────────────────────── Forma de un caso ─────────────────────────────

export const CASE_AREAS = ["domain", "client", "server"] as const;
/** Quién implementa lo que un caso espera: Dominio, el cliente o el servidor. */
export type CaseArea = (typeof CASE_AREAS)[number];

export interface ReferenceCase<Input, Expected> {
  readonly id: string;
  readonly title: string;
  readonly sources: readonly RuleSource[];
  /**
   * Las áreas que todavía deben la función que produce `expected`. Vacío solo si una función
   * del producto ya la da y esta prueba la ejecuta. Un ejemplo no es un caso realizado.
   */
  readonly pendingOn: readonly CaseArea[];
  /** Qué debe producir `expected` a partir de `input`. */
  readonly subject: string;
  readonly input: Input;
  readonly expected: Expected;
}

/** Lo que se espera de un cierre: sus totales, si suma día de hábito y cuántas filas van a la sesión v1. */
export interface ClosureExpectation {
  readonly totals: SessionTotals;
  readonly countsHabitDay: boolean;
  readonly v1Rows: number;
}

// ───────────────────────────── Datos ficticios comunes ─────────────────────────────

const OWNER: Owner = "u:atleta-de-prueba";
const SESSION_A = "0b9f3c1e-6d3a-4f56-8a7e-2c1d9e4b7a10";
const SESSION_B = "7c2e8a40-1b5d-4c9e-9f3a-5d6e7f8091a2";
const SESSION_C = "3f1d2b6a-9c4e-4a7b-8d5f-6e0a1b2c3d4e";
const SESSION_D = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const OCCURRENCE_1 = "cita-0001";
const OCCURRENCE_2 = "cita-0002";
const OCCURRENCE_3 = "cita-0003";
const OP_A = "op-0001";
const OP_B = "op-0002";
const OP_C = "op-0003";
const DEDUP_SCOPE = "ambito-de-prueba-1";
const PLAN_ID = "plan-de-prueba";
const STARTED_AT: IsoInstant = "2026-12-03T17:00:00.000Z"; // jueves 3 de diciembre, 18:00 en Madrid
const HABIT_DATE: LocalDate = "2026-12-03";
const at = (minutes: number): IsoInstant => new Date(Date.parse(STARTED_AT) + minutes * 60_000).toISOString();

const figures = (over: Partial<SetFigures> = {}): SetFigures => ({
  reps: null,
  weightKg: null,
  rir: null,
  seconds: null,
  ...over,
});

interface PositionSpec {
  variant: VariantId;
  target: Partial<SetFigures>;
  unit?: SetUnit;
  loadMode?: LoadMode;
  state?: PositionState;
  /** Posición añadida después de empezar, o de una sesión libre: sin hueco ni variante prevista. */
  extra?: boolean;
  /** Minuto en que se hizo y cómo se confirmó · ausente = sin serie. */
  done?: { minute: number; source: SetSource; figures?: Partial<SetFigures>; v1Index: number | null };
}

function position(ordinal: number, spec: PositionSpec): SessionPosition {
  const target = figures(spec.target);
  const done: DoneSet | null = spec.done
    ? {
        ...figures({ ...spec.target, ...spec.done.figures }),
        rev: 1,
        completedAt: at(spec.done.minute),
        source: spec.done.source,
        rirSource: null,
        v1Index: spec.done.v1Index,
      }
    : null;
  return {
    positionId: `p${ordinal}`,
    ordinal,
    kind: "work",
    origin: spec.extra ? "extra" : "planned",
    slotId: spec.extra ? null : `s${ordinal}`,
    plannedVariant: spec.extra ? null : spec.variant,
    variant: spec.variant,
    unit: spec.unit ?? "reps",
    loadMode: spec.loadMode ?? "total",
    target: { ...target, restSec: 90 },
    proposal: target,
    adjustment: null,
    state: done ? "done" : (spec.state ?? "pending"),
    done,
    perceived: null,
  };
}

function sessionStart(positions: readonly SessionPosition[], over: Partial<SessionStart> = {}): SessionStart {
  return {
    sessionId: SESSION_A,
    occurrenceId: OCCURRENCE_1,
    startedAt: STARTED_AT,
    startZone: RULES["habit.day"].value.defaultZone,
    habitDate: HABIT_DATE,
    origin: { kind: "routine", plan: { planId: PLAN_ID, version: 1 }, dayId: "dia-a" },
    rulesVersion: RULES_VERSION,
    catalogVersion: CATALOG_VERSION,
    plannedAtStart: positions.filter((p) => p.origin === "planned" && p.kind === "work").map((p) => p.positionId),
    ...over,
  };
}

function closure(positions: readonly SessionPosition[], mode: ClosureMode, over: Partial<SessionStart> = {}): SessionClosure {
  return {
    start: sessionStart(positions, over),
    closedAt: at(55),
    mode,
    endReason: null,
    positions,
  };
}

const effective = (c: SessionClosure): EffectiveSession => ({ provenance: "method", closure: c });

/**
 * El día de ejemplo de la guía: diez series de trabajo, sin RIR objetivo (plan de principiante).
 * La guía da los totales; el reparto por ejercicio es un dato ficticio de esta prueba.
 */
const DAY = [
  { variant: "press_banca", sets: 4, weightKg: 60, reps: 10 },
  { variant: "remo_con_barra", sets: 4, weightKg: 40, reps: 10 },
  { variant: "curl_barra", sets: 2, weightKg: 10, reps: 10 },
] as const;

/** Las diez posiciones del día con las `doneCount` primeras hechas: la primera a mano y el resto en bloque. */
function dayPositions(doneCount: number, repsDone: readonly number[] = []): SessionPosition[] {
  const flat = DAY.flatMap((exercise) => Array.from({ length: exercise.sets }, () => exercise));
  return flat.map((exercise, index) =>
    position(index + 1, {
      variant: exercise.variant,
      target: { weightKg: exercise.weightKg, reps: exercise.reps },
      done:
        index < doneCount
          ? {
              minute: index === 0 ? 5 : 50,
              source: index === 0 ? "tap" : "plan",
              figures: repsDone[index] === undefined ? {} : { reps: repsDone[index] },
              v1Index: index,
            }
          : undefined,
    }),
  );
}

/** Identificadores y huellas ficticios con la forma de los reales. P0 no los genera ni los calcula. */
const hex = (n: number, length: number): string => n.toString(16).padStart(length, "0");

/** La copia local de un cierre recién congelado: un alta, con `baseRev` 0. */
function closeEnvelope(n: number, opId: string, data: SessionClosure): OperationEnvelope<"POST /closures"> {
  const command: OperationCommand<"POST /closures"> = {
    opId,
    baseRev: NEW_RESOURCE_REV,
    dedupScope: DEDUP_SCOPE,
    nonce: hex(n, 32),
    data,
  };
  return {
    owner: OWNER,
    accessGeneration: 1,
    contractVersion: METHOD_CONTRACT_VERSION,
    kind: "POST /closures",
    verb: "POST",
    path: "/api/v2/closures",
    body: JSON.stringify(command),
    fingerprint: hex(n, 64),
    resourceId: data.start.sessionId,
    command,
  };
}

const receiptFor = (envelope: AnyOperationEnvelope, appliedRev: number): OperationReceipt => ({
  opId: envelope.command.opId,
  kind: envelope.kind,
  resourceId: envelope.resourceId,
  appliedRev,
  fingerprint: envelope.fingerprint,
});

// ───────────────────────────── Casos ─────────────────────────────

const estimatedMax: ReferenceCase<StrengthReference, { oneRepMaxKg: number; formula: string; addedSets: number }> = {
  id: "RC-01",
  title: "60 kg × 8 con RIR 2 da 80 kg de máximo estimado",
  sources: ["guia03:6", "acuerdos:4"],
  pendingOn: [],
  subject: "estimateOneRepMax(weightKg, reps, rir). Que la referencia sume cero series queda para Dominio.",
  input: {
    referenceId: "ref-0001",
    kind: "recent_set",
    variant: "press_banca",
    loadMode: "total",
    date: HABIT_DATE,
    figures: figures({ weightKg: 60, reps: 8, rir: 2 }),
  },
  expected: { oneRepMaxKg: 80, formula: "epley_rir@1", addedSets: 0 },
};

const loadForSixReps: ReferenceCase<{ oneRepMaxKg: number; reps: number; rir: number }, { unroundedKg: number; proposedKg: number }> = {
  id: "RC-02",
  title: "Con 80 kg de máximo estimado, 6 repeticiones con RIR 2 dan 62,5 kg",
  sources: ["guia03:6", "acuerdos:4"],
  pendingOn: [],
  subject: "roundLoadDown(loadForReps(oneRepMaxKg, reps, rir), paso de la regla load.roundingStep)",
  input: { oneRepMaxKg: 80, reps: 6, rir: 2 },
  expected: { unroundedKg: 80 / (1 + 8 / 30), proposedKg: 62.5 },
};

interface ContributionStep {
  readonly sets: ExerciseCounts;
  readonly physicalSets: number;
  /** Doceavos esperados por músculo. Solo los músculos que nombra la guía. */
  readonly twelfths: Partial<Record<MuscleId, number>>;
}

const pressContributions: ReferenceCase<null, readonly ContributionStep[]> = {
  id: "RC-03",
  title: "Cuatro series de press: 4 de pecho y 2 de tríceps; con dos directas de tríceps, 4 y 6 de sesión",
  sources: ["guia03:3", "acuerdos:4"],
  pendingOn: [],
  subject: "muscleAccounts() y la tabla provisional CONTRIBUTIONS. El catálogo acredita además deltoides, que la guía no nombra.",
  input: null,
  expected: [
    { sets: { press_banca: 4 }, physicalSets: 4, twelfths: { pectoral: 48, triceps: 24 } },
    { sets: { press_banca: 4, extension_triceps_polea: 2 }, physicalSets: 6, twelfths: { pectoral: 48, triceps: 48 } },
  ],
};

const usefulTime: ReferenceCase<TimeBudget, { usefulMinutes: number }> = {
  id: "RC-04",
  title: "60 minutos con 15 de vestuario dejan 45 útiles",
  sources: ["guia03:2"],
  pendingOn: ["domain"],
  subject: "Tiempo útil del plan: lo declarado menos el vestuario, restado una sola vez (regla time.usefulMinutes).",
  input: { declaredMinutes: 60, changingRoomMinutes: 15 },
  expected: { usefulMinutes: 45 },
};

const partialClosure: ReferenceCase<SessionClosure, ClosureExpectation> = {
  id: "RC-05",
  title: "Cierre parcial: 1 de 10 series y 600 kg",
  sources: ["guia03:10", "acuerdos:4"],
  pendingOn: ["domain"],
  subject: "Totales de la sesión efectiva a partir de un cierre.",
  input: closure(dayPositions(1), "partial"),
  expected: {
    totals: {
      workSets: 1,
      workSeconds: 0,
      tonnageKg: 600,
      tonnageCoverage: { counted: 1, of: 1 },
      compliance: { done: 1, planned: 10 },
      extras: 0,
    },
    countsHabitDay: true,
    v1Rows: 1,
  },
};

interface CorrectionExpectation extends ClosureExpectation {
  /** Revisión en la que queda la sesión: la de partida más una. */
  readonly sessionRev: number;
  readonly setRev: number;
  /** La fecha de ejecución no cambia. */
  readonly completedAt: IsoInstant;
  /** El valor anterior sigue trazable. */
  readonly previousWeightKg: number;
}

const correction: ReferenceCase<{ closure: SessionClosure; baseRev: number; correction: SetCorrection }, CorrectionExpectation> = {
  id: "RC-06",
  title: "Corregir la serie a 62,5 kg: 625 kg en la misma serie",
  sources: ["guia03:10", "acuerdos:3"],
  pendingOn: ["domain", "server"],
  subject: "Aplicar una corrección sobre la revisión observada de la sesión y recalcular solo sus derivados.",
  input: {
    closure: partialClosure.input,
    baseRev: 1,
    correction: {
      sessionId: SESSION_A,
      positionId: "p1",
      baseSetRev: 1,
      correctedAt: "2026-12-05T09:00:00.000Z",
      changes: { weightKg: 62.5 },
    },
  },
  expected: {
    totals: { ...partialClosure.expected.totals, tonnageKg: 625 },
    countsHabitDay: true,
    v1Rows: 1,
    sessionRev: 2,
    setRev: 2,
    completedAt: at(5),
    previousWeightKg: 60,
  },
};

const confirmedPending: ReferenceCase<SessionClosure, ClosureExpectation> = {
  id: "RC-07",
  title: "Confirmar las nueve pendientes: 10 de 10 y 4.200 kg",
  sources: ["guia03:10", "acuerdos:4"],
  pendingOn: ["domain"],
  subject: "Totales tras confirmar en bloque. Las nueve llevan origen `plan` y comparten instante.",
  input: closure(dayPositions(10), "complete"),
  expected: {
    totals: {
      workSets: 10,
      workSeconds: 0,
      tonnageKg: 4200,
      tonnageCoverage: { counted: 10, of: 10 },
      compliance: { done: 10, planned: 10 },
      extras: 0,
    },
    countsHabitDay: true,
    v1Rows: 10,
  },
};

const differentReps: ReferenceCase<SessionClosure, ClosureExpectation> = {
  id: "RC-08",
  title: "Sesión completa con repeticiones distintas en el press: 4.020 kg",
  sources: ["guia03:10", "acuerdos:4"],
  pendingOn: ["domain"],
  subject: "Totales con las repeticiones realmente hechas (10, 10, 9 y 8 en el press), no las previstas.",
  input: closure(dayPositions(10, [10, 10, 9, 8]), "complete"),
  expected: {
    totals: { ...confirmedPending.expected.totals, tonnageKg: 4020 },
    countsHabitDay: true,
    v1Rows: 10,
  },
};

const plank = (ordinal: number): SessionPosition =>
  position(ordinal, {
    variant: "plancha",
    unit: "seconds",
    loadMode: "bodyweight",
    target: { seconds: 30 },
    done: { minute: 5 * ordinal, source: "tap", v1Index: null },
  });

const timedPlanks: ReferenceCase<SessionClosure, ClosureExpectation> = {
  id: "RC-09",
  title: "Dos planchas de 30 s: dos series y 60 s de trabajo, sin kilos",
  sources: ["guia03:3", "acuerdos:4"],
  pendingOn: ["domain"],
  subject: "Totales de series por tiempo: cuentan como series, sin tonelaje y sin filas en la sesión v1.",
  input: closure([plank(1), plank(2)], "complete", { sessionId: SESSION_B, occurrenceId: null }),
  expected: {
    totals: {
      workSets: 2,
      workSeconds: 60,
      tonnageKg: null,
      tonnageCoverage: { counted: 0, of: 2 },
      compliance: { done: 2, planned: 2 },
      extras: 0,
    },
    countsHabitDay: true,
    v1Rows: 0,
  },
};

const emptyClosure: ReferenceCase<SessionClosure, ClosureExpectation> = {
  id: "RC-10",
  title: "Cierre vacío voluntario: un día de hábito y cero series",
  sources: ["guia03:8", "acuerdos:3"],
  pendingOn: ["domain"],
  subject: "Cierre sin ninguna serie: suma la fecha y no crea cargas, estimaciones ni marcas. Sus recuentos son ceros conocidos.",
  input: closure(dayPositions(0), "empty", { sessionId: SESSION_C, occurrenceId: OCCURRENCE_2 }),
  expected: {
    totals: {
      workSets: 0,
      workSeconds: 0,
      tonnageKg: 0,
      tonnageCoverage: { counted: 0, of: 0 },
      compliance: { done: 0, planned: 10 },
      extras: 0,
    },
    countsHabitDay: true,
    v1Rows: 0,
  },
};

interface RirExample {
  readonly targetRir: number | null;
  readonly confirmedRir: number | null;
  readonly perceived: RirPerception | null;
  readonly oneRepMaxKg: number | null;
}

const rirAbsentIsNotZero: ReferenceCase<{ weightKg: number; reps: number }, readonly RirExample[]> = {
  id: "RC-11",
  title: "RIR ausente no es RIR 0, y ni el objetivo ni la percepción sustituyen al valor confirmado",
  sources: ["guia03:8", "acuerdos:4"],
  pendingOn: [],
  subject: "estimateOneRepMax con el RIR visible confirmado. Con `null` no hay estimación, aunque haya objetivo o percepción.",
  input: { weightKg: 60, reps: 8 },
  expected: [
    { targetRir: 2, confirmedRir: 2, perceived: null, oneRepMaxKg: 80 },
    { targetRir: 2, confirmedRir: 0, perceived: null, oneRepMaxKg: 76 },
    { targetRir: 2, confirmedRir: null, perceived: { answer: "unknown", answeredAt: at(6) }, oneRepMaxKg: null },
    { targetRir: 2, confirmedRir: null, perceived: { answer: "at_least", rir: 4, answeredAt: at(6) }, oneRepMaxKg: null },
  ],
};

const skippedStaysSkipped: ReferenceCase<
  { positions: readonly SessionPosition[]; action: "confirm_pending" },
  { ordinals: readonly number[]; states: readonly PositionState[]; compliance: { done: number; planned: number } }
> = {
  id: "RC-12",
  title: "Una omitida no se rellena ni renumera al confirmar las pendientes",
  sources: ["guia03:5", "acuerdos:2"],
  pendingOn: ["domain"],
  subject: "Confirmar pendientes: solo rellena las `pending`. La omitida sigue en el denominador.",
  input: {
    positions: [
      position(1, { variant: "press_banca", target: { weightKg: 60, reps: 10 }, done: { minute: 5, source: "tap", v1Index: 0 } }),
      position(2, { variant: "press_banca", target: { weightKg: 60, reps: 10 }, state: "skipped" }),
      position(3, { variant: "press_banca", target: { weightKg: 60, reps: 10 } }),
    ],
    action: "confirm_pending",
  },
  expected: { ordinals: [1, 2, 3], states: ["done", "skipped", "done"], compliance: { done: 2, planned: 3 } },
};

// Operaciones guardadas que comparten los casos de transporte.
const freeClosure = closure(
  [position(1, { variant: "remo_con_barra", target: { weightKg: 40, reps: 10 }, extra: true, done: { minute: 5, source: "tap", v1Index: 0 } })],
  "complete",
  { sessionId: SESSION_B, occurrenceId: null, origin: { kind: "free" }, plannedAtStart: null },
);
const envelopeA = closeEnvelope(1, OP_A, partialClosure.input);
const envelopeB = closeEnvelope(2, OP_B, freeClosure);
const receiptA = receiptFor(envelopeA, 1);
const receiptB = receiptFor(envelopeB, 1);

type PendingEvent =
  | "send"
  | "response_lost"
  | "reload"
  | "foreground"
  | "network_restored"
  | "lookup_failed"
  | "lookup"
  | "late_response"
  | "read"
  | "manual_retry";

interface PendingStep {
  readonly event: PendingEvent;
  /** La respuesta de «Comprobar ahora», si el paso es `lookup`. */
  readonly lookup?: ReceiptLookup;
  /** La respuesta del envío original, si llega tarde (`late_response`). */
  readonly result?: OperationResult;
  /** La lectura vigente de la sesión, si el paso es `read`. */
  readonly read?: SessionRead;
  readonly state: PendingOperationState;
  /** Envíos acumulados de la orden. Una consulta o una lectura no son un envío. */
  readonly wireSends: number;
  /** Si tras este paso se ofrece «Reintentar envío». */
  readonly retryOffered: boolean;
}

const recordedA: ReceiptLookup = {
  opId: OP_A,
  status: "recorded",
  receipt: receiptA,
  dedupScope: DEDUP_SCOPE,
  retryAllowed: false,
  current: { sessionId: SESSION_A, rev: 1, state: "completed" },
};
const readA: SessionRead = { sessionId: SESSION_A, rev: 1, state: "completed", data: effective(partialClosure.input) };
const lostResponse: readonly PendingStep[] = [
  { event: "send", state: "queued", wireSends: 1, retryOffered: false },
  { event: "response_lost", state: "uncertain", wireSends: 1, retryOffered: false },
];

const uncertainClosure: ReferenceCase<
  { envelope: OperationEnvelope<"POST /closures">; capabilities: MethodCapabilities },
  {
    receiptRecovered: readonly PendingStep[];
    absentWithGuarantee: readonly PendingStep[];
    absentWithoutGuarantee: readonly PendingStep[];
    /** El reintento manual envía la misma orden: mismo `opId`, mismos bytes y misma huella. */
    retryKeepsBytes: boolean;
  }
> = {
  id: "RC-13",
  title: "Cierre incierto: ningún reenvío automático, «Comprobar ahora» solo lee y un acuse no basta sin la lectura vigente",
  sources: ["acuerdos:3"],
  pendingOn: ["client", "server"],
  subject: "Controlador de pendientes del cliente con las consultas de acuse y la lectura vigente del servidor.",
  input: {
    envelope: envelopeA,
    capabilities: { minClient: 2, methodReadable: true, methodEnabled: true, dedupScope: DEDUP_SCOPE },
  },
  expected: {
    receiptRecovered: [
      ...lostResponse,
      { event: "reload", state: "uncertain", wireSends: 1, retryOffered: false },
      { event: "foreground", state: "uncertain", wireSends: 1, retryOffered: false },
      { event: "network_restored", state: "uncertain", wireSends: 1, retryOffered: false },
      { event: "lookup_failed", state: "uncertain", wireSends: 1, retryOffered: false },
      {
        event: "lookup",
        lookup: { opId: OP_A, status: "unknown", receipt: null, dedupScope: DEDUP_SCOPE, retryAllowed: false, current: null },
        state: "uncertain",
        wireSends: 1,
        retryOffered: false,
      },
      { event: "lookup", lookup: recordedA, state: "acknowledged", wireSends: 1, retryOffered: false },
      { event: "read", read: readA, state: "confirmed", wireSends: 1, retryOffered: false },
    ],
    absentWithGuarantee: [
      ...lostResponse,
      {
        event: "lookup",
        lookup: { opId: OP_A, status: "absent", receipt: null, dedupScope: DEDUP_SCOPE, retryAllowed: true, current: null },
        state: "uncertain",
        wireSends: 1,
        retryOffered: true,
      },
      { event: "manual_retry", state: "queued", wireSends: 2, retryOffered: false },
    ],
    absentWithoutGuarantee: [
      ...lostResponse,
      {
        event: "lookup",
        lookup: { opId: OP_A, status: "absent", receipt: null, dedupScope: null, retryAllowed: false, current: null },
        state: "uncertain",
        wireSends: 1,
        retryOffered: false,
      },
    ],
    retryKeepsBytes: true,
  },
};

interface IdentityAttempt {
  readonly browser: "navegador-1" | "navegador-2";
  readonly opId: string;
  readonly sessionId: string;
  readonly occurrenceId: string | null;
  readonly habitDate: LocalDate;
}

const independentIdentities: ReferenceCase<
  {
    attempts: readonly IdentityAttempt[];
    /** Volver a empezar la misma cita en el navegador que ya la tiene reservada, tras editar el plan. */
    restart: { browser: IdentityAttempt["browser"]; occurrenceId: string; planEdited: boolean };
  },
  {
    recorded: readonly string[];
    /** El servidor acepta un solo cierre por cita. El otro se conserva en el cliente como conflicto. */
    refused: readonly { opId: string; code: MethodApiErrorCode; state: PendingOperationState; copyKept: boolean }[];
    habitDates: readonly LocalDate[];
    /** La reserva local es por navegador: no sale ninguna petición. */
    restart: { allowed: boolean; wireSends: number };
  }
> = {
  id: "RC-14",
  title: "Sesión, cita y operación son identidades distintas; la fecha no identifica y una cita se cierra una sola vez",
  sources: ["acuerdos:3"],
  pendingOn: ["client", "server"],
  subject:
    "Unicidad por titular en el servidor: una por sesión y una por cita, también entre navegadores. Reserva de la cita en el navegador que la empezó. Dos sesiones del mismo día suman un solo día.",
  input: {
    attempts: [
      { browser: "navegador-1", opId: OP_A, sessionId: SESSION_A, occurrenceId: OCCURRENCE_1, habitDate: HABIT_DATE },
      { browser: "navegador-1", opId: OP_B, sessionId: SESSION_B, occurrenceId: null, habitDate: HABIT_DATE },
      { browser: "navegador-2", opId: OP_C, sessionId: SESSION_C, occurrenceId: OCCURRENCE_1, habitDate: HABIT_DATE },
    ],
    restart: { browser: "navegador-1", occurrenceId: OCCURRENCE_1, planEdited: true },
  },
  expected: {
    recorded: [OP_A, OP_B],
    refused: [{ opId: OP_C, code: "occurrence_conflict", state: "conflict", copyKept: true }],
    habitDates: [HABIT_DATE],
    restart: { allowed: false, wireSends: 0 },
  },
};

interface EstimateInput {
  readonly weightKg: number;
  readonly reps: number;
  readonly rir: number;
  readonly rirSource: RirSource;
}

const bulkTargetRir: ReferenceCase<readonly EstimateInput[], readonly { feedsEstimate: boolean; oneRepMaxKg: number | null }[]> = {
  id: "RC-15",
  title: "Un RIR copiado del objetivo al confirmar en bloque no estima el máximo ni crea una marca",
  sources: ["guia03:8", "acuerdos:4"],
  pendingOn: ["domain"],
  subject: "Estimación y marcas: solo alimenta el RIR que la persona informó a la vista (regla estimation.bulkTargetRirFeeds).",
  input: [
    { weightKg: 60, reps: 8, rir: 2, rirSource: "visible" },
    { weightKg: 60, reps: 8, rir: 2, rirSource: "bulk_target" },
  ],
  expected: [
    { feedsEstimate: true, oneRepMaxKg: 80 },
    { feedsEstimate: false, oneRepMaxKg: null },
  ],
};

/** Lo que una sesión a medias tiene en pantalla y no puede cambiar por culpa de otra operación. */
interface ActiveDraftExample {
  readonly start: SessionStart;
  readonly positions: readonly SessionPosition[];
  readonly rest: { afterPositionId: string; endsAt: IsoInstant } | null;
}

const activeDraft: ActiveDraftExample = (() => {
  const positions: SessionPosition[] = [
    position(1, { variant: "press_banca", target: { weightKg: 60, reps: 10 }, done: { minute: 5, source: "tap", v1Index: 0 } }),
    { ...position(2, { variant: "press_banca", target: { weightKg: 60, reps: 10 } }), adjustment: { weightKg: "62," } },
  ];
  return {
    start: sessionStart(positions, { sessionId: SESSION_D, occurrenceId: OCCURRENCE_3 }),
    positions,
    rest: { afterPositionId: "p1", endsAt: at(7) },
  };
})();

interface ResolutionStep {
  readonly opId: string;
  readonly lookup: ReceiptLookup;
  readonly read: SessionRead;
  readonly state: PendingOperationState;
  /** Series de trabajo que esta sesión aporta al historial tras resolverla. */
  readonly countedWorkSets: number;
  /** Envíos nuevos de la orden al resolverla. */
  readonly newSends: number;
}

const pendingsOutOfOrder: ReferenceCase<
  { pendings: readonly OperationEnvelope<"POST /closures">[]; active: ActiveDraftExample; order: readonly string[] },
  {
    steps: readonly ResolutionStep[];
    /** El borrador activo queda idéntico: vista, serie hecha, descanso y texto a medio escribir. */
    activeAfter: ActiveDraftExample;
    announcementsDuringActive: number;
    /** Dónde espera el resultado mientras hay otro entrenamiento abierto. */
    resultsWaitIn: "today";
    /** Sesiones vigentes que cuentan, cada una una sola vez. */
    countedSessions: readonly string[];
    habitDates: readonly LocalDate[];
  }
> = {
  id: "RC-16",
  title: "Dos cierres pendientes y una sesión a medias: resolver el segundo y después el primero, sin duplicar, reenviar ni tocar la sesión abierta",
  sources: ["acuerdos:3"],
  pendingOn: ["client", "server"],
  subject:
    "Conciliación por operación: cada una verifica titular, acuse y revisión vigente, también si la sesión se anuló después. No afecta a otro pendiente ni al borrador activo.",
  input: { pendings: [envelopeA, envelopeB], active: activeDraft, order: [OP_B, OP_A] },
  expected: {
    steps: [
      {
        opId: OP_B,
        lookup: {
          opId: OP_B,
          status: "recorded",
          receipt: receiptB,
          dedupScope: DEDUP_SCOPE,
          retryAllowed: false,
          current: { sessionId: SESSION_B, rev: 1, state: "completed" },
        },
        read: { sessionId: SESSION_B, rev: 1, state: "completed", data: effective(freeClosure) },
        state: "confirmed",
        countedWorkSets: 1,
        newSends: 0,
      },
      {
        opId: OP_A,
        lookup: { ...recordedA, current: { sessionId: SESSION_A, rev: 2, state: "voided" } },
        read: { sessionId: SESSION_A, rev: 2, state: "voided", data: null },
        state: "confirmed",
        countedWorkSets: 0,
        newSends: 0,
      },
    ],
    activeAfter: activeDraft,
    announcementsDuringActive: 0,
    resultsWaitIn: "today",
    countedSessions: [SESSION_B],
    habitDates: [HABIT_DATE],
  },
};

interface ReadStep {
  readonly read: SessionRead;
  /** Si la lectura vale como vigente: no retrocede y trae el registro entero. */
  readonly accepted: boolean;
  /** La revisión más reciente conocida después de este paso. */
  readonly knownRev: number;
  readonly state: PendingOperationState;
  readonly countedWorkSets: number;
  /** Lo único que cabe hacer después. */
  readonly next: "read" | "none";
}

interface ReadScenario {
  readonly lookup: ReceiptLookup;
  /** La revisión más reciente conocida tras la consulta: la de `current`. */
  readonly knownRevAfterLookup: number;
  readonly steps: readonly ReadStep[];
}

const revisionNeverGoesBack: ReferenceCase<
  { envelope: OperationEnvelope<"POST /closures">; receipt: OperationReceipt },
  { voidedLater: ReadScenario; incompleteDetail: ReadScenario; retryOffered: boolean; copyKept: boolean }
> = {
  id: "RC-17",
  title: "Acuse en revisión 1 y sesión ya anulada en la 3: un detalle completo de la revisión 2 no recupera las series",
  sources: ["acuerdos:3"],
  pendingOn: ["client", "server"],
  subject:
    "Tras un acuse coincidente, el cliente solo acepta una lectura que alcance la revisión más reciente conocida y traiga el registro entero. Mientras tanto protege la copia, no suma y solo vuelve a leer.",
  input: { envelope: envelopeA, receipt: receiptA },
  expected: {
    voidedLater: {
      lookup: { ...recordedA, current: { sessionId: SESSION_A, rev: 3, state: "voided" } },
      knownRevAfterLookup: 3,
      steps: [
        {
          read: { sessionId: SESSION_A, rev: 2, state: "completed", data: effective(partialClosure.input) },
          accepted: false,
          knownRev: 3,
          state: "acknowledged",
          countedWorkSets: 0,
          next: "read",
        },
        {
          read: { sessionId: SESSION_A, rev: 3, state: "voided", data: null },
          accepted: true,
          knownRev: 3,
          state: "confirmed",
          countedWorkSets: 0,
          next: "none",
        },
      ],
    },
    incompleteDetail: {
      lookup: recordedA,
      knownRevAfterLookup: 1,
      steps: [
        {
          read: { sessionId: SESSION_A, rev: 1, state: "incomplete", data: null },
          accepted: false,
          knownRev: 1,
          state: "acknowledged",
          countedWorkSets: 0,
          next: "read",
        },
        { read: readA, accepted: true, knownRev: 1, state: "confirmed", countedWorkSets: 1, next: "none" },
      ],
    },
    retryOffered: false,
    copyKept: true,
  },
};

const PENDING_ACTIONS = ["lookup", "read", "send", "manual_retry"] as const;
type PendingAction = (typeof PENDING_ACTIONS)[number];

const readableNotEnabled: ReferenceCase<
  {
    capabilities: MethodCapabilities;
    envelope: OperationEnvelope<"POST /closures">;
    /** Estado del pendiente al volver: su único envío quedó sin respuesta. */
    before: { state: PendingOperationState; wireSends: number };
  },
  {
    allowed: readonly PendingAction[];
    refused: readonly PendingAction[];
    /** La respuesta del envío original llega después de la vuelta. */
    lateResponse: readonly PendingStep[];
    /** La consulta acredita ausencia, pero la escritura no está habilitada. */
    absentWhileDisabled: readonly PendingStep[];
    writersEnabled: boolean;
  }
> = {
  id: "RC-18",
  title: "Vuelta con lectura habilitada y escritura apagada: se consultan estado y acuses, y una respuesta tardía no reactiva ningún envío",
  sources: ["acuerdos:3", "acuerdos:5"],
  pendingOn: ["client", "server"],
  subject:
    "Con methodReadable y sin methodEnabled el cliente consulta y lee, concilia una respuesta tardía como un acuse y no ofrece ningún envío ni reintento.",
  input: {
    capabilities: { minClient: 2, methodReadable: true, methodEnabled: false, dedupScope: DEDUP_SCOPE },
    envelope: envelopeA,
    before: { state: "uncertain", wireSends: 1 },
  },
  expected: {
    allowed: ["lookup", "read"],
    refused: ["send", "manual_retry"],
    lateResponse: [
      { event: "late_response", result: { outcome: "created", receipt: receiptA }, state: "acknowledged", wireSends: 1, retryOffered: false },
      { event: "read", read: readA, state: "confirmed", wireSends: 1, retryOffered: false },
    ],
    absentWhileDisabled: [
      {
        event: "lookup",
        lookup: { opId: OP_A, status: "absent", receipt: null, dedupScope: DEDUP_SCOPE, retryAllowed: true, current: null },
        state: "uncertain",
        wireSends: 1,
        retryOffered: false,
      },
    ],
    writersEnabled: false,
  },
};

const zeroKgStaysZero: ReferenceCase<SessionClosure, ClosureExpectation> = {
  id: "RC-19",
  title: "Una serie con 0 kg explícitos: 0 kg de tonelaje con cobertura 1 de 1, que no es «sin dato»",
  sources: ["acuerdos:4"],
  pendingOn: ["domain"],
  subject: "Totales: un cero explícito se conserva. El tonelaje solo es `null` si ninguna serie hecha tiene una carga comparable.",
  input: closure(
    [position(1, { variant: "curl_barra", target: { weightKg: 0, reps: 10 }, done: { minute: 5, source: "tap", v1Index: 0 } })],
    "complete",
  ),
  expected: {
    totals: {
      workSets: 1,
      workSeconds: 0,
      tonnageKg: 0,
      tonnageCoverage: { counted: 1, of: 1 },
      compliance: { done: 1, planned: 1 },
      extras: 0,
    },
    countsHabitDay: true,
    v1Rows: 1,
  },
};

const slot = (ordinal: number, variant: VariantId, weightKg: number, reps: number): PlanSlot => ({
  slotId: `s${ordinal}`,
  ordinal,
  kind: "work",
  variant,
  unit: "reps",
  loadMode: "total",
  target: { ...figures({ weightKg, reps }), restSec: 90 },
});

/** La versión aceptada de la que parte la revisión: 60 minutos con 15 de vestuario. */
const reviewBase: PlanVersion = {
  plan: { planId: PLAN_ID, version: 1 },
  parentVersion: 0,
  acceptedAt: "2026-11-26T18:00:00.000Z",
  origin: "method",
  rulesVersion: RULES_VERSION,
  catalogVersion: CATALOG_VERSION,
  profileRev: 1,
  timeBudget: usefulTime.input,
  reasons: [],
  days: [
    {
      dayId: "dia-a",
      name: "Día de ejemplo",
      slots: [slot(1, "press_banca", 60, 10), slot(2, "remo_con_barra", 40, 10), slot(3, "curl_barra", 10, 10)],
    },
  ],
};

/** El borrador sin presupuesto propio: cambia el remo del hueco `s2` y añade el hueco `s4` para los brazos. */
const reviewDraftContent: PlanDraft = {
  planId: PLAN_ID,
  baseVersion: reviewBase.plan.version,
  origin: reviewBase.origin,
  rulesVersion: reviewBase.rulesVersion,
  catalogVersion: reviewBase.catalogVersion,
  profileRev: reviewBase.profileRev,
  reasons: [],
  days: [
    {
      dayId: "dia-a",
      name: "Día de ejemplo",
      slots: [
        slot(1, "press_banca", 60, 10),
        slot(2, "remo_mancuerna", 40, 10),
        slot(3, "curl_barra", 10, 10),
        slot(4, "curl_barra", 10, 10),
      ],
    },
  ],
};
const shorterBudget: TimeBudget = { declaredMinutes: 50, changingRoomMinutes: 15 };
/** El borrador que se propone, además con la sesión acortada a 50 minutos. */
const reviewDraft: PlanDraft = { ...reviewDraftContent, timeBudget: shorterBudget };
const reviewProfile: MethodProfile = { level: "advanced", detail: "detailed", timeBudget: usefulTime.input, equipment: null };

/** Los tres cambios del ejemplo: acortar el tiempo, dar prioridad a los brazos y cambiar el remo. */
type ReviewTopic = "time" | "arms" | "row";

interface ReviewScenario {
  /** Revisión del borrador guardado en el momento de decidir. */
  readonly draftRevNow: Rev;
  readonly accepted: readonly ReviewTopic[];
  readonly rejected: readonly ReviewTopic[];
  /** Versión nueva del plan · `null` = el plan vigente no se mueve y no hay ningún cambio parcial. */
  readonly newVersion: number | null;
  /** Lo que queda vigente: el presupuesto, su tiempo útil (el vestuario se resta una sola vez) y los días. */
  readonly timeBudget: TimeBudget | null;
  readonly usefulMinutes: number | null;
  readonly days: readonly PlanDay[];
}

const baseStays = {
  newVersion: null,
  timeBudget: usefulTime.input,
  usefulMinutes: usefulTime.expected.usefulMinutes,
  days: reviewBase.days,
} as const;

const draftReview: ReferenceCase<
  {
    base: PlanVersion;
    draft: PlanDraft;
    /** Revisión guardada del borrador que se propone. */
    draftRev: Rev;
    proposalId: string;
    /** El mismo borrador sin presupuesto propio: con el campo ausente y con `null`. */
    draftsWithoutTime: readonly PlanDraft[];
    profile: MethodProfile;
  },
  {
    /** Lo que la propuesta fija al crearla. Sus cambios los deriva Dominio de las dos instantáneas. */
    proposal: Pick<PlanProposal, "proposalId" | "base" | "draftRev">;
    /** Los cambios que separa la revisión. Ninguno depende de otro. */
    topics: readonly ReviewTopic[];
    acceptTwo: ReviewScenario;
    acceptAll: ReviewScenario;
    rejectAll: ReviewScenario;
    /** Otro dispositivo guardó el borrador después: la propuesta antigua no cambia nada ni pisa ese borrador. */
    draftChangedElsewhere: ReviewScenario & { draftRevAfter: Rev };
    /** Con un borrador sin presupuesto propio no hay cambio de tiempo que decidir, y la duración sigue. */
    withoutOwnTime: { topics: readonly ReviewTopic[]; outcome: ReviewScenario };
    /** El perfil queda igual en todos los escenarios. */
    profile: MethodProfile;
  }
> = {
  id: "RC-20",
  title: "Tres cambios y se aceptan dos: brazos y remo sí, acortar no, y siguen los 60 minutos",
  sources: ["guia03:7", "acuerdos:1"],
  pendingOn: ["domain", "client", "server"],
  subject:
    "Revisión del plan: los cambios salen de comparar la versión aceptada con una revisión concreta del borrador y se deciden por separado. Si el borrador o la base cambiaron, no se aplica nada.",
  input: {
    base: reviewBase,
    draft: reviewDraft,
    draftRev: 4,
    proposalId: "propuesta-0002",
    draftsWithoutTime: [reviewDraftContent, { ...reviewDraftContent, timeBudget: null }],
    profile: reviewProfile,
  },
  expected: {
    proposal: { proposalId: "propuesta-0002", base: reviewBase.plan, draftRev: 4 },
    topics: ["time", "arms", "row"],
    acceptTwo: {
      draftRevNow: 4,
      accepted: ["arms", "row"],
      rejected: ["time"],
      newVersion: 2,
      timeBudget: usefulTime.input,
      usefulMinutes: 45,
      days: reviewDraft.days,
    },
    acceptAll: {
      draftRevNow: 4,
      accepted: ["time", "arms", "row"],
      rejected: [],
      newVersion: 2,
      timeBudget: shorterBudget,
      usefulMinutes: 35,
      days: reviewDraft.days,
    },
    rejectAll: { draftRevNow: 4, accepted: [], rejected: ["time", "arms", "row"], ...baseStays },
    draftChangedElsewhere: { draftRevNow: 5, accepted: ["time", "arms", "row"], rejected: [], ...baseStays, draftRevAfter: 5 },
    withoutOwnTime: {
      topics: ["arms", "row"],
      outcome: {
        draftRevNow: 4,
        accepted: ["arms", "row"],
        rejected: [],
        newVersion: 2,
        timeBudget: usefulTime.input,
        usefulMinutes: 45,
        days: reviewDraft.days,
      },
    },
    profile: reviewProfile,
  },
};

export const REFERENCE_CASES = {
  estimatedMax,
  loadForSixReps,
  pressContributions,
  usefulTime,
  partialClosure,
  correction,
  confirmedPending,
  differentReps,
  timedPlanks,
  emptyClosure,
  rirAbsentIsNotZero,
  skippedStaysSkipped,
  uncertainClosure,
  independentIdentities,
  bulkTargetRir,
  pendingsOutOfOrder,
  revisionNeverGoesBack,
  readableNotEnabled,
  zeroKgStaysZero,
  draftReview,
} as const;

const ALL_CASES = Object.values(REFERENCE_CASES) as readonly ReferenceCase<unknown, unknown>[];

// ───────────────────────────── Ejemplos de transporte ─────────────────────────────

const interviewExample: Interview = {
  step: "references",
  answers: {
    level: { state: "answered", value: "advanced" },
    goals: { state: "answered", value: ["hypertrophy", "strength"] },
    priorities: { state: "skipped" },
    equipment: { state: "unknown" },
    // `preferences` no tiene entrada: todavía no se ha preguntado.
    avoid: { state: "answered", value: [] },
    references: { state: "invalidated", value: ["ref-0001"] },
    schedule: { state: "answered", value: { kind: "variable_shifts", sessionsPerWeek: null } },
    time: { state: "answered", value: { declaredMinutes: 60, changingRoomMinutes: 0 } },
  },
};

const planDraftExample: PlanDraft = {
  planId: PLAN_ID,
  baseVersion: 0,
  origin: "manual",
  rulesVersion: RULES_VERSION,
  catalogVersion: CATALOG_VERSION,
  profileRev: null,
  reasons: [],
  days: [
    {
      dayId: "dia-a",
      name: "Día de ejemplo",
      slots: dayPositions(0).map((p) => ({
        slotId: p.slotId ?? "",
        ordinal: p.ordinal,
        kind: p.kind,
        variant: p.variant,
        unit: p.unit,
        loadMode: p.loadMode,
        target: p.target ?? { ...figures(), restSec: null },
      })),
    },
  ],
};

const proposalExample: PlanProposal = {
  proposalId: "propuesta-0001",
  base: { planId: PLAN_ID, version: 1 },
  draftRev: 4,
  changes: [
    { changeId: "cambio-1", summary: "Subir el press a 62,5 kg.", reasons: ["progression.double"], dependsOn: [], decision: "pending" },
    { changeId: "cambio-2", summary: "Volver a 8 repeticiones en el press.", reasons: ["progression.double"], dependsOn: ["cambio-1"], decision: "pending" },
  ],
};

const measureExample: Measure = {
  measureId: "medida-0001",
  type: "waist",
  measuredOn: HABIT_DATE,
  value: 80,
  unit: "cm",
  origin: "manual",
};

/** Un ejemplo de `data` por cada escritura. El compilador comprueba cada uno contra su tipo. */
const OPERATION_EXAMPLES: { readonly [Kind in OperationKind]: OperationData[Kind] } = {
  "PUT /profile": {
    level: "beginner",
    detail: "simple",
    timeBudget: usefulTime.input,
    equipment: ["barra", "mancuernas"],
  },
  "PUT /interview": interviewExample,
  "PUT /plans/{planId}/draft": planDraftExample,
  "POST /plans/{planId}/versions": { action: "accept", baseVersion: planDraftExample.baseVersion, draftRev: 1 },
  "POST /plans/{planId}/proposals": proposalExample,
  "POST /plans/{planId}/decisions": {
    proposalId: proposalExample.proposalId,
    base: proposalExample.base,
    decisions: [
      { changeId: "cambio-1", decision: "accepted" },
      { changeId: "cambio-2", decision: "rejected" },
    ],
  },
  "POST /closures": partialClosure.input,
  "POST /sessions/{sessionId}/corrections": correction.input.correction,
  "POST /sessions/{sessionId}/void": null,
  "PUT /references/{id}": estimatedMax.input,
  "DELETE /references/{id}": null,
  "PUT /measures/{id}": measureExample,
  "DELETE /measures/{id}": null,
};

const measureReads = {
  live: { rev: 2, data: measureExample },
  notCreated: { rev: NEW_RESOURCE_REV, data: null },
  deleted: { rev: 3, data: null, deleted: true },
} as const satisfies Record<string, ResourceRead<Measure>>;

/**
 * Una sesión heredada: tres filas v1 en su orden original, leídas como sesión libre. La fila v1
 * no guarda el modo de carga: aquí va `unknown` porque no consta. Deducirlo, cuando se pueda, es
 * de Dominio, y un modo conocido no se sustituye por `unknown`.
 */
const legacyId = (index: number): LegacyPositionId => `v1:${index}`;
const legacyPositions: readonly SessionPosition[] = [
  { variant: "press_banca", weightKg: 60, reps: 10, rir: 2 },
  { variant: "press_banca", weightKg: 60, reps: 9, rir: null },
  { variant: "remo_con_barra", weightKg: 40, reps: 10, rir: 0 },
].map((row, index) => ({
  ...position(index + 1, { variant: row.variant as VariantId, target: {}, extra: true, loadMode: "unknown" }),
  positionId: legacyId(index),
  target: null,
  proposal: null,
  state: "done" as const,
  done: {
    ...figures({ weightKg: row.weightKg, reps: row.reps, rir: row.rir }),
    rev: 1,
    completedAt: at(5 * (index + 1)),
    source: "tap" as const,
    rirSource: row.rir === null ? null : ("legacy" as const),
    v1Index: index,
  },
}));

// ───────────────────────────── Ayudas de esta prueba ─────────────────────────────

function unwrap(result: LiveResult): LiveDraft {
  if (!result.ok) throw new Error(result.error);
  return result.draft;
}

/** El día de ejemplo montado con el motor actual de la sesión en vivo, sin ninguna serie todavía. */
function engineDraft(): LiveDraft {
  let draft = startDraft({ id: SESSION_A, scope: OWNER, now: at(0) });
  for (const exercise of DAY) {
    const target = { sets: exercise.sets, reps: exercise.reps, weightKg: exercise.weightKg, rir: null, restSec: 90 };
    draft = unwrap(addExercise(draft, exercise.variant, target));
  }
  return draft;
}

const sourcePattern = /^(?:guia03:(\d+)|acuerdos:(\d+)|producto)$/;

function sourceIssues(sources: readonly string[]): string[] {
  const issues: string[] = [];
  if (sources.length === 0) issues.push("sin fuente");
  for (const source of sources) {
    const match = sourcePattern.exec(source);
    if (!match) issues.push(`fuente no reconocida: ${source}`);
    else if (match[1] !== undefined && (Number(match[1]) < 1 || Number(match[1]) > 10)) issues.push(`capítulo fuera de 1–10: ${source}`);
    else if (match[2] !== undefined && (Number(match[2]) < 1 || Number(match[2]) > 6)) issues.push(`apartado fuera de 1–6: ${source}`);
  }
  return issues;
}

/** Todos los `{ min, max }` que haya dentro de un valor de regla. */
function rangesIn(value: RuleValue): { min: number; max: number }[] {
  if (value === null || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(rangesIn);
  const record = value as { readonly [key: string]: RuleValue };
  const own = typeof record.min === "number" && typeof record.max === "number" ? [{ min: record.min, max: record.max }] : [];
  return [...own, ...Object.values(record).flatMap(rangesIn)];
}

/** Invariantes de una regla. Devuelve lo que incumple; vacío si está bien. */
function ruleIssues(rule: MethodRule): string[] {
  const issues = sourceIssues(rule.sources);
  if (!(RULE_STATUSES as readonly string[]).includes(rule.status)) issues.push(`estado desconocido: ${rule.status}`);
  if (!(RULE_USES as readonly string[]).includes(rule.use)) issues.push(`uso desconocido: ${rule.use}`);
  if (rule.unit !== null && !(RULE_UNITS as readonly string[]).includes(rule.unit)) issues.push(`unidad desconocida: ${rule.unit}`);
  if (rule.reason.trim().length < 20 || !rule.reason.endsWith(".")) issues.push("motivo ausente o sin terminar");
  if (rule.status === "confirmed" && rule.use !== "enforced") issues.push("una regla confirmada se aplica siempre");
  if (rule.status === "guideline" && rule.use !== "reference") issues.push("una regla orientativa solo sirve de referencia");
  if (rule.status === "uncalibrated" && rule.use !== "provisional" && rule.use !== "off") {
    issues.push("una calibración pendiente no se automatiza");
  }
  if (rule.status === "uncalibrated" && !rule.pending?.trim()) issues.push("falta decir qué queda por calibrar");
  if (rule.status !== "uncalibrated" && rule.pending !== undefined) issues.push("`pending` solo cabe en una regla por calibrar");
  if (rule.value === null && rule.use !== "off") issues.push("una regla sin valor tiene que estar apagada");
  for (const range of rangesIn(rule.value)) {
    if (range.min > range.max) issues.push(`rango invertido: ${range.min}–${range.max}`);
  }
  return issues;
}

/** Invariantes C1, C3, C4 y C5 del contrato sobre una lista de posiciones. */
function positionIssues(positions: readonly SessionPosition[]): string[] {
  const issues: string[] = [];
  const ordinals = positions.map((p) => p.ordinal);
  if (new Set(ordinals).size !== ordinals.length) issues.push("número de posición repetido");
  if (new Set(positions.map((p) => p.positionId)).size !== positions.length) issues.push("positionId repetido");
  for (const p of positions) {
    const where = `posición ${p.ordinal}`;
    const all: (SetFigures | null)[] = [p.target, p.proposal, p.done];
    for (const f of all) {
      if (f === null) continue;
      if (p.unit === "seconds" && f.reps !== null) issues.push(`${where}: serie por tiempo con repeticiones`);
      if (p.unit === "reps" && f.seconds !== null) issues.push(`${where}: serie por repeticiones con segundos`);
    }
    if ((p.state === "done") !== (p.done !== null)) issues.push(`${where}: estado y serie no coinciden`);
    if (p.done !== null) {
      if ((p.done.rir === null) !== (p.done.rirSource === null)) issues.push(`${where}: RIR y su origen no coinciden`);
      if ((p.unit === "seconds" || p.kind === "warmup") && p.done.v1Index !== null) issues.push(`${where}: la sesión v1 no la representa`);
    }
    if (p.origin === "extra" && p.plannedVariant !== null) issues.push(`${where}: una extra no tiene variante prevista`);
  }
  return issues;
}

const doneWork = (c: SessionClosure) => c.positions.filter((p) => p.kind === "work" && p.done !== null);

function closureIssues(c: SessionClosure): string[] {
  const issues = positionIssues(c.positions);
  const ids = new Set(c.positions.map((p) => p.positionId));
  for (const id of c.start.plannedAtStart ?? []) {
    if (!ids.has(id)) issues.push(`previsto al empezar sin posición: ${id}`);
  }
  if ((c.mode === "empty") !== (doneWork(c).length === 0)) issues.push("el modo de cierre no coincide con las series");
  if (c.positions.some((p) => p.adjustment !== null)) issues.push("un cierre no lleva ajustes en edición");
  if ((c.start.origin.kind === "free") !== (c.start.plannedAtStart === null)) issues.push("solo la sesión libre carece de previsto");
  return issues;
}

/**
 * Sumador de contraste. Solo sirve para comprobar que las cifras escritas en un caso cuadran con
 * sus propias series; NO es la función de totales, que entrega Dominio y se probará contra
 * `expected`.
 */
function contrastTotals(c: SessionClosure): SessionTotals {
  const done = doneWork(c);
  const timed = done.filter((p) => p.unit === "seconds");
  const inTonnage = done.filter(
    (p) => p.unit === "reps" && p.loadMode === "total" && p.done?.weightKg != null && p.done.reps != null,
  );
  const planned = c.start.plannedAtStart;
  return {
    workSets: done.length,
    workSeconds: timed.reduce((sum, p) => sum + (p.done?.seconds ?? 0), 0),
    tonnageKg:
      done.length > 0 && inTonnage.length === 0
        ? null
        : inTonnage.reduce((sum, p) => sum + (p.done?.weightKg ?? 0) * (p.done?.reps ?? 0), 0),
    tonnageCoverage: { counted: inTonnage.length, of: done.length },
    compliance: planned === null ? null : { done: done.filter((p) => planned.includes(p.positionId)).length, planned: planned.length },
    extras: done.filter((p) => p.origin === "extra").length,
  };
}

const v1Rows = (c: SessionClosure) => doneWork(c).filter((p) => p.done?.v1Index != null).length;

/** Posiciones con una corrección aplicada, solo para contrastar las cifras de un caso. */
function withCorrection(positions: readonly SessionPosition[], change: SetCorrection): SessionPosition[] {
  return positions.map((p) =>
    p.positionId === change.positionId && p.done !== null ? { ...p, done: { ...p.done, ...change.changes, rev: p.done.rev + 1 } } : p,
  );
}

/** Rutas de todas las claves con ese nombre dentro de un valor. */
function keysNamed(value: unknown, name: string, path = "$"): string[] {
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, nested]) => [
    ...(key === name ? [`${path}.${key}`] : []),
    ...keysNamed(nested, name, `${path}.${key}`),
  ]);
}

/** Qué no cuadra entre una operación guardada y su orden. */
function envelopeIssues(envelope: AnyOperationEnvelope): string[] {
  const issues: string[] = [];
  const allowed = ["opId", "baseRev", "dedupScope", "nonce", "data", "source"];
  const sent: unknown = JSON.parse(envelope.body);
  try {
    assert.deepEqual(sent, envelope.command);
  } catch {
    issues.push("los bytes guardados no son la orden");
  }
  for (const key of Object.keys(envelope.command)) {
    if (!allowed.includes(key)) issues.push(`clave ajena a la orden: ${key}`);
  }
  issues.push(...keysNamed(sent, "owner").map((path) => `el cuerpo lleva titular en ${path}`));
  if (envelope.verb !== envelope.kind.split(" ")[0]) issues.push("el verbo no es el de su clase");
  if (!/^\/api\/v2\/[a-z0-9/-]+$/.test(envelope.path)) issues.push("la ruta lleva host, consulta o plantilla");
  if (!/^[0-9a-f]{64}$/.test(envelope.fingerprint)) issues.push("la huella no tiene forma de SHA-256");
  if (!/^[0-9a-f]{32}$/.test(envelope.command.nonce)) issues.push("el nonce no son 128 bits en hexadecimal");
  if (!Number.isInteger(envelope.command.baseRev) || envelope.command.baseRev < NEW_RESOURCE_REV) issues.push("revisión de partida inválida");
  if (envelope.command.dedupScope.length === 0) issues.push("orden sin ámbito de deduplicación");
  return issues;
}

/** Qué no cuadra entre un acuse y la operación guardada a la que dice responder. */
function receiptIssues(receipt: OperationReceipt, envelope: AnyOperationEnvelope): string[] {
  const issues: string[] = [];
  if (receipt.opId !== envelope.command.opId) issues.push("otra operación");
  if (receipt.kind !== envelope.kind) issues.push("otra clase");
  if (receipt.resourceId !== envelope.resourceId) issues.push("otro destino");
  if (receipt.fingerprint !== envelope.fingerprint) issues.push("otra huella");
  if (!Number.isInteger(receipt.appliedRev) || receipt.appliedRev <= NEW_RESOURCE_REV) issues.push("revisión aplicada no positiva");
  return issues;
}

/** Cómo se distingue una lectura de recurso solo por su forma. */
const readKind = (read: ResourceRead<unknown>): "live" | "not_created" | "deleted" =>
  read.data !== null ? "live" : read.deleted === true ? "deleted" : "not_created";

/** El enlace de una posición heredada con su fila v1: identificador e índice original coinciden. */
function legacyLinkIssues(positions: readonly SessionPosition[]): string[] {
  const issues: string[] = [];
  for (const p of positions) {
    if (!/^v1:(?:0|[1-9]\d*)$/.test(p.positionId)) issues.push(`${p.positionId}: no es un identificador heredado`);
    if (p.done === null || p.done.v1Index === null) issues.push(`${p.positionId}: sin índice original`);
    else if (p.positionId !== legacyId(p.done.v1Index)) issues.push(`${p.positionId}: no apunta a su fila original ${p.done.v1Index}`);
  }
  return issues;
}

/**
 * Contraste de los pasos de un pendiente. Comprueba que el caso cumple las reglas que él mismo
 * enuncia; NO es el controlador del cliente.
 */
function pendingStepIssues(
  steps: readonly PendingStep[],
  envelope: AnyOperationEnvelope,
  capabilities: MethodCapabilities,
  before: { state: PendingOperationState; wireSends: number } = { state: "queued", wireSends: 0 },
): string[] {
  const issues: string[] = [];
  let sends = before.wireSends;
  let state = before.state;
  let offered = false;
  let knownRev = NEW_RESOURCE_REV;
  for (const [index, step] of steps.entries()) {
    const where = `paso ${index + 1} (${step.event})`;
    if (step.event === "send" || step.event === "manual_retry") sends += 1;
    if (step.wireSends !== sends) issues.push(`${where}: envíos ${step.wireSends}, esperados ${sends}`);
    if (!(PENDING_OPERATION_STATES as readonly string[]).includes(step.state)) issues.push(`${where}: estado desconocido`);
    if (step.event === "manual_retry" && !offered) issues.push(`${where}: reintento sin ofrecimiento previo`);
    if (["reload", "foreground", "network_restored", "lookup_failed"].includes(step.event) && step.state !== state) {
      issues.push(`${where}: un suceso automático cambió el estado`);
    }

    const receipt = step.lookup?.status === "recorded" ? step.lookup.receipt : step.result?.receipt;
    if (receipt !== undefined) {
      issues.push(...receiptIssues(receipt, envelope).map((issue) => `${where}: ${issue}`));
      knownRev = Math.max(knownRev, receipt.appliedRev, step.lookup?.current?.rev ?? NEW_RESOURCE_REV);
      if (step.state !== "acknowledged") issues.push(`${where}: un acuse sin lectura vigente no confirma`);
    }
    if (step.lookup !== undefined && step.lookup.status !== "recorded" && step.state !== "uncertain") {
      issues.push(`${where}: sin acuse el pendiente sigue incierto`);
    }
    if (step.read !== undefined) {
      const reaches = step.read.rev >= knownRev && step.read.state !== "incomplete";
      if ((step.state === "confirmed") !== reaches) issues.push(`${where}: la confirmación no sigue a la lectura vigente`);
    }

    const mayRetry =
      step.lookup?.status === "absent" &&
      step.lookup.retryAllowed &&
      step.lookup.dedupScope !== null &&
      step.lookup.dedupScope === envelope.command.dedupScope &&
      capabilities.methodEnabled === true;
    if (step.retryOffered !== mayRetry) issues.push(`${where}: ofrecimiento de reintento ${step.retryOffered}, esperado ${mayRetry}`);

    state = step.state;
    offered = step.retryOffered;
  }
  return issues;
}

/**
 * Contraste de las lecturas tras un acuse (C8): la revisión conocida no retrocede y un detalle
 * incompleto no vale. NO es el controlador del cliente.
 */
function readStepIssues(scenario: ReadScenario): string[] {
  const issues: string[] = [];
  const current = scenario.lookup.current;
  const receiptRev = scenario.lookup.status === "recorded" ? scenario.lookup.receipt.appliedRev : NEW_RESOURCE_REV;
  let known = Math.max(receiptRev, current?.rev ?? NEW_RESOURCE_REV);
  if (scenario.knownRevAfterLookup !== known) issues.push("la revisión conocida tras la consulta no es la más reciente");
  for (const [index, step] of scenario.steps.entries()) {
    const where = `lectura ${index + 1}`;
    const read = step.read;
    const accepted = read.rev >= known && read.state !== "incomplete";
    known = Math.max(known, read.rev);
    const counted = accepted && read.state === "completed" ? doneWork(read.data.closure).length : 0;
    if (step.accepted !== accepted) issues.push(`${where}: aceptada ${step.accepted}, esperado ${accepted}`);
    if (step.knownRev !== known) issues.push(`${where}: revisión conocida ${step.knownRev}, esperada ${known}`);
    if (step.countedWorkSets !== counted) issues.push(`${where}: suma ${step.countedWorkSets} series, esperadas ${counted}`);
    if (step.state !== (accepted ? "confirmed" : "acknowledged")) issues.push(`${where}: estado ${step.state}`);
    if (step.next !== (accepted ? "none" : "read")) issues.push(`${where}: después cabe ${step.next}`);
  }
  return issues;
}

/** En qué se diferencian una versión y un borrador, por hueco y no por el orden de las filas. */
function reviewDifferences(base: PlanVersion, draft: PlanDraft) {
  const byId = (days: readonly PlanDay[]) =>
    new Map(days.flatMap((day) => day.slots.map((planSlot) => [`${day.dayId}/${planSlot.slotId}`, planSlot] as const)));
  const before = byId(base.days);
  const after = byId(draft.days);
  const ownBudget = draft.timeBudget ?? null;
  return {
    // Un borrador sin presupuesto propio no pide borrar la duración: no hay cambio de tiempo.
    time: ownBudget !== null && !isDeepStrictEqual(ownBudget, base.timeBudget ?? null),
    added: [...after.keys()].filter((id) => !before.has(id)).sort(),
    removed: [...before.keys()].filter((id) => !after.has(id)).sort(),
    changed: [...after.keys()].filter((id) => before.has(id) && !isDeepStrictEqual(after.get(id), before.get(id))).sort(),
  };
}

/**
 * Contraste de un escenario de RC-20 con sus dos instantáneas. NO es `applyPlanReview`, que
 * entrega Dominio: solo compone este ejemplo, donde los dos cambios de día se deciden juntos.
 */
function reviewScenarioIssues(
  base: PlanVersion,
  draft: PlanDraft,
  frozenDraftRev: Rev,
  topics: readonly ReviewTopic[],
  scenario: ReviewScenario,
): string[] {
  const issues: string[] = [];
  const decided = [...scenario.accepted, ...scenario.rejected];
  if (decided.length !== topics.length || !topics.every((topic) => decided.includes(topic))) {
    issues.push("las decisiones no cubren cada cambio una sola vez");
  }
  // Una propuesta sobre otra revisión del borrador no aplica nada.
  const applied = scenario.draftRevNow === frozenDraftRev ? scenario.accepted : [];
  const dayChanges = applied.filter((topic) => topic !== "time");
  if (dayChanges.length === 1) issues.push("este contraste no separa los dos cambios de día");
  const ownBudget = draft.timeBudget ?? null;
  const budget = applied.includes("time") && ownBudget !== null ? ownBudget : (base.timeBudget ?? null);
  const useful =
    budget === null || budget.changingRoomMinutes === null ? null : budget.declaredMinutes - budget.changingRoomMinutes;
  if (scenario.newVersion !== (applied.length > 0 ? base.plan.version + 1 : null)) {
    issues.push("la versión nueva no sigue a los cambios aplicados");
  }
  if (!isDeepStrictEqual(scenario.timeBudget, budget)) issues.push("el presupuesto vigente no es el esperado");
  if (scenario.usefulMinutes !== useful) issues.push("el tiempo útil no es lo declarado menos el vestuario, una sola vez");
  if (!isDeepStrictEqual(scenario.days, dayChanges.length > 0 ? draft.days : base.days)) {
    issues.push("los días vigentes no son los esperados");
  }
  return issues;
}

const CLOSURE_CASES = [partialClosure, confirmedPending, differentReps, timedPlanks, emptyClosure, zeroKgStaysZero] as const;

/**
 * Los casos que esta prueba ejecuta de verdad con funciones del producto. Un caso solo puede
 * declararse sin pendientes si está aquí.
 */
const EXECUTED_TODAY: Readonly<Record<string, { readonly name: string; readonly run: () => void }>> = {
  "RC-01": {
    name: "la referencia de 60 × 8 con RIR 2 da 80 kg con la fórmula de la regla",
    run: () => {
      const { weightKg, reps, rir } = estimatedMax.input.figures;
      assert.equal(estimateOneRepMax(weightKg, reps, rir), estimatedMax.expected.oneRepMaxKg);
      assert.equal(RULES["estimation.formula"].value.id, estimatedMax.expected.formula);
    },
  },
  "RC-02": {
    name: "6 repeticiones con RIR 2 dan 62,5 kg, redondeando hacia abajo al paso de la regla",
    run: () => {
      const { oneRepMaxKg, reps, rir } = loadForSixReps.input;
      const { stepKg, direction } = RULES["load.roundingStep"].value;
      const unrounded = loadForReps(oneRepMaxKg, reps, rir);
      assert.ok(unrounded !== null);
      assert.ok(Math.abs(unrounded - loadForSixReps.expected.unroundedKg) < 1e-9);
      const proposed = roundLoadDown(unrounded, stepKg);
      assert.equal(proposed, loadForSixReps.expected.proposedKg);
      assert.equal(direction, "down");
      assert.ok(proposed <= unrounded && unrounded - proposed < stepKg);
    },
  },
  "RC-03": {
    name: "el motor actual y la tabla provisional dan los aportes de la guía",
    run: () => {
      for (const step of pressContributions.expected) {
        const accounts = muscleAccounts(emptyWeek(), step.sets);
        const entries = Object.entries(step.sets) as [VariantId, number][];
        assert.equal(entries.reduce((sum, [, sets]) => sum + sets, 0), step.physicalSets);
        for (const [muscle, twelfths] of Object.entries(step.twelfths) as [MuscleId, number][]) {
          const fromEngine = (accounts[muscle].countable ?? 0) * TWELFTHS_PER_SET;
          const fromTable = entries.reduce((sum, [variant, sets]) => sum + sets * (CONTRIBUTIONS[variant][muscle] ?? 0), 0);
          assert.equal(fromEngine, twelfths, `motor actual · ${muscle}`);
          assert.equal(fromTable, twelfths, `tabla provisional · ${muscle}`);
        }
      }
    },
  },
  "RC-11": {
    name: "RIR 0 y RIR ausente dan resultados distintos, y ni el objetivo ni la percepción rellenan el hueco",
    run: () => {
      const { weightKg, reps } = rirAbsentIsNotZero.input;
      for (const example of rirAbsentIsNotZero.expected) {
        assert.equal(estimateOneRepMax(weightKg, reps, example.confirmedRir), example.oneRepMaxKg);
        if (example.confirmedRir !== null) continue;
        // Con el objetivo o con el mínimo percibido sí saldría una cifra: por eso no se copian.
        assert.notEqual(estimateOneRepMax(weightKg, reps, example.targetRir), example.oneRepMaxKg);
        if (example.perceived !== null && "rir" in example.perceived) {
          assert.notEqual(estimateOneRepMax(weightKg, reps, example.perceived.rir), example.oneRepMaxKg);
        }
      }
    },
  },
};

// ───────────────────────────── A · Lógica ejecutable hoy ─────────────────────────────

describe("P0 · A · lógica ejecutable hoy con las funciones del producto", () => {
  for (const [id, { name, run }] of Object.entries(EXECUTED_TODAY)) test(`${id}: ${name}`, run);

  test("regresión: la tabla provisional reproduce muscleAccounts() en las 38 variantes y los 15 músculos", () => {
    assert.equal(RULES["contribution.byVariant"].value.secondary / TWELFTHS_PER_SET, SECONDARY_WEIGHT);
    for (const exercise of EXERCISES) {
      const accounts = muscleAccounts(emptyWeek(), { [exercise.id]: 1 });
      for (const { id: muscle } of MUSCLES) {
        const countable = accounts[muscle].countable;
        const fromEngine = countable === null ? undefined : countable * TWELFTHS_PER_SET;
        assert.equal(CONTRIBUTIONS[exercise.id][muscle], fromEngine, `${exercise.id} · ${muscle}`);
      }
    }
  });

  test("RC-05 y RC-07: el motor actual deja 9 pendientes tras una serie y las rellena en bloque", () => {
    const first = partialClosure.input.positions[0].done;
    assert.ok(first !== null);
    let draft = engineDraft();
    draft = unwrap(recordSet(draft, "press_banca", { reps: first.reps, weightKg: first.weightKg, rir: first.rir }, first.completedAt));
    const planned = partialClosure.expected.totals.compliance?.planned ?? 0;
    assert.equal(pendingPlannedSets(draft), planned - partialClosure.expected.totals.workSets);

    draft = unwrap(completeAsPlanned(draft, at(50)));
    const fromEngine = draft.sets.map(({ exerciseId, reps, weightKg, rir, source }) => ({ exerciseId, reps, weightKg, rir, source }));
    const fromCase = confirmedPending.input.positions.map((p) => ({
      exerciseId: p.variant,
      reps: p.done?.reps,
      weightKg: p.done?.weightKg,
      rir: p.done?.rir,
      source: p.done?.source,
    }));
    assert.deepEqual(fromEngine, fromCase);
  });

  test("RC-10: la sesión v1 no admite un cierre sin series; el cierre vacío necesita el contrato nuevo", () => {
    const result = freezeDraft(engineDraft(), at(1));
    assert.equal(result.ok, false);
  });

  test("RC-09: la sesión v1 no tiene dónde guardar segundos", () => {
    const plankSet = timedPlanks.input.positions[0].done;
    assert.ok(plankSet !== null);
    const parsed = parseSetValues({ reps: plankSet.reps, weightKg: plankSet.weightKg, rir: plankSet.rir, seconds: plankSet.seconds });
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.values, { reps: null, weightKg: null, rir: null });
  });
});

// ───────────────────────────── B · Coherencia de contratos y reglas ─────────────────────────────

describe("P0 · B · coherencia de contratos y reglas", () => {
  test("las versiones tienen su forma y la tabla no está vacía", () => {
    assert.match(RULES_VERSION, /^reglas@[1-9]\d*$/);
    assert.match(CATALOG_VERSION, /^catalogo@[1-9]\d*$/);
    assert.ok(Number.isInteger(METHOD_CONTRACT_VERSION) && METHOD_CONTRACT_VERSION >= 1);
    assert.ok(RULE_KEYS.length > 0);
    assert.deepEqual([...RULE_KEYS], Object.keys(RULES));
    for (const key of RULE_KEYS) assert.match(key, /^[a-z][a-zA-Z0-9]*\.[a-z][a-zA-Z0-9]*$/, key);
  });

  test("cada regla tiene fuente, motivo, estado y uso coherentes; ninguna calibración pendiente se automatiza", () => {
    for (const key of RULE_KEYS) assert.deepEqual(ruleIssues(RULES[key]), [], key);
  });

  test("fallo inducido: el verificador de reglas rechaza reglas mal formadas", () => {
    const sound: MethodRule = { value: 2, unit: "sets", status: "guideline", use: "reference", sources: ["guia03:3"], reason: "Motivo de ejemplo de esta prueba." };
    assert.deepEqual(ruleIssues(sound), []);
    const broken: [string, MethodRule][] = [
      ["calibración pendiente automatizada", { ...sound, status: "uncalibrated", use: "enforced", pending: "Falta un dato." }],
      ["por calibrar sin decir qué falta", { ...sound, status: "uncalibrated", use: "off" }],
      ["orientativa aplicada como obligatoria", { ...sound, use: "enforced" }],
      ["sin valor y encendida", { ...sound, value: null }],
      ["sin motivo", { ...sound, reason: "" }],
      ["capítulo inexistente", { ...sound, sources: ["guia03:11"] }],
      ["rango invertido", { ...sound, value: { min: 8, max: 4 } }],
    ];
    for (const [label, rule] of broken) assert.notDeepEqual(ruleIssues(rule), [], label);
  });

  test("la tabla es inmutable en ejecución", () => {
    const rule = RULES["stimulus.relevantSets"] as { value: number };
    assert.throws(() => {
      rule.value = 3;
    }, TypeError);
    const row = CONTRIBUTIONS.press_banca as { pectoral?: number };
    assert.throws(() => {
      row.pectoral = 0;
    }, TypeError);
    assert.equal(RULES["stimulus.relevantSets"].value, 2);
  });

  test("la escala de aportes son los doceavos de 1, ⅔, ½, ¼ y 0, y cuadra con el ejemplo de la guía", () => {
    const fractions = [1, 2 / 3, 1 / 2, 1 / 4, 0];
    assert.equal(CONTRIBUTION_SCALE.length, fractions.length);
    CONTRIBUTION_SCALE.forEach((twelfths, index) => {
      assert.ok(Number.isInteger(twelfths));
      assert.ok(Math.abs(twelfths / TWELFTHS_PER_SET - fractions[index]) < 1e-12);
    });
    assert.equal(RULES["contribution.scale"].value, CONTRIBUTION_SCALE);
    // «Tres contribuciones de ⅔ o cuatro de ½» alcanzan el estímulo relevante de la regla.
    const relevant = RULES["stimulus.relevantSets"].value * TWELFTHS_PER_SET;
    assert.equal(3 * CONTRIBUTION_SCALE[1], relevant);
    assert.equal(4 * CONTRIBUTION_SCALE[2], relevant);
    const { primary, secondary } = RULES["contribution.byVariant"].value;
    assert.ok((CONTRIBUTION_SCALE as readonly number[]).includes(primary));
    assert.ok((CONTRIBUTION_SCALE as readonly number[]).includes(secondary));
  });

  test("los topes del formato son los del producto, no una copia", () => {
    assert.equal(RULES["limits.liveFormat"].value, LIVE_LIMITS);
    const seconds = RULES["limits.secondsPerSet"].value;
    assert.ok(Number.isInteger(seconds.min) && seconds.min >= 1 && seconds.max > seconds.min && seconds.step >= 1);
  });

  test("el catálogo es el de catalogo@1: si cambia una variante o sus grupos hay que subir la versión", () => {
    const text = EXERCISES.map((e) => [e.id, e.primaryGroup, ...e.secondaryGroups].join("|")).join("\n");
    const fingerprint = createHash("sha256").update(text).digest("hex");
    assert.equal(CATALOG_VERSION, "catalogo@1");
    assert.equal(EXERCISES.length, 38);
    assert.equal(fingerprint, "e5eb2c7359ccd0ca31d197cb0ab7c5722eebfbc604403aa5026a134b35ceb191");
    assert.deepEqual(Object.keys(CONTRIBUTIONS), EXERCISES.map((e) => e.id));
  });

  test("las listas cerradas no repiten valores y las causas de interfaz no pisan las heredadas ni los códigos de la API", () => {
    const lists: Record<string, readonly string[]> = {
      SET_UNITS,
      LOAD_MODES,
      RIR_SOURCES,
      RIR_PERCEPTION_ANSWERS,
      POSITION_KINDS,
      POSITION_ORIGINS,
      POSITION_STATES,
      CLOSURE_MODES,
      SESSION_STATES,
      DATA_PROVENANCES,
      PROPOSAL_DECISIONS,
      METHOD_LEVELS,
      DETAIL_LEVELS,
      INTERVIEW_STEPS,
      INTERVIEW_GOALS,
      SCHEDULE_KINDS,
      INTERVIEW_ANSWER_STATES,
      REFERENCE_KINDS,
      MEASURE_TYPES,
      OPERATION_KINDS,
      OPERATION_OUTCOMES,
      LOOKUP_STATUSES,
      METHOD_API_ERROR_CODES,
      PENDING_OPERATION_STATES,
      METHOD_INTERFACE_CAUSES,
      RULE_STATUSES,
      RULE_USES,
      RULE_UNITS,
      CASE_AREAS,
    };
    for (const [name, values] of Object.entries(lists)) {
      assert.ok(values.length > 0, name);
      assert.equal(new Set(values).size, values.length, name);
    }
    const inherited: readonly SessionFailureReason[] = [
      "unavailable",
      "blocked",
      "invalid",
      "conflict",
      "mismatch",
      "limit",
      "unauthorized",
      "not_found",
    ];
    const apiCodes: readonly string[] = METHOD_API_ERROR_CODES;
    for (const cause of METHOD_INTERFACE_CAUSES) {
      assert.ok(!(inherited as readonly string[]).includes(cause), cause);
      assert.ok(!apiCodes.includes(cause), cause);
    }
    // Los códigos de la API llevan el nombre del servidor: no quedan alias de la primera entrega.
    for (const alias of ["stale", "appointment_taken", "outdated_client"]) {
      assert.ok(!apiCodes.includes(alias) && !(METHOD_INTERFACE_CAUSES as readonly string[]).includes(alias), alias);
    }
    for (const code of ["revision_conflict", "occurrence_conflict", "client_outdated"]) assert.ok(apiCodes.includes(code), code);
  });

  test("procedencia y estado son ejes distintos, y el estado añade «incompleta» a los dos de la sesión v1", () => {
    assert.deepEqual([...SESSION_STATES], ["completed", "voided", "incomplete"]);
    assert.deepEqual([...DATA_PROVENANCES], ["method", "legacy"]);
    assert.ok(!SESSION_STATES.some((state) => (DATA_PROVENANCES as readonly string[]).includes(state)));
    assert.deepEqual([...LOOKUP_STATUSES], ["recorded", "absent", "unknown"]);
  });

  test("hay un ejemplo de datos por cada escritura, y anular y borrar no llevan cuerpo", () => {
    assert.deepEqual(Object.keys(OPERATION_EXAMPLES), [...OPERATION_KINDS]);
    for (const kind of OPERATION_KINDS) {
      assert.match(kind, /^(?:POST|PUT|DELETE) \/[a-zA-Z{}/]+$/, kind);
      const withoutBody = kind.startsWith("DELETE ") || kind.endsWith("/void");
      assert.equal(OPERATION_EXAMPLES[kind] === null, withoutBody, kind);
    }
    assert.equal(SELF_RESOURCE_ID, "self");
  });

  test("ningún dato que se envía lleva titular; solo lo guarda la copia local de la operación", () => {
    assert.deepEqual(keysNamed(OPERATION_EXAMPLES, "owner"), []);
    for (const envelope of [envelopeA, envelopeB]) {
      assert.deepEqual(envelopeIssues(envelope), [], envelope.command.opId);
      assert.equal(envelope.owner, OWNER);
      assert.ok(!envelope.body.includes(OWNER));
    }
  });

  test("fallo inducido: se detecta un cuerpo con titular, unos bytes que no son la orden y un acuse de otra operación", () => {
    const withOwner = { ...envelopeA.command, data: { ...envelopeA.command.data, start: { ...envelopeA.command.data.start, owner: OWNER } } };
    const imposed: AnyOperationEnvelope = { ...envelopeA, command: withOwner, body: JSON.stringify(withOwner) };
    assert.ok(envelopeIssues(imposed).some((issue) => issue.includes("titular")));

    const edited: AnyOperationEnvelope = { ...envelopeA, body: JSON.stringify({ ...envelopeA.command, nonce: hex(9, 32) }) };
    assert.ok(envelopeIssues(edited).includes("los bytes guardados no son la orden"));

    assert.deepEqual(receiptIssues(receiptA, envelopeA), []);
    assert.notDeepEqual(receiptIssues(receiptB, envelopeA), []);
    assert.notDeepEqual(receiptIssues({ ...receiptA, appliedRev: NEW_RESOURCE_REV }, envelopeA), []);
  });

  test("un alta parte de la revisión 0, que no es un dato desconocido; toda revisión existente es positiva", () => {
    assert.equal(NEW_RESOURCE_REV, 0);
    for (const envelope of [envelopeA, envelopeB]) assert.equal(envelope.command.baseRev, NEW_RESOURCE_REV);
    assert.ok(correction.input.baseRev > NEW_RESOURCE_REV);
    assert.equal(correction.expected.sessionRev, correction.input.baseRev + 1);
    for (const receipt of [receiptA, receiptB]) assert.ok(receipt.appliedRev > NEW_RESOURCE_REV);
    assert.equal(planDraftExample.baseVersion, 0);
    assert.ok(proposalExample.base.version >= 1);
  });

  test("una lectura viva, una sin crear y una borrada no se confunden, y la borrada no conserva ninguna cifra", () => {
    assert.deepEqual(
      Object.values(measureReads).map((read) => readKind(read)),
      ["live", "not_created", "deleted"],
    );
    assert.equal(measureReads.notCreated.rev, NEW_RESOURCE_REV);
    assert.ok(measureReads.live.rev > NEW_RESOURCE_REV && measureReads.deleted.rev > NEW_RESOURCE_REV);
    assert.deepEqual(Object.keys(measureReads.deleted).sort(), ["data", "deleted", "rev"]);
    assert.deepEqual(keysNamed(measureReads.deleted, "value"), []);
    assert.ok(!("status" in measureExample));
  });

  test("la entrevista distingue respondida, «no lo sé», omitida, invalidada y sin preguntar, y un cero respondido es un dato", () => {
    const { step, answers } = interviewExample;
    assert.ok((INTERVIEW_STEPS as readonly string[]).includes(step) || step === "done");
    for (const key of Object.keys(answers)) assert.ok((INTERVIEW_STEPS as readonly string[]).includes(key), key);
    const states = Object.values(answers).map((answer) => answer.state);
    for (const state of INTERVIEW_ANSWER_STATES) assert.ok(states.includes(state), state);
    assert.equal(answers.preferences, undefined);
    assert.ok(answers.time?.state === "answered" && answers.time.value.changingRoomMinutes === 0);
    assert.ok(answers.avoid?.state === "answered" && answers.avoid.value.length === 0);
    assert.ok(answers.schedule?.state === "answered" && answers.schedule.value.kind !== "fixed_days");
    assert.ok(answers.schedule.value.sessionsPerWeek === null);
    assert.equal(INTERVIEW_STEPS[0], "level");
  });

  test("borrador, propuesta y decisiones comparten plan, versión de partida e identificadores", () => {
    const slots = planDraftExample.days.flatMap((day) => day.slots);
    assert.deepEqual(slots.map((slot) => slot.slotId), dayPositions(0).map((p) => p.slotId));
    assert.equal(new Set(slots.map((slot) => slot.slotId)).size, slots.length);
    const decisions = OPERATION_EXAMPLES["POST /plans/{planId}/decisions"];
    assert.equal(decisions.proposalId, proposalExample.proposalId);
    assert.deepEqual(decisions.base, proposalExample.base);
    const changes = new Map(proposalExample.changes.map((change) => [change.changeId, change]));
    const accepted = new Set(decisions.decisions.filter((d) => d.decision === "accepted").map((d) => d.changeId));
    for (const { changeId } of decisions.decisions) assert.ok(changes.has(changeId), changeId);
    for (const id of accepted) for (const dependency of changes.get(id)?.dependsOn ?? []) assert.ok(accepted.has(dependency), `${id} → ${dependency}`);
    for (const reason of proposalExample.changes.flatMap((change) => change.reasons)) assert.ok((RULE_KEYS as readonly string[]).includes(reason), reason);
  });

  test("la propuesta fija una revisión existente del borrador, y el presupuesto de un plan puede faltar", () => {
    assert.ok(Number.isInteger(proposalExample.draftRev) && proposalExample.draftRev > NEW_RESOURCE_REV);
    // La revisión del borrador y la versión del plan son contadores distintos.
    assert.notEqual(proposalExample.draftRev, proposalExample.base.version);
    assert.equal(OPERATION_EXAMPLES["POST /plans/{planId}/proposals"].draftRev, proposalExample.draftRev);
    // Ausente o `null` = el plan no trae referencia de tiempo propia. Ninguno de los dos es un presupuesto.
    const contents: readonly PlanContent[] = [planDraftExample, { ...planDraftExample, timeBudget: null }, reviewBase];
    assert.deepEqual(contents.map((content) => "timeBudget" in content), [false, true, true]);
    assert.deepEqual(contents.map((content) => content.timeBudget ?? null), [null, null, usefulTime.input]);
    // El presupuesto del plan tiene la forma del del perfil: lo declarado y, aparte, el vestuario.
    assert.deepEqual(Object.keys(reviewBase.timeBudget ?? {}).sort(), ["changingRoomMinutes", "declaredMinutes"]);
  });

  test("la posición heredada se enlaza con su fila v1 por el índice original, también tras una corrección", () => {
    assert.deepEqual(legacyLinkIssues(legacyPositions), []);
    assert.deepEqual(positionIssues(legacyPositions), []);
    const change: SetCorrection = { sessionId: SESSION_A, positionId: legacyId(1), baseSetRev: 1, correctedAt: at(600), changes: { reps: 10 } };
    const after = withCorrection(legacyPositions, change);
    assert.deepEqual(legacyLinkIssues(after), []);
    assert.deepEqual(after.map((p) => [p.positionId, p.done?.v1Index]), legacyPositions.map((p) => [p.positionId, p.done?.v1Index]));
    assert.deepEqual(after.map((p) => p.done?.rev), [1, 2, 1]);
    assert.equal(after[1].done?.completedAt, legacyPositions[1].done?.completedAt);
    // Fallo inducido: numerar por el orden en pantalla (desde 1) rompe el enlace.
    const renumbered = legacyPositions.map((p) => ({ ...p, positionId: legacyId(p.ordinal) }));
    assert.notDeepEqual(legacyLinkIssues(renumbered), []);
  });
});

// ───────────────────────────── C · Coherencia de los casos ─────────────────────────────

describe("P0 · C · coherencia de los casos de referencia (no es lógica de Dominio ni del cliente)", () => {
  test("cada caso tiene identificador propio, fuente válida y sus áreas pendientes declaradas", () => {
    assert.equal(new Set(ALL_CASES.map((c) => c.id)).size, ALL_CASES.length);
    for (const c of ALL_CASES) {
      assert.match(c.id, /^RC-\d{2}$/);
      assert.deepEqual(sourceIssues(c.sources), [], c.id);
      assert.equal(new Set(c.pendingOn).size, c.pendingOn.length, c.id);
      for (const area of c.pendingOn) assert.ok((CASE_AREAS as readonly string[]).includes(area), c.id);
      assert.ok(c.title.length > 0 && c.subject.length > 0, c.id);
    }
  });

  test("solo figura sin pendientes el caso que esta prueba ejecuta con una función del producto", () => {
    const declared = ALL_CASES.filter((c) => c.pendingOn.length === 0).map((c) => c.id);
    assert.deepEqual(declared, Object.keys(EXECUTED_TODAY));
  });

  test("los cierres de ejemplo cumplen el contrato y sus cifras cuadran con sus propias series", () => {
    for (const c of CLOSURE_CASES) {
      assert.deepEqual(closureIssues(c.input), [], c.id);
      assert.deepEqual(contrastTotals(c.input), c.expected.totals, c.id);
      assert.equal(v1Rows(c.input), c.expected.v1Rows, c.id);
    }
    assert.deepEqual(closureIssues(freeClosure), []);
    assert.equal(contrastTotals(freeClosure).compliance, null);
  });

  test("fallo inducido: el contraste detecta una cifra que no cuadra y una serie por tiempo con repeticiones", () => {
    const [first, ...rest] = partialClosure.input.positions;
    assert.ok(first.done !== null);
    const heavier = { ...partialClosure.input, positions: [{ ...first, done: { ...first.done, weightKg: 70 } }, ...rest] };
    assert.notDeepEqual(contrastTotals(heavier), partialClosure.expected.totals);

    const [plankPosition] = timedPlanks.input.positions;
    assert.ok(plankPosition.done !== null);
    const invented = [{ ...plankPosition, done: { ...plankPosition.done, reps: 1 } }];
    assert.notDeepEqual(positionIssues(invented), []);
  });

  test("RC-04: el vestuario se resta una sola vez", () => {
    const { declaredMinutes, changingRoomMinutes } = usefulTime.input;
    assert.ok(changingRoomMinutes !== null && changingRoomMinutes <= declaredMinutes);
    assert.equal(usefulTime.expected.usefulMinutes + changingRoomMinutes, declaredMinutes);
  });

  test("RC-06: la corrección cambia el peso de la misma serie y nada más", () => {
    const { closure: before, correction: change } = correction.input;
    const after: SessionClosure = { ...before, positions: withCorrection(before.positions, change) };
    assert.deepEqual(closureIssues(after), []);
    assert.deepEqual(contrastTotals(after), correction.expected.totals);
    const [original] = before.positions;
    const [corrected] = after.positions;
    assert.equal(change.positionId, original.positionId);
    assert.equal(change.baseSetRev, original.done?.rev);
    assert.equal(corrected.done?.rev, correction.expected.setRev);
    assert.equal(corrected.done?.completedAt, correction.expected.completedAt);
    assert.equal(original.done?.weightKg, correction.expected.previousWeightKg);
    assert.deepEqual(Object.keys(change.changes), ["weightKg"]);
    assert.equal(contrastTotals(after).workSets, contrastTotals(before).workSets);
  });

  test("RC-07 y RC-08: mismas diez posiciones; solo cambian las repeticiones hechas en el press", () => {
    const planned = confirmedPending.input.positions;
    const actual = differentReps.input.positions;
    assert.deepEqual(actual.map((p) => p.target), planned.map((p) => p.target));
    const changed = actual.filter((p, index) => p.done?.reps !== planned[index].done?.reps);
    assert.deepEqual(changed.map((p) => [p.variant, p.done?.reps]), [["press_banca", 9], ["press_banca", 8]]);
  });

  test("RC-09 y RC-10: una sesión por tiempo no es un cierre vacío", () => {
    assert.equal(timedPlanks.input.mode, "complete");
    assert.equal(emptyClosure.input.mode, "empty");
    assert.ok(timedPlanks.expected.totals.workSets > 0);
    for (const p of timedPlanks.input.positions) {
      assert.deepEqual([p.done?.weightKg, p.done?.reps, p.done?.seconds], [null, null, 30]);
    }
    assert.equal(emptyClosure.expected.countsHabitDay, true);
    assert.equal(emptyClosure.expected.totals.compliance?.planned, emptyClosure.input.positions.length);
  });

  test("RC-09, RC-10 y RC-19: un recuento vacío conocido es 0, y «sin dato» queda para lo que no se puede comparar", () => {
    // Ninguna serie: todo son ceros conocidos.
    assert.deepEqual(
      [emptyClosure.expected.totals.workSets, emptyClosure.expected.totals.workSeconds, emptyClosure.expected.totals.tonnageKg],
      [0, 0, 0],
    );
    // Series hechas y ninguna con carga comparable: el tonelaje no se sabe.
    assert.equal(timedPlanks.expected.totals.tonnageKg, null);
    assert.equal(timedPlanks.expected.totals.tonnageCoverage.counted, 0);
    // Una serie con 0 kg explícitos entra en el tonelaje y suma 0.
    const [zero] = zeroKgStaysZero.input.positions;
    assert.equal(zero.done?.weightKg, 0);
    assert.equal(zeroKgStaysZero.expected.totals.tonnageKg, 0);
    assert.deepEqual(zeroKgStaysZero.expected.totals.tonnageCoverage, { counted: 1, of: 1 });
    // Fallo inducido: la misma serie sin dato de carga ya no cuenta, y el tonelaje pasa a no saberse.
    assert.ok(zero.done !== null);
    const unknownLoad = { ...zeroKgStaysZero.input, positions: [{ ...zero, done: { ...zero.done, weightKg: null } }] };
    assert.equal(contrastTotals(unknownLoad).tonnageKg, null);
  });

  test("RC-12: la omitida conserva su número y queda en el denominador", () => {
    const { positions } = skippedStaysSkipped.input;
    const { ordinals, states, compliance } = skippedStaysSkipped.expected;
    assert.deepEqual(positionIssues(positions), []);
    assert.deepEqual(positions.map((p) => p.ordinal), ordinals);
    positions.forEach((p, index) => {
      if (p.state !== "pending") assert.equal(states[index], p.state, `posición ${p.ordinal}`);
    });
    assert.equal(compliance.planned, positions.length);
    assert.equal(compliance.done, states.filter((state) => state === "done").length);
  });

  test("RC-13: ningún paso suma un envío salvo enviar y reintentar a mano, y un acuse no confirma sin la lectura vigente", () => {
    const { envelope, capabilities } = uncertainClosure.input;
    const { receiptRecovered, absentWithGuarantee, absentWithoutGuarantee, retryKeepsBytes } = uncertainClosure.expected;
    for (const steps of [receiptRecovered, absentWithGuarantee, absentWithoutGuarantee]) {
      assert.deepEqual(pendingStepIssues(steps, envelope, capabilities), []);
    }
    assert.equal(receiptRecovered.filter((step) => step.retryOffered).length, 0);
    assert.equal(absentWithoutGuarantee.filter((step) => step.retryOffered).length, 0);
    assert.equal(absentWithGuarantee.at(-1)?.event, "manual_retry");
    assert.equal(retryKeepsBytes, true);
    const statuses = [...receiptRecovered, ...absentWithGuarantee].flatMap((step) => (step.lookup ? [step.lookup.status] : []));
    for (const status of LOOKUP_STATUSES) assert.ok(statuses.includes(status), status);
    assert.equal(receiptRecovered.at(-1)?.state, "confirmed");
  });

  test("fallo inducido: el contraste de RC-13 detecta un reenvío automático, un reintento sin garantía y una confirmación sin lectura", () => {
    const { envelope, capabilities } = uncertainClosure.input;
    const { receiptRecovered, absentWithoutGuarantee } = uncertainClosure.expected;
    const resent = receiptRecovered.map((step) => (step.event === "reload" ? { ...step, wireSends: 2 } : step));
    assert.notDeepEqual(pendingStepIssues(resent, envelope, capabilities), []);
    const unguarded = absentWithoutGuarantee.map((step) => (step.event === "lookup" ? { ...step, retryOffered: true } : step));
    assert.notDeepEqual(pendingStepIssues(unguarded, envelope, capabilities), []);
    const early = receiptRecovered.map((step) => (step.lookup?.status === "recorded" ? { ...step, state: "confirmed" as const } : step));
    assert.notDeepEqual(pendingStepIssues(early, envelope, capabilities), []);
  });

  test("RC-14: tres identidades distintas, dos sesiones comparten fecha y la cita repetida viene de otro navegador", () => {
    const { attempts, restart } = independentIdentities.input;
    const { recorded, refused, habitDates } = independentIdentities.expected;
    assert.equal(new Set(attempts.map((a) => a.opId)).size, attempts.length);
    assert.equal(new Set(attempts.map((a) => a.sessionId)).size, attempts.length);
    assert.equal(new Set(attempts.map((a) => a.habitDate)).size, 1);
    const kept = attempts.filter((a) => recorded.includes(a.opId));
    const occurrences = kept.map((a) => a.occurrenceId).filter((id) => id !== null);
    assert.equal(new Set(occurrences).size, occurrences.length);
    assert.deepEqual([...recorded, ...refused.map((r) => r.opId)].sort(), attempts.map((a) => a.opId).sort());
    assert.deepEqual(habitDates, [...new Set(kept.map((a) => a.habitDate))]);
    for (const refusal of refused) {
      assert.ok((METHOD_API_ERROR_CODES as readonly string[]).includes(refusal.code));
      assert.equal(refusal.state, "conflict");
      assert.equal(refusal.copyKept, true);
      const attempt = attempts.find((a) => a.opId === refusal.opId);
      const winner = kept.find((a) => a.occurrenceId === attempt?.occurrenceId);
      assert.ok(attempt !== undefined && winner !== undefined);
      assert.notEqual(attempt.browser, winner.browser);
    }
    // La reserva local solo protege el navegador que ya empezó esa cita.
    assert.ok(attempts.some((a) => a.browser === restart.browser && a.occurrenceId === restart.occurrenceId));
    assert.deepEqual(independentIdentities.expected.restart, { allowed: false, wireSends: 0 });
  });

  test("RC-15: el mismo RIR estima o no según de dónde sale, y la regla está apagada", () => {
    assert.equal(RULES["estimation.bulkTargetRirFeeds"].value, false);
    const [visible, bulk] = bulkTargetRir.input;
    assert.deepEqual([visible.weightKg, visible.reps, visible.rir], [bulk.weightKg, bulk.reps, bulk.rir]);
    assert.deepEqual([visible.rirSource, bulk.rirSource], ["visible", "bulk_target"]);
    assert.deepEqual(bulkTargetRir.expected[0], { feedsEstimate: true, oneRepMaxKg: estimatedMax.expected.oneRepMaxKg });
    assert.deepEqual(bulkTargetRir.expected[1], { feedsEstimate: false, oneRepMaxKg: null });
  });

  test("RC-16: cada pendiente se resuelve con su propia operación, en orden inverso, sin envíos y sin tocar la sesión abierta", () => {
    const { pendings, active, order } = pendingsOutOfOrder.input;
    const { steps, activeAfter, announcementsDuringActive, countedSessions, habitDates } = pendingsOutOfOrder.expected;
    assert.deepEqual(steps.map((step) => step.opId), order);
    assert.deepEqual([...order].reverse(), pendings.map((envelope) => envelope.command.opId));
    const sessions = [...pendings.map((envelope) => envelope.resourceId), active.start.sessionId];
    assert.equal(new Set(sessions).size, sessions.length);
    for (const step of steps) {
      const envelope = pendings.find((candidate) => candidate.command.opId === step.opId);
      assert.ok(envelope !== undefined && step.lookup.status === "recorded");
      assert.deepEqual(receiptIssues(step.lookup.receipt, envelope), []);
      assert.equal(step.read.sessionId, envelope.resourceId);
      assert.ok(step.read.rev >= Math.max(step.lookup.receipt.appliedRev, step.lookup.current?.rev ?? 0));
      assert.equal(step.read.state, step.lookup.current?.state);
      assert.equal(step.state, "confirmed");
      assert.equal(step.countedWorkSets, step.read.state === "completed" ? doneWork(step.read.data.closure).length : 0);
      assert.equal(step.newSends, 0);
    }
    // Un acuse en la revisión 1 es compatible con una anulación posterior: confirma y no suma.
    const voided = steps.find((step) => step.read.state === "voided");
    assert.ok(voided !== undefined && voided.lookup.status === "recorded");
    assert.ok(voided.read.rev > voided.lookup.receipt.appliedRev);
    assert.deepEqual(countedSessions, steps.filter((step) => step.countedWorkSets > 0).map((step) => step.read.sessionId));
    assert.deepEqual(habitDates, [HABIT_DATE]);
    // La sesión abierta: una serie hecha, descanso en marcha y un texto a medio escribir, intactos.
    assert.deepEqual(activeAfter, active);
    assert.deepEqual(positionIssues(active.positions), []);
    assert.equal(active.positions.filter((p) => p.done !== null).length, 1);
    assert.deepEqual(active.positions.map((p) => p.adjustment), [null, { weightKg: "62," }]);
    assert.ok(active.rest !== null);
    assert.equal(announcementsDuringActive, 0);
    assert.ok(!pendings.some((envelope) => envelope.command.data.start.occurrenceId === active.start.occurrenceId));
  });

  test("RC-17: la revisión conocida no retrocede, un detalle atrasado o incompleto no suma y solo cabe volver a leer", () => {
    const { envelope, receipt } = revisionNeverGoesBack.input;
    const { voidedLater, incompleteDetail, retryOffered, copyKept } = revisionNeverGoesBack.expected;
    assert.deepEqual(receiptIssues(receipt, envelope), []);
    for (const scenario of [voidedLater, incompleteDetail]) {
      assert.deepEqual(readStepIssues(scenario), []);
      assert.equal(scenario.lookup.retryAllowed, false);
      assert.equal(scenario.steps.at(-1)?.state, "confirmed");
    }
    // El ejemplo del acuerdo: acuse en 1, vigente anulada en 3 y un detalle completo de la 2.
    assert.equal(receipt.appliedRev, 1);
    assert.deepEqual(voidedLater.lookup.current, { sessionId: SESSION_A, rev: 3, state: "voided" });
    const [late] = voidedLater.steps;
    assert.deepEqual([late.read.rev, late.read.state, late.accepted, late.countedWorkSets], [2, "completed", false, 0]);
    assert.equal(voidedLater.steps.reduce((sum, step) => sum + step.countedWorkSets, 0), 0);
    assert.equal(incompleteDetail.steps[0].read.state, "incomplete");
    assert.equal(retryOffered, false);
    assert.equal(copyKept, true);
  });

  test("fallo inducido: el contraste de RC-17 detecta que se acepte el detalle atrasado o que se sume uno incompleto", () => {
    const { voidedLater, incompleteDetail } = revisionNeverGoesBack.expected;
    const [late, ...afterLate] = voidedLater.steps;
    const acceptedLate: ReadScenario = { ...voidedLater, steps: [{ ...late, accepted: true, state: "confirmed", countedWorkSets: 1, next: "none" }, ...afterLate] };
    assert.notDeepEqual(readStepIssues(acceptedLate), []);
    const [partial, ...afterPartial] = incompleteDetail.steps;
    const countedPartial: ReadScenario = { ...incompleteDetail, steps: [{ ...partial, countedWorkSets: 1 }, ...afterPartial] };
    assert.notDeepEqual(readStepIssues(countedPartial), []);
    const wentBack: ReadScenario = { ...voidedLater, knownRevAfterLookup: 1 };
    assert.notDeepEqual(readStepIssues(wentBack), []);
  });

  test("RC-18: con lectura habilitada y escritura apagada no sale ningún envío, y la respuesta tardía se concilia como un acuse", () => {
    const { capabilities, envelope, before } = readableNotEnabled.input;
    const { allowed, refused, lateResponse, absentWhileDisabled, writersEnabled } = readableNotEnabled.expected;
    assert.deepEqual([capabilities.methodReadable, capabilities.methodEnabled], [true, false]);
    assert.equal(writersEnabled, false);
    assert.deepEqual([...allowed, ...refused].sort(), [...PENDING_ACTIONS].sort());
    assert.ok(!allowed.some((action) => action === "send" || action === "manual_retry"));
    for (const steps of [lateResponse, absentWhileDisabled]) {
      assert.deepEqual(pendingStepIssues(steps, envelope, capabilities, before), []);
      for (const step of steps) assert.deepEqual([step.wireSends, step.retryOffered], [before.wireSends, false]);
    }
    assert.equal(lateResponse[0].result?.outcome, "created");
    assert.equal(lateResponse.at(-1)?.state, "confirmed");
    // La consulta por sí sola permitiría repetir; lo impide que la escritura no esté habilitada.
    const [absent] = absentWhileDisabled;
    assert.ok(absent.lookup?.status === "absent" && absent.lookup.retryAllowed);
    const enabled = { ...capabilities, methodEnabled: true };
    assert.notDeepEqual(pendingStepIssues(absentWhileDisabled, envelope, enabled, before), []);
  });
  test("RC-20: tres cambios independientes sobre una revisión concreta del borrador; rechazar acortar conserva los 60 minutos", () => {
    const { base, draft, draftRev, proposalId, draftsWithoutTime, profile } = draftReview.input;
    const expected = draftReview.expected;
    const { acceptTwo, acceptAll, rejectAll, draftChangedElsewhere, withoutOwnTime } = expected;
    // La propuesta fija el plan, la versión de partida y la revisión exacta del borrador.
    assert.deepEqual(expected.proposal, { proposalId, base: base.plan, draftRev });
    assert.ok(Number.isInteger(draftRev) && draftRev > NEW_RESOURCE_REV);
    assert.deepEqual([draft.planId, draft.baseVersion], [base.plan.planId, base.plan.version]);
    // Tres diferencias, cada una con un destino estable que no depende del orden de las filas.
    const differences = { time: true, added: ["dia-a/s4"], removed: [], changed: ["dia-a/s2"] };
    assert.deepEqual(reviewDifferences(base, draft), differences);
    const reordered = { ...draft, days: draft.days.map((day) => ({ ...day, slots: [...day.slots].reverse() })) };
    assert.deepEqual(reviewDifferences(base, reordered), differences);
    assert.equal(new Set(expected.topics).size, 3);
    for (const scenario of [acceptTwo, acceptAll, rejectAll, draftChangedElsewhere]) {
      assert.deepEqual(reviewScenarioIssues(base, draft, draftRev, expected.topics, scenario), []);
    }
    // Se aceptan dos: el tiempo conserva el valor anterior y el vestuario se resta una sola vez.
    assert.deepEqual([acceptTwo.accepted.length, acceptTwo.rejected], [2, ["time"]]);
    assert.equal(acceptTwo.newVersion, base.plan.version + 1);
    assert.equal(acceptTwo.timeBudget?.declaredMinutes, 60);
    assert.equal(acceptTwo.usefulMinutes, usefulTime.expected.usefulMinutes);
    assert.notEqual(acceptTwo.usefulMinutes, 60 - 2 * 15);
    // Aceptar el tiempo es un cambio expreso del plan: el perfil no se toca.
    assert.equal(acceptAll.timeBudget?.declaredMinutes, 50);
    assert.deepEqual(expected.profile, profile);
    assert.equal(expected.profile.timeBudget?.declaredMinutes, 60);
    // Rechazarlo todo, o decidir sobre un borrador que ya cambió, deja el mismo plan sin cambios parciales.
    for (const unchanged of [rejectAll, draftChangedElsewhere]) {
      assert.deepEqual([unchanged.newVersion, unchanged.timeBudget, unchanged.days], [null, base.timeBudget, base.days]);
    }
    assert.notEqual(draftChangedElsewhere.draftRevNow, draftRev);
    assert.equal(draftChangedElsewhere.draftRevAfter, draftChangedElsewhere.draftRevNow);
    // Sin presupuesto propio en el borrador, ausente o `null`, no hay cambio de tiempo y la duración sigue.
    assert.deepEqual(draftsWithoutTime.map((withoutTime) => "timeBudget" in withoutTime), [false, true]);
    for (const withoutTime of draftsWithoutTime) {
      assert.equal(withoutTime.timeBudget ?? null, null);
      assert.deepEqual(reviewDifferences(base, withoutTime), { ...differences, time: false });
      assert.deepEqual(reviewScenarioIssues(base, withoutTime, draftRev, withoutOwnTime.topics, withoutOwnTime.outcome), []);
    }
    assert.equal(withoutOwnTime.outcome.timeBudget?.declaredMinutes, 60);
  });

  test("fallo inducido: el contraste de RC-20 detecta una propuesta antigua aplicada, un tiempo rechazado que se aplica, el vestuario descontado dos veces y una duración borrada por ausencia", () => {
    const { base, draft, draftRev, draftsWithoutTime } = draftReview.input;
    const { topics, acceptTwo, draftChangedElsewhere, withoutOwnTime } = draftReview.expected;
    const shortened = { timeBudget: draft.timeBudget ?? null, usefulMinutes: 35 };
    const staleApplied = { ...draftChangedElsewhere, ...shortened, newVersion: 2, days: draft.days };
    assert.notDeepEqual(reviewScenarioIssues(base, draft, draftRev, topics, staleApplied), []);
    assert.notDeepEqual(reviewScenarioIssues(base, draft, draftRev, topics, { ...acceptTwo, ...shortened }), []);
    assert.notDeepEqual(reviewScenarioIssues(base, draft, draftRev, topics, { ...acceptTwo, usefulMinutes: 30 }), []);
    const erased = { ...withoutOwnTime.outcome, timeBudget: null, usefulMinutes: null };
    assert.notDeepEqual(reviewScenarioIssues(base, draftsWithoutTime[0], draftRev, withoutOwnTime.topics, erased), []);
  });
});

// ───────────────────────────── D · Pendiente ─────────────────────────────

const AREA_LABELS: Readonly<Record<CaseArea, string>> = { domain: "Dominio", client: "el cliente", server: "el servidor" };
const AREA_LIST = new Intl.ListFormat("es", { type: "conjunction" });

describe("P0 · D · pendiente: salida esperada fijada, función por llegar", () => {
  for (const c of ALL_CASES) {
    if (c.pendingOn.length === 0) continue;
    const owners = AREA_LIST.format(c.pendingOn.map((area) => AREA_LABELS[area]));
    test.todo(`${c.id} · pendiente de ${owners} · ${c.title} — ${c.subject}`);
  }
});
