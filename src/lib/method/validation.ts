/** Validación de datos del método. La identidad y el estado vigente se comprueban fuera. */
import { LIVE_LIMITS as limits, parseSetValues } from "../live-session.ts";
import { EQUIPMENT, exerciseById } from "../training-exercises.ts";
import { MUSCLES, weekFromInput } from "../training-model.ts";
import { isWeekday, scheduleConflict } from "./agenda.ts";
import {
  CATALOG_VERSION, DATA_PROVENANCES, DETAIL_LEVELS, INTERVIEW_GOALS, INTERVIEW_STEPS,
  LOAD_MODES, MEASURE_TYPES, METHOD_LEVELS, NEW_RESOURCE_REV, OCCURRENCE_STATUSES, POSITION_KINDS,
  POSITION_STATES, REFERENCE_KINDS, SET_UNITS,
} from "./contracts.ts";
import type {
  ClosureMode, CurrentPlanRead, Occurrence, OccurrenceState, OperationData, OperationKind, PlanDay,
  PlanDraft, PlanRef, PlanSlot, RirPerception, SessionClosure, SessionPosition, SessionRead, SessionStart,
  SetFigures, SetUnit, TimeBudget, VariantId,
} from "./contracts.ts";
import { RULE_KEYS, RULES, RULES_VERSION } from "./rules.ts";

type Fields = Record<string, unknown>;

// Solo objetos de datos. No ejecutar getters ni aceptar claves no declaradas en subobjetos.
function fields(value: unknown, required: string, optional = ""): value is Fields {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  const names = required ? required.split(" ") : [];
  const allowed = optional ? names.concat(optional.split(" ")) : names;
  return names.every(k => Object.hasOwn(value, k)) && Reflect.ownKeys(value).every(k => {
    const d = Object.getOwnPropertyDescriptor(value, k);
    return typeof k === "string" && allowed.includes(k) && d?.enumerable && "value" in d;
  });
}

function list<T>(x: unknown, check: (v: unknown) => v is T): x is T[];
function list(x: unknown, check: (v: unknown) => boolean): x is unknown[];
function list(x: unknown, check: (v: unknown) => boolean): boolean {
  if (!Array.isArray(x) || Object.getPrototypeOf(x) !== Array.prototype || Reflect.ownKeys(x).length !== x.length + 1) return false;
  for (let i = 0; i < x.length; i++) {
    const d = Object.getOwnPropertyDescriptor(x, i);
    if (!d?.enumerable || !("value" in d) || !check(d.value)) return false;
  }
  return true;
}

const distinct = (xs: readonly unknown[]) => new Set(xs).size === xs.length;
const unique = (x: unknown, valid: (v: unknown) => boolean) => list(x, valid) && distinct(x);
const oneOf = <T>(xs: readonly T[], x: unknown): x is T => xs.some(v => v === x);
const positive = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) > 0;
const natural = (n: unknown): n is number => n === 0 || positive(n);
const text = (x: unknown): x is string => typeof x === "string" && x.trim().length > 0 && !x.includes("\0");
const id = (v: unknown): v is string => text(v) && !/\s/u.test(v);
const variant = (v: unknown): v is VariantId => exerciseById(v) !== null;
const equipment = (x: unknown) => unique(x, v => oneOf(EQUIPMENT, v));
const reasons = (x: unknown) => unique(x, v => oneOf(RULE_KEYS, v));
const date = (x: unknown): x is string => weekFromInput(x) !== null;

export function validInstant(x: unknown): x is string {
  return typeof x === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(x) &&
    date(x.slice(0, 10)) && Number.isFinite(Date.parse(x)) &&
    new Date(x).toISOString().slice(0, 19) === x.slice(0, 19);
}

function calendar(zone: string) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" });
}
const defaultCalendar = calendar(RULES["habit.day"].value.defaultZone);

export function habitDateAt(instant: string, zone: string = RULES["habit.day"].value.defaultZone): string | null {
  if (!validInstant(instant) || !text(zone) || /^[+-]/.test(zone)) return null;
  try {
    const format = zone === RULES["habit.day"].value.defaultZone ? defaultCalendar : calendar(zone);
    const result = format.format(new Date(instant));
    return date(result) ? result : null;
  } catch {
    return null;
  }
}

export function validBudget(v: unknown): v is TimeBudget {
  return fields(v, "declaredMinutes changingRoomMinutes") && positive(v.declaredMinutes) &&
    (v.changingRoomMinutes === null || (natural(v.changingRoomMinutes) && v.changingRoomMinutes <= v.declaredMinutes));
}

function interviewValue(step: string, x: unknown): boolean {
  switch (step) {
    case "level": return oneOf(METHOD_LEVELS, x);
    case "goals": return Array.isArray(x) && x.length > 0 && unique(x, v => oneOf(INTERVIEW_GOALS, v));
    case "priorities": return fields(x, "muscles variants") &&
      unique(x.muscles, m => MUSCLES.some(row => row.id === m)) && unique(x.variants, variant);
    case "equipment": return equipment(x);
    case "preferences":
    case "avoid": return unique(x, variant);
    case "references": return unique(x, id);
    case "schedule":
      if (fields(x, "kind weekdays") && x.kind === "fixed_days") {
        return Array.isArray(x.weekdays) && x.weekdays.length > 0 && unique(x.weekdays, isWeekday);
      }
      return fields(x, "kind sessionsPerWeek") && (x.kind === "variable_shifts" || x.kind === "when_possible") &&
        (x.sessionsPerWeek === null || isWeekday(x.sessionsPerWeek));
    case "time": return validBudget(x);
    default: return false;
  }
}

function interview(v: unknown): boolean {
  return fields(v, "step answers") && (v.step === "done" || oneOf(INTERVIEW_STEPS, v.step)) &&
    fields(v.answers, "", INTERVIEW_STEPS.join(" ")) && Object.entries(v.answers).every(([step, a]) =>
      (fields(a, "state") && (a.state === "unknown" || a.state === "skipped")) ||
      (fields(a, "state value") && ((a.state === "answered" && interviewValue(step, a.value)) ||
        (a.state === "invalidated" && (a.value === null || interviewValue(step, a.value))))));
}

const figuresKeys = "reps weightKg rir seconds";
const secondsLimit = RULES["limits.secondsPerSet"].value;
const seconds = (x: unknown) => positive(x) && x >= secondsLimit.min && x <= secondsLimit.max && x % secondsLimit.step === 0;
const rest = (x: unknown) => x === null || (natural(x) && x <= limits.restMaxSec && x % limits.restStepSec === 0);
const validRir = (v: unknown) => v !== null && parseSetValues({ reps: null, weightKg: null, rir: v }).ok;

function figures(v: unknown, unit: SetUnit, more = ""): v is SetFigures {
  return fields(v, figuresKeys + (more ? " " + more : "")) && parseSetValues(v).ok &&
    (unit === "reps" ? v.seconds === null : v.reps === null && seconds(v.seconds));
}

function target(v: unknown, unit: SetUnit) {
  return figures(v, unit, "restSec") && "restSec" in v && rest(v.restSec);
}

function planRef(v: unknown): v is PlanRef {
  return fields(v, "planId version") && id(v.planId) && positive(v.version);
}

export function validSlot(v: unknown): v is PlanSlot {
  return fields(v, "slotId ordinal kind variant unit loadMode target") && id(v.slotId) && positive(v.ordinal) &&
    oneOf(POSITION_KINDS, v.kind) && variant(v.variant) && oneOf(SET_UNITS, v.unit) &&
    oneOf(LOAD_MODES, v.loadMode) && target(v.target, v.unit);
}

/** Cada variante prevista o usada consume una plaza. Una sustitución mantiene su origen. */
export function withinLimits(rows: readonly (PlanSlot | SessionPosition)[]): boolean {
  const counts = new Map<string, number>();
  const planned = new Map<string, number>();
  for (const row of rows) {
    const count = (counts.get(row.variant) ?? 0) + 1;
    if (count > limits.setsPerExerciseMax) return false;
    counts.set(row.variant, count);
    if ("plannedVariant" in row && row.plannedVariant) {
      const startCount = (planned.get(row.plannedVariant) ?? 0) + 1;
      if (startCount > limits.targetSetsMax) return false;
      planned.set(row.plannedVariant, startCount);
      if (!counts.has(row.plannedVariant)) counts.set(row.plannedVariant, 0);
    }
  }
  return counts.size <= limits.planMax;
}

export function validDay(v: unknown): v is PlanDay {
  return fields(v, "dayId name slots", "weekday") && id(v.dayId) && text(v.name) &&
    (!Object.hasOwn(v, "weekday") || v.weekday === null || isWeekday(v.weekday)) && list(v.slots, validSlot) &&
    distinct(v.slots.map(s => s.slotId)) && distinct(v.slots.map(s => s.ordinal)) && withinLimits(v.slots);
}

function planDraft(v: unknown): v is PlanDraft {
  return fields(v, "planId baseVersion origin rulesVersion catalogVersion profileRev reasons days", "timeBudget weeklyFrequency") &&
    id(v.planId) && natural(v.baseVersion) && v.rulesVersion === RULES_VERSION && v.catalogVersion === CATALOG_VERSION &&
    ((v.origin === "manual" && v.profileRev === null) || (v.origin === "method" && positive(v.profileRev))) &&
    (!Object.hasOwn(v, "timeBudget") || v.timeBudget === null || validBudget(v.timeBudget)) &&
    (!Object.hasOwn(v, "weeklyFrequency") || v.weeklyFrequency === null || isWeekday(v.weeklyFrequency)) &&
    reasons(v.reasons) && list(v.days, validDay) && distinct(v.days.map(day => day.dayId)) &&
    distinct(v.days.flatMap(day => day.slots.map(slot => slot.slotId)));
}

/** Coherencia interna de una lectura. Cuenta, reservas y revisión más reciente pertenecen al lector. */
export function validateCurrentPlanRead(value: unknown): value is CurrentPlanRead {
  try {
    if (!fields(value, "rev data occurrences agenda")) return false;
    const { rev, data, occurrences, agenda } = value;
    if (data === null) {
      return rev === NEW_RESOURCE_REV && agenda === null && Array.isArray(occurrences) &&
        occurrences.length === 0 && list(occurrences, () => true);
    }
    if (!positive(rev) || !fields(data, "plan parentVersion acceptedAt origin rulesVersion catalogVersion profileRev reasons days",
      "timeBudget weeklyFrequency") || !fields(agenda, "anchorDate states") || !date(agenda.anchorDate)) return false;
    const { plan, parentVersion, acceptedAt, ...content } = data;
    if (!planRef(plan) || !natural(parentVersion) || parentVersion >= plan.version || !validInstant(acceptedAt)) return false;
    const draft = { ...content, planId: plan.planId, baseVersion: parentVersion };
    if (!planDraft(draft) || scheduleConflict(draft)) return false;
    const days = new Set(draft.days.map(day => day.dayId));
    if (!list(occurrences, (o): o is Occurrence => fields(o, "occurrenceId plan dayId date") && id(o.occurrenceId) &&
      planRef(o.plan) && o.plan.planId === plan.planId && o.plan.version === plan.version &&
      id(o.dayId) && days.has(o.dayId) && date(o.date)) ||
      !list(agenda.states, (s): s is OccurrenceState => fields(s, "occurrenceId status") &&
        id(s.occurrenceId) && oneOf(OCCURRENCE_STATUSES, s.status))) return false;
    const unmatched = new Set(occurrences.map(o => o.occurrenceId));
    return unmatched.size === occurrences.length && agenda.states.length === unmatched.size &&
      agenda.states.every(s => unmatched.delete(s.occurrenceId));
  } catch {
    return false;
  }
}

function proposal(v: unknown): boolean {
  if (!fields(v, "proposalId base draftRev changes") || !id(v.proposalId) || !planRef(v.base) ||
    !positive(v.draftRev) || !list(v.changes, (c): c is { changeId: string; dependsOn: string[] } =>
      fields(c, "changeId summary reasons dependsOn decision") && id(c.changeId) && text(c.summary) &&
      reasons(c.reasons) && unique(c.dependsOn, id) && c.decision === "pending") || !v.changes.length) return false;
  // Orden topológico sin recursión. También rechaza dependencias inexistentes o cíclicas.
  const degrees = new Map(v.changes.map(c => [c.changeId, c.dependsOn.length]));
  if (degrees.size !== v.changes.length) return false;
  const followers = new Map<string, string[]>();
  const ready: string[] = [];
  for (const change of v.changes) {
    if (!change.dependsOn.length) ready.push(change.changeId);
    for (const parent of change.dependsOn) {
      if (!followers.has(parent)) followers.set(parent, []);
      followers.get(parent)!.push(change.changeId);
    }
  }
  for (const parent of ready) {
    for (const child of followers.get(parent) ?? []) {
      const remaining = degrees.get(child)! - 1;
      degrees.set(child, remaining);
      if (!remaining) ready.push(child);
    }
  }
  return ready.length === degrees.size;
}

function decisions(v: unknown): boolean {
  return fields(v, "proposalId base decisions") && id(v.proposalId) && planRef(v.base) &&
    list(v.decisions, (d): d is { changeId: string } => fields(d, "changeId decision") &&
      id(d.changeId) && (d.decision === "accepted" || d.decision === "rejected")) &&
    v.decisions.length > 0 && distinct(v.decisions.map(d => d.changeId));
}

export function validPerception(v: unknown): v is RirPerception {
  if (fields(v, "answer answeredAt")) return validInstant(v.answeredAt) && (v.answer === "unknown" || v.answer === "skipped");
  return fields(v, "answer rir answeredAt") && validInstant(v.answeredAt) &&
    ((v.answer === "value" && validRir(v.rir)) || (v.answer === "at_least" && v.rir === 4));
}

function validStart(v: unknown, legacy: boolean): v is SessionStart {
  if (!fields(v, "sessionId occurrenceId startedAt startZone habitDate origin rulesVersion catalogVersion plannedAtStart") ||
    !id(v.sessionId) || !validInstant(v.startedAt) || !text(v.startZone) || !date(v.habitDate) ||
    v.habitDate !== habitDateAt(v.startedAt, v.startZone) || v.catalogVersion !== CATALOG_VERSION ||
    v.rulesVersion !== (legacy ? null : RULES_VERSION)) return false;
  if (fields(v.origin, "kind")) return v.origin.kind === "free" && v.plannedAtStart === null && v.occurrenceId === null;
  return !legacy && fields(v.origin, "kind plan dayId") && v.origin.kind === "routine" &&
    planRef(v.origin.plan) && id(v.origin.dayId) && (v.occurrenceId === null || id(v.occurrenceId)) &&
    unique(v.plannedAtStart, id);
}

function position(v: unknown, start: SessionStart, until: number, original: boolean): v is SessionPosition {
  if (!fields(v, "positionId ordinal kind origin slotId plannedVariant variant unit loadMode target proposal adjustment state done perceived") ||
    !id(v.positionId) || !positive(v.ordinal) || !oneOf(POSITION_KINDS, v.kind) || !variant(v.variant) ||
    !oneOf(SET_UNITS, v.unit) || !oneOf(LOAD_MODES, v.loadMode) || !oneOf(POSITION_STATES, v.state) ||
    v.adjustment !== null || (v.target !== null && !target(v.target, v.unit)) ||
    (v.proposal !== null && !figures(v.proposal, v.unit))) return false;
  if (v.origin === "planned") {
    if (start.origin.kind !== "routine" || !id(v.slotId) || !variant(v.plannedVariant) || !v.target) return false;
  } else if (v.origin !== "extra" || v.plannedVariant !== null || v.slotId !== null) return false;
  const legacy = start.rulesVersion === null;
  if (v.state !== "done") return !legacy && v.done === null && v.perceived === null;
  const d = v.done;
  if (!fields(d, figuresKeys + " rev completedAt source rirSource v1Index") ||
    !figures(d, v.unit, "rev completedAt source rirSource v1Index") || !positive(d.rev) || (original && d.rev !== 1) ||
    !validInstant(d.completedAt) || Date.parse(d.completedAt) < Date.parse(start.startedAt) || Date.parse(d.completedAt) > until ||
    (d.source !== "tap" && d.source !== "plan")) return false;
  if (v.unit === "reps" && v.kind === "work" ? !natural(d.v1Index) : d.v1Index !== null) return false;
  if (legacy && (v.target !== null || v.proposal !== null || v.kind !== "work" || v.unit !== "reps" ||
    v.positionId !== "v1:" + d.v1Index || v.perceived !== null)) return false;
  if (!legacy && d.source === "plan" && (!v.proposal || !figures(v.proposal, v.unit) ||
    (d.rev === 1 && d.rir !== v.proposal.rir))) return false;
  if (d.rir === null) {
    if (d.rirSource !== null) return false;
  } else if (d.rirSource === "legacy") {
    if (!legacy) return false;
  } else if (d.rirSource === "bulk_target") {
    if (legacy || d.source !== "plan" || !v.proposal || !figures(v.proposal, v.unit) || v.proposal.rir !== d.rir) return false;
  } else if (d.rirSource !== "visible" || (d.rev === 1 && (legacy || d.source !== "tap"))) return false;
  return v.perceived === null || (validPerception(v.perceived) &&
    Date.parse(v.perceived.answeredAt) >= Date.parse(d.completedAt) && Date.parse(v.perceived.answeredAt) <= until);
}

export function closureMode(rows: readonly SessionPosition[]): ClosureMode {
  const work = rows.filter(p => p.kind === "work");
  if (!work.some(p => p.state === "done")) return "empty";
  return work.some(p => p.state !== "done" && (p.origin === "planned" || p.state === "pending")) ? "partial" : "complete";
}

function closure(v: unknown, legacy: boolean, original: boolean): v is SessionClosure {
  if (!fields(v, "start closedAt mode endReason positions") || !validStart(v.start, legacy) ||
    !validInstant(v.closedAt) || (v.endReason !== null && !text(v.endReason))) return false;
  const start = v.start;
  const end = Date.parse(v.closedAt);
  if (end < Date.parse(start.startedAt) ||
    !list(v.positions, (p): p is SessionPosition => position(p, start, end, original))) return false;
  const rows = v.positions;
  if (!distinct(rows.map(p => p.positionId)) || !distinct(rows.map(p => p.ordinal)) ||
    !distinct(rows.flatMap(p => p.slotId === null ? [] : [p.slotId])) || !withinLimits(rows) ||
    v.mode !== closureMode(rows) || (legacy && !rows.length)) return false;
  const planned = new Set(rows.filter(p => p.kind === "work" && p.origin === "planned").map(p => p.positionId));
  if (planned.size !== (start.plannedAtStart?.length ?? 0) || start.plannedAtStart?.some(key => !planned.has(key))) return false;
  const indices = rows.flatMap(p => p.done?.v1Index == null ? [] : [p.done.v1Index]);
  return distinct(indices) && indices.every(i => i < indices.length);
}

export function validateSessionRead(v: unknown): v is SessionRead {
  if (!fields(v, "sessionId rev state data") || !id(v.sessionId) || !positive(v.rev)) return false;
  if (v.state === "incomplete" || v.state === "voided") return v.data === null;
  return v.state === "completed" && fields(v.data, "provenance closure") && oneOf(DATA_PROVENANCES, v.data.provenance) &&
    closure(v.data.closure, v.data.provenance === "legacy", false) && v.data.closure.start.sessionId === v.sessionId &&
    v.data.closure.positions.every(p => !p.done || p.done.rev <= Number(v.rev));
}

function correction(v: unknown): boolean {
  if (!fields(v, "sessionId positionId baseSetRev correctedAt changes") || !id(v.sessionId) || !id(v.positionId) ||
    !positive(v.baseSetRev) || !validInstant(v.correctedAt) || !fields(v.changes, "", figuresKeys) ||
    Object.keys(v.changes).length === 0) return false;
  const x = v.changes;
  if (Object.hasOwn(x, "seconds") && (!seconds(x.seconds) || Object.hasOwn(x, "reps"))) return false;
  return parseSetValues({ reps: null, weightKg: null, rir: null, ...x }).ok;
}

function reference(v: unknown): boolean {
  if (!fields(v, "referenceId kind variant loadMode date figures") || !id(v.referenceId) ||
    !oneOf(REFERENCE_KINDS, v.kind) || !variant(v.variant) || !oneOf(LOAD_MODES, v.loadMode) || !date(v.date)) return false;
  if (v.kind === "tested_max") return figures(v.figures, "reps") &&
    v.figures.weightKg !== null && v.figures.weightKg > 0 && (v.figures.reps === 1 || v.figures.reps === null) &&
    (v.figures.rir === 0 || v.figures.rir === null);
  return (figures(v.figures, "reps") && v.figures.reps !== null) || figures(v.figures, "seconds");
}

const operations: Record<OperationKind, (v: unknown) => boolean> = {
  "PUT /profile": v => fields(v, "level detail timeBudget equipment") &&
    oneOf(METHOD_LEVELS, v.level) && oneOf(DETAIL_LEVELS, v.detail) &&
    (v.timeBudget === null || validBudget(v.timeBudget)) && (v.equipment === null || equipment(v.equipment)),
  "PUT /interview": interview,
  "PUT /plans/{planId}/draft": planDraft,
  "POST /plans/{planId}/versions": v =>
    (fields(v, "action baseVersion draftRev", "renewBlock") && v.action === "accept" &&
      natural(v.baseVersion) && positive(v.draftRev) &&
      (!Object.hasOwn(v, "renewBlock") || (v.renewBlock === true && v.baseVersion > 0))) ||
    (fields(v, "action baseVersion restoreVersion") && v.action === "restore" && positive(v.baseVersion) &&
      positive(v.restoreVersion) && v.restoreVersion <= v.baseVersion),
  "POST /plans/{planId}/proposals": proposal,
  "POST /plans/{planId}/decisions": decisions,
  "POST /closures": v => closure(v, false, true),
  "POST /sessions/{sessionId}/corrections": correction,
  "POST /sessions/{sessionId}/void": v => v === null,
  "PUT /references/{id}": reference,
  "DELETE /references/{id}": v => v === null,
  "PUT /measures/{id}": v => fields(v, "measureId type measuredOn value unit origin") &&
    id(v.measureId) && oneOf(MEASURE_TYPES, v.type) && date(v.measuredOn) &&
    typeof v.value === "number" && Number.isFinite(v.value) && v.value > 0 &&
    v.unit === (v.type === "body_weight" ? "kg" : "cm") && (v.origin === "manual" || v.origin === "import"),
  "DELETE /measures/{id}": v => v === null,
};

export function validateOperationData<K extends OperationKind>(kind: K, data: unknown): data is OperationData[K] {
  try {
    return typeof kind === "string" && Object.hasOwn(operations, kind) && operations[kind](data);
  } catch {
    // Incluso un objeto no JSON con trampas de reflexión se rechaza sin bloquear al consumidor.
    return false;
  }
}
