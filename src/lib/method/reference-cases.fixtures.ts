// Entradas y salidas de referencia de P0. Importarlas no registra pruebas.
import type { SetSource } from "../live-session.ts";
import type { ExerciseCounts, MuscleId } from "../training-model.ts";
import { CATALOG_VERSION, METHOD_CONTRACT_VERSION, NEW_RESOURCE_REV } from "./contracts.ts";
import type {
  AnyOperationEnvelope,
  ClosureMode,
  DoneSet,
  EffectiveSession,
  IsoInstant,
  LoadMode,
  LocalDate,
  MethodApiErrorCode,
  MethodCapabilities,
  MethodProfile,
  OperationCommand,
  OperationEnvelope,
  OperationReceipt,
  OperationResult,
  Owner,
  PendingOperationState,
  PlanDay,
  PlanDraft,
  PlanProposal,
  PlanSlot,
  PlanVersion,
  PositionState,
  ReceiptLookup,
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
import { RULES, RULES_VERSION } from "./rules.ts";
import type { RuleSource } from "./rules.ts";

// ───────────────────────────── Forma de un caso ─────────────────────────────

export const CASE_AREAS = ["domain", "client", "server"] as const;
/** Quién implementa lo que un caso espera: Dominio, el cliente o el servidor. */
export type CaseArea = (typeof CASE_AREAS)[number];

export interface ReferenceCase<Input, Expected> {
  readonly id: string;
  readonly title: string;
  readonly sources: readonly RuleSource[];
  /**
   * Áreas que quedan por verificar fuera de la prueba unitaria. El lanzador de
   * integración toma estos casos y exige una ejecución en navegador por cada ID.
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

export const OWNER: Owner = "u:atleta-de-prueba";
export const SESSION_A = "0b9f3c1e-6d3a-4f56-8a7e-2c1d9e4b7a10";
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
export const PLAN_ID = "plan-de-prueba";
const STARTED_AT: IsoInstant = "2026-12-03T17:00:00.000Z"; // jueves 3 de diciembre, 18:00 en Madrid
export const HABIT_DATE: LocalDate = "2026-12-03";
export const at = (minutes: number): IsoInstant => new Date(Date.parse(STARTED_AT) + minutes * 60_000).toISOString();

export const figures = (over: Partial<SetFigures> = {}): SetFigures => ({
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

export function position(ordinal: number, spec: PositionSpec): SessionPosition {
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

export function closure(positions: readonly SessionPosition[], mode: ClosureMode, over: Partial<SessionStart> = {}): SessionClosure {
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
export const DAY = [
  { variant: "press_banca", sets: 4, weightKg: 60, reps: 10 },
  { variant: "remo_con_barra", sets: 4, weightKg: 40, reps: 10 },
  { variant: "curl_barra", sets: 2, weightKg: 10, reps: 10 },
] as const;

/** Las diez posiciones del día con las `doneCount` primeras hechas: la primera a mano y el resto en bloque. */
export function dayPositions(doneCount: number, repsDone: readonly number[] = []): SessionPosition[] {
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
export const hex = (n: number, length: number): string => n.toString(16).padStart(length, "0");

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
  subject: "estimateOneRepMax(weightKg, reps, rir) y series añadidas por la referencia en el historial.",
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
  pendingOn: [],
  subject: "Tiempo útil del plan: lo declarado menos el vestuario, restado una sola vez (regla time.usefulMinutes).",
  input: { declaredMinutes: 60, changingRoomMinutes: 15 },
  expected: { usefulMinutes: 45 },
};

const partialClosure: ReferenceCase<SessionClosure, ClosureExpectation> = {
  id: "RC-05",
  title: "Cierre parcial: 1 de 10 series y 600 kg",
  sources: ["guia03:10", "acuerdos:4"],
  pendingOn: [],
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
  pendingOn: ["server"],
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
  pendingOn: [],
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
  pendingOn: [],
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
  pendingOn: [],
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
  pendingOn: [],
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
  pendingOn: [],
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
export const freeClosure = closure(
  [position(1, { variant: "remo_con_barra", target: { weightKg: 40, reps: 10 }, extra: true, done: { minute: 5, source: "tap", v1Index: 0 } })],
  "complete",
  { sessionId: SESSION_B, occurrenceId: null, origin: { kind: "free" }, plannedAtStart: null },
);
export const envelopeA = closeEnvelope(1, OP_A, partialClosure.input);
export const envelopeB = closeEnvelope(2, OP_B, freeClosure);
export const receiptA = receiptFor(envelopeA, 1);
export const receiptB = receiptFor(envelopeB, 1);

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

export interface PendingStep {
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
  pendingOn: [],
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

export interface ReadScenario {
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

export const PENDING_ACTIONS = ["lookup", "read", "send", "manual_retry"] as const;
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
  pendingOn: [],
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
export const reviewBase: PlanVersion = {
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
export type ReviewTopic = "time" | "arms" | "row";

export interface ReviewScenario {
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
  pendingOn: ["client", "server"],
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

/** Grupo D de P0. Se registra una sola vez, en tests/integration/data.mjs. */
export const INTEGRATION_CASES = Object.values(REFERENCE_CASES).filter(c => c.pendingOn.length > 0);
