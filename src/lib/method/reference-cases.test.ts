/**
 * Set2Sweat · casos de referencia del método (paquete P0).
 *
 * Cada caso fija una entrada y la salida exacta que se espera. Este archivo es a la vez los datos
 * (`REFERENCE_CASES`, exportados para Dominio) y su prueba, y separa cuatro cosas distintas:
 *
 *   A · Lógica ejecutable hoy     una función que el producto ya tiene da la salida del caso.
 *   B · Coherencia de contratos   la tabla de reglas y las listas cerradas cumplen sus invariantes.
 *   C · Coherencia de los casos   las cifras de cada caso cuadran entre sí. El sumador de
 *                                 contraste de esta prueba NO es la lógica de Dominio.
 *   D · Pendiente de Dominio      `test.todo`: la salida esperada existe y la función aún no.
 *
 * Todos los datos son ficticios. Quien importe este archivo desde otra prueba registra también
 * estas comprobaciones en su proceso; por eso van agrupadas bajo «P0 ·».
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, test } from "node:test";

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
  DETAIL_LEVELS,
  LOAD_MODES,
  MEASURE_TYPES,
  METHOD_CONTRACT_VERSION,
  METHOD_FAILURE_REASONS,
  METHOD_LEVELS,
  PENDING_OPERATION_STATES,
  POSITION_KINDS,
  POSITION_ORIGINS,
  POSITION_STATES,
  REFERENCE_KINDS,
  REVIEW_DECISIONS,
  RIR_SOURCES,
  SESSION_READ_STATES,
  SET_UNITS,
} from "./contracts.ts";
import type {
  ClosureMode,
  DoneSet,
  IsoInstant,
  LoadMode,
  LocalDate,
  MethodFailureReason,
  Owner,
  PendingOperationState,
  PositionState,
  RirPerception,
  SessionClosure,
  SessionPosition,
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

/** `runs_today` = una función actual ya da `expected` · `pending_domain` = la función llega con Dominio. */
export type CaseAvailability = "runs_today" | "pending_domain";

export interface ReferenceCase<Input, Expected> {
  readonly id: string;
  readonly title: string;
  readonly sources: readonly RuleSource[];
  readonly availability: CaseAvailability;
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
    origin: "planned",
    slotId: `s${ordinal}`,
    plannedVariant: spec.variant,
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
    owner: OWNER,
    appointmentId: "cita-0001",
    startedAt: STARTED_AT,
    startZone: RULES["habit.day"].value.defaultZone,
    habitDate: HABIT_DATE,
    origin: { kind: "routine", plan: { planId: "plan-de-prueba", version: 1 }, dayId: "dia-a" },
    rulesVersion: RULES_VERSION,
    catalogVersion: CATALOG_VERSION,
    plannedAtStart: positions.filter((p) => p.origin === "planned" && p.kind === "work").map((p) => p.positionId),
    ...over,
  };
}

function closure(positions: readonly SessionPosition[], mode: ClosureMode, over: Partial<SessionStart> = {}): SessionClosure {
  return {
    start: sessionStart(positions, over),
    rev: 1,
    closedAt: at(55),
    mode,
    endReason: null,
    positions,
    status: "completed",
  };
}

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

// ───────────────────────────── Casos ─────────────────────────────

const estimatedMax: ReferenceCase<StrengthReference, { oneRepMaxKg: number; formula: string; addedSets: number }> = {
  id: "RC-01",
  title: "60 kg × 8 con RIR 2 da 80 kg de máximo estimado",
  sources: ["guia03:6", "acuerdos:4"],
  availability: "runs_today",
  subject: "estimateOneRepMax(weightKg, reps, rir). Que la referencia sume cero series queda para Dominio.",
  input: {
    referenceId: "ref-0001",
    owner: OWNER,
    rev: 1,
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
  availability: "runs_today",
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
  availability: "runs_today",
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
  availability: "pending_domain",
  subject: "Tiempo útil del plan: lo declarado menos el vestuario, restado una sola vez (regla time.usefulMinutes).",
  input: { declaredMinutes: 60, changingRoomMinutes: 15 },
  expected: { usefulMinutes: 45 },
};

const partialClosure: ReferenceCase<SessionClosure, ClosureExpectation> = {
  id: "RC-05",
  title: "Cierre parcial: 1 de 10 series y 600 kg",
  sources: ["guia03:10", "acuerdos:4"],
  availability: "pending_domain",
  subject: "Totales de la sesión efectiva a partir de un cierre.",
  input: closure(dayPositions(1), "partial"),
  expected: {
    totals: {
      workSets: 1,
      workSeconds: null,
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
  readonly sessionRev: number;
  readonly setRev: number;
  /** La fecha de ejecución no cambia. */
  readonly completedAt: IsoInstant;
  /** El valor anterior sigue trazable. */
  readonly previousWeightKg: number;
}

const correction: ReferenceCase<{ closure: SessionClosure; correction: SetCorrection }, CorrectionExpectation> = {
  id: "RC-06",
  title: "Corregir la serie a 62,5 kg: 625 kg en la misma serie",
  sources: ["guia03:10", "acuerdos:3"],
  availability: "pending_domain",
  subject: "Aplicar una corrección por revisión y recalcular solo sus derivados.",
  input: {
    closure: partialClosure.input,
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
  availability: "pending_domain",
  subject: "Totales tras confirmar en bloque. Las nueve llevan origen `plan` y comparten instante.",
  input: closure(dayPositions(10), "complete"),
  expected: {
    totals: {
      workSets: 10,
      workSeconds: null,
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
  availability: "pending_domain",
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
  availability: "pending_domain",
  subject: "Totales de series por tiempo: cuentan como series, sin tonelaje y sin filas en la sesión v1.",
  input: closure([plank(1), plank(2)], "complete", { sessionId: SESSION_B, appointmentId: null }),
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
  availability: "pending_domain",
  subject: "Cierre sin ninguna serie: suma la fecha y no crea cargas, estimaciones ni marcas.",
  input: closure(dayPositions(0), "empty", { sessionId: SESSION_C, appointmentId: "cita-0002" }),
  expected: {
    totals: {
      workSets: 0,
      workSeconds: null,
      tonnageKg: null,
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
  title: "RIR ausente no es RIR 0, y el objetivo no sustituye al valor confirmado",
  sources: ["guia03:8", "acuerdos:4"],
  availability: "runs_today",
  subject: "estimateOneRepMax con el RIR visible confirmado. Con `null` no hay estimación.",
  input: { weightKg: 60, reps: 8 },
  expected: [
    { targetRir: 2, confirmedRir: 2, perceived: null, oneRepMaxKg: 80 },
    { targetRir: 2, confirmedRir: 0, perceived: null, oneRepMaxKg: 76 },
    { targetRir: 2, confirmedRir: null, perceived: { answer: "unknown", answeredAt: at(6) }, oneRepMaxKg: null },
  ],
};

const skippedStaysSkipped: ReferenceCase<
  { positions: readonly SessionPosition[]; action: "confirm_pending" },
  { ordinals: readonly number[]; states: readonly PositionState[]; compliance: { done: number; planned: number } }
> = {
  id: "RC-12",
  title: "Una omitida no se rellena ni renumera al confirmar las pendientes",
  sources: ["guia03:5", "acuerdos:2"],
  availability: "pending_domain",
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

type PendingEvent =
  | "send"
  | "response_lost"
  | "reload"
  | "foreground"
  | "network_restored"
  | "check_fails"
  | "check_finds_receipt"
  | "check_finds_absent"
  | "manual_retry";

interface PendingStep {
  readonly event: PendingEvent;
  readonly state: PendingOperationState;
  /** Envíos acumulados de la operación. Una consulta no es un envío. */
  readonly wireSends: number;
  readonly retryAllowed: boolean;
}

const uncertainClosure: ReferenceCase<
  { operationId: string; dedupGuaranteeInForce: boolean },
  { acuseRecovered: readonly PendingStep[]; acuseAbsent: readonly PendingStep[]; retryKeepsOperationAndContent: boolean }
> = {
  id: "RC-13",
  title: "Cierre incierto: ningún reenvío automático y «Comprobar ahora» solo lee",
  sources: ["acuerdos:3"],
  availability: "pending_domain",
  subject: "Controlador de pendientes del cliente con el acuse del servidor.",
  input: { operationId: "op-0001", dedupGuaranteeInForce: true },
  expected: {
    acuseRecovered: [
      { event: "send", state: "queued", wireSends: 1, retryAllowed: false },
      { event: "response_lost", state: "uncertain", wireSends: 1, retryAllowed: false },
      { event: "reload", state: "uncertain", wireSends: 1, retryAllowed: false },
      { event: "foreground", state: "uncertain", wireSends: 1, retryAllowed: false },
      { event: "network_restored", state: "uncertain", wireSends: 1, retryAllowed: false },
      { event: "check_fails", state: "uncertain", wireSends: 1, retryAllowed: false },
      { event: "check_finds_receipt", state: "confirmed", wireSends: 1, retryAllowed: false },
    ],
    acuseAbsent: [
      { event: "send", state: "queued", wireSends: 1, retryAllowed: false },
      { event: "response_lost", state: "uncertain", wireSends: 1, retryAllowed: false },
      { event: "check_finds_absent", state: "uncertain", wireSends: 1, retryAllowed: true },
      { event: "manual_retry", state: "queued", wireSends: 2, retryAllowed: false },
    ],
    retryKeepsOperationAndContent: true,
  },
};

interface IdentityAttempt {
  readonly operationId: string;
  readonly sessionId: string;
  readonly appointmentId: string | null;
  readonly habitDate: LocalDate;
}

const independentIdentities: ReferenceCase<
  readonly IdentityAttempt[],
  { recorded: readonly string[]; refused: readonly { operationId: string; reason: MethodFailureReason }[]; habitDates: readonly LocalDate[] }
> = {
  id: "RC-14",
  title: "Sesión, cita y operación son identidades distintas; la fecha no identifica",
  sources: ["acuerdos:3"],
  availability: "pending_domain",
  subject: "Unicidad por titular: una por sesión y una por cita. Dos sesiones del mismo día suman un solo día.",
  input: [
    { operationId: "op-0001", sessionId: SESSION_A, appointmentId: "cita-0001", habitDate: HABIT_DATE },
    { operationId: "op-0002", sessionId: SESSION_B, appointmentId: null, habitDate: HABIT_DATE },
    { operationId: "op-0003", sessionId: SESSION_C, appointmentId: "cita-0001", habitDate: HABIT_DATE },
  ],
  expected: {
    recorded: ["op-0001", "op-0002"],
    refused: [{ operationId: "op-0003", reason: "appointment_taken" }],
    habitDates: [HABIT_DATE],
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
} as const;

const ALL_CASES = Object.values(REFERENCE_CASES) as readonly ReferenceCase<unknown, unknown>[];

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
    workSeconds: timed.length === 0 ? null : timed.reduce((sum, p) => sum + (p.done?.seconds ?? 0), 0),
    tonnageKg:
      inTonnage.length === 0 ? null : inTonnage.reduce((sum, p) => sum + (p.done?.weightKg ?? 0) * (p.done?.reps ?? 0), 0),
    tonnageCoverage: { counted: inTonnage.length, of: done.length },
    compliance: planned === null ? null : { done: done.filter((p) => planned.includes(p.positionId)).length, planned: planned.length },
    extras: done.filter((p) => p.origin === "extra").length,
  };
}

const v1Rows = (c: SessionClosure) => doneWork(c).filter((p) => p.done?.v1Index != null).length;

/** El cierre con una corrección aplicada, solo para el contraste de cifras del caso RC-06. */
function withCorrection(c: SessionClosure, change: SetCorrection): SessionClosure {
  return {
    ...c,
    rev: c.rev + 1,
    positions: c.positions.map((p) =>
      p.positionId === change.positionId && p.done !== null
        ? { ...p, done: { ...p.done, ...change.changes, rev: p.done.rev + 1 } }
        : p,
    ),
  };
}

const CLOSURE_CASES = [partialClosure, confirmedPending, differentReps, timedPlanks, emptyClosure] as const;

// ───────────────────────────── A · Lógica ejecutable hoy ─────────────────────────────

describe("P0 · A · lógica ejecutable hoy con las funciones del producto", () => {
  test("RC-01: la referencia de 60 × 8 con RIR 2 da 80 kg con la fórmula de la regla", () => {
    const { weightKg, reps, rir } = estimatedMax.input.figures;
    assert.equal(estimateOneRepMax(weightKg, reps, rir), estimatedMax.expected.oneRepMaxKg);
    assert.equal(RULES["estimation.formula"].value.id, estimatedMax.expected.formula);
  });

  test("RC-02: 6 repeticiones con RIR 2 dan 62,5 kg, redondeando hacia abajo al paso de la regla", () => {
    const { oneRepMaxKg, reps, rir } = loadForSixReps.input;
    const { stepKg, direction } = RULES["load.roundingStep"].value;
    const unrounded = loadForReps(oneRepMaxKg, reps, rir);
    assert.ok(unrounded !== null);
    assert.ok(Math.abs(unrounded - loadForSixReps.expected.unroundedKg) < 1e-9);
    const proposed = roundLoadDown(unrounded, stepKg);
    assert.equal(proposed, loadForSixReps.expected.proposedKg);
    assert.equal(direction, "down");
    assert.ok(proposed <= unrounded && unrounded - proposed < stepKg);
  });

  test("RC-03: el motor actual y la tabla provisional dan los aportes de la guía", () => {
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
  });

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

  test("RC-11: RIR 0 y RIR ausente dan resultados distintos, y el objetivo no rellena el hueco", () => {
    const { weightKg, reps } = rirAbsentIsNotZero.input;
    for (const example of rirAbsentIsNotZero.expected) {
      assert.equal(estimateOneRepMax(weightKg, reps, example.confirmedRir), example.oneRepMaxKg);
    }
    const hidden = rirAbsentIsNotZero.expected[2];
    assert.equal(hidden.confirmedRir, null);
    assert.notEqual(estimateOneRepMax(weightKg, reps, hidden.targetRir), hidden.oneRepMaxKg);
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

  test("las listas cerradas no repiten valores y los motivos de fallo nuevos no pisan los heredados", () => {
    const lists: Record<string, readonly string[]> = {
      SET_UNITS,
      LOAD_MODES,
      RIR_SOURCES,
      POSITION_KINDS,
      POSITION_ORIGINS,
      POSITION_STATES,
      CLOSURE_MODES,
      PENDING_OPERATION_STATES,
      SESSION_READ_STATES,
      METHOD_FAILURE_REASONS,
      REVIEW_DECISIONS,
      METHOD_LEVELS,
      DETAIL_LEVELS,
      REFERENCE_KINDS,
      MEASURE_TYPES,
      RULE_STATUSES,
      RULE_USES,
      RULE_UNITS,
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
    for (const reason of METHOD_FAILURE_REASONS) assert.ok(!(inherited as readonly string[]).includes(reason), reason);
  });
});

// ───────────────────────────── C · Coherencia de los casos ─────────────────────────────

describe("P0 · C · coherencia de los casos de referencia (no es lógica de Dominio)", () => {
  test("cada caso tiene identificador propio, fuente válida y disponibilidad declarada", () => {
    assert.equal(new Set(ALL_CASES.map((c) => c.id)).size, ALL_CASES.length);
    for (const c of ALL_CASES) {
      assert.match(c.id, /^RC-\d{2}$/);
      assert.deepEqual(sourceIssues(c.sources), [], c.id);
      assert.ok(c.availability === "runs_today" || c.availability === "pending_domain", c.id);
      assert.ok(c.title.length > 0 && c.subject.length > 0, c.id);
    }
  });

  test("los cierres de ejemplo cumplen el contrato y sus cifras cuadran con sus propias series", () => {
    for (const c of CLOSURE_CASES) {
      assert.deepEqual(closureIssues(c.input), [], c.id);
      assert.deepEqual(contrastTotals(c.input), c.expected.totals, c.id);
      assert.equal(v1Rows(c.input), c.expected.v1Rows, c.id);
    }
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
    const after = withCorrection(before, change);
    assert.deepEqual(closureIssues(after), []);
    assert.deepEqual(contrastTotals(after), correction.expected.totals);
    assert.equal(after.rev, correction.expected.sessionRev);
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

  test("RC-13: ningún paso suma un envío salvo enviar y reintentar a mano", () => {
    const { acuseRecovered, acuseAbsent } = uncertainClosure.expected;
    for (const steps of [acuseRecovered, acuseAbsent]) {
      let sends = 0;
      for (const step of steps) {
        if (step.event === "send" || step.event === "manual_retry") sends += 1;
        assert.equal(step.wireSends, sends, step.event);
        assert.ok((PENDING_OPERATION_STATES as readonly string[]).includes(step.state), step.event);
      }
      const retries = steps.filter((step) => step.event === "manual_retry");
      for (const retry of retries) assert.equal(steps[steps.indexOf(retry) - 1].retryAllowed, true);
    }
    assert.equal(acuseRecovered.filter((step) => step.retryAllowed).length, 0);
  });

  test("RC-14: tres identidades distintas, y dos sesiones comparten fecha", () => {
    const attempts = independentIdentities.input;
    const { recorded, refused, habitDates } = independentIdentities.expected;
    assert.equal(new Set(attempts.map((a) => a.operationId)).size, attempts.length);
    assert.equal(new Set(attempts.map((a) => a.sessionId)).size, attempts.length);
    assert.equal(new Set(attempts.map((a) => a.habitDate)).size, 1);
    const kept = attempts.filter((a) => recorded.includes(a.operationId));
    const appointments = kept.map((a) => a.appointmentId).filter((id) => id !== null);
    assert.equal(new Set(appointments).size, appointments.length);
    assert.deepEqual([...recorded, ...refused.map((r) => r.operationId)].sort(), attempts.map((a) => a.operationId).sort());
    assert.deepEqual(habitDates, [...new Set(kept.map((a) => a.habitDate))]);
  });
});

// ───────────────────────────── D · Pendiente de Dominio ─────────────────────────────

describe("P0 · D · pendiente de Dominio: salida esperada fijada, función por llegar", () => {
  for (const c of ALL_CASES) {
    if (c.availability === "pending_domain") test.todo(`${c.id} · ${c.title} — ${c.subject}`);
  }
});
