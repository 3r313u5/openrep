/** Transiciones del entrenamiento. La capa de cliente confirma la escritura antes de avanzar. */
import { REST_EXTEND_SEC, parseSetValues } from "../live-session.ts";
import { weekFromInput } from "../training-model.ts";
import { CATALOG_VERSION } from "./contracts.ts";
import type {
  DoneSet, Occurrence, PlanSlot, PlanVersion, PositionAdjustment, RirPerception, SessionClosure, SessionPosition,
  SessionStart, SetFigures, SetUnit,
} from "./contracts.ts";
import { RULES, RULES_VERSION } from "./rules.ts";
import {
  closureMode, habitDateAt, validDay, validInstant, validPerception, validSlot, validateOperationData, withinLimits,
} from "./validation.ts";

export interface MethodDraft {
  start: SessionStart;
  positions: readonly SessionPosition[];
  rest: { afterPositionId: string; endsAt: string } | null;
}

export interface SessionInput {
  sessionId: string;
  startedAt: string;
  startZone?: string;
  plan?: PlanVersion;
  dayId?: string;
  occurrenceId?: string | null;
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new RangeError(message);
}

const figures = ({ reps, seconds, rir, weightKg }: SetFigures): SetFigures => ({ reps, seconds, rir, weightKg });

function fromSlot(slot: PlanSlot, extra: boolean): SessionPosition {
  return {
    positionId: slot.slotId, ordinal: slot.ordinal, kind: slot.kind, origin: extra ? "extra" : "planned",
    slotId: extra ? null : slot.slotId, plannedVariant: extra ? null : slot.variant, variant: slot.variant,
    unit: slot.unit, loadMode: slot.loadMode, target: { ...slot.target }, proposal: figures(slot.target),
    adjustment: null, state: "pending", done: null, perceived: null,
  };
}

export function startSession(input: SessionInput): MethodDraft {
  const { sessionId, startedAt, plan, dayId, occurrenceId = null, startZone = RULES["habit.day"].value.defaultZone } = input;
  const habitDate = habitDateAt(startedAt, startZone);
  check(habitDate, "Revisa la fecha y la zona de inicio.");
  const day = plan?.days.find(d => d.dayId === dayId);
  check(plan ? day && validDay(day) && plan.rulesVersion === RULES_VERSION && plan.catalogVersion === CATALOG_VERSION :
    dayId === undefined && occurrenceId === null, "Revisa el día de la rutina.");
  const positions = (day ? [...day.slots] : []).sort((a, b) => a.ordinal - b.ordinal).map(slot => fromSlot(slot, false));
  const start: SessionStart = {
    sessionId, occurrenceId, startedAt, startZone, habitDate, rulesVersion: RULES_VERSION, catalogVersion: CATALOG_VERSION,
    origin: plan && day ? { kind: "routine", plan: { ...plan.plan }, dayId: day.dayId } : { kind: "free" },
    plannedAtStart: plan ? positions.filter(p => p.kind === "work").map(p => p.positionId) : null,
  };
  check(validateOperationData("POST /closures", { start, closedAt: startedAt, mode: "empty", positions, endReason: null }),
    "No se puede iniciar con esos datos.");
  return { start, positions, rest: null };
}

/** Reprogramar una cita mantiene el ID aportado. La fecha real de hábito se fija al empezar. */
export function prepareOccurrence(occurrenceId: string, version: PlanVersion, dayId: string, date: string): Occurrence {
  check(occurrenceId && !/\s/.test(occurrenceId) && weekFromInput(date) && version.days.some(day => day.dayId === dayId),
    "Revisa la cita y su día.");
  return { occurrenceId, plan: { ...version.plan }, dayId, date };
}

export function startOccurrence(
  occurrence: Occurrence, plan: PlanVersion, input: Pick<SessionInput, "sessionId" | "startedAt" | "startZone">,
): MethodDraft {
  check(occurrence.plan.planId === plan.plan.planId && occurrence.plan.version === plan.plan.version &&
    weekFromInput(occurrence.date), "La cita corresponde a otra versión.");
  return startSession({ ...input, plan, occurrenceId: occurrence.occurrenceId, dayId: occurrence.dayId });
}

function get(draft: MethodDraft, id: string) {
  const p = draft.positions.find(p => p.positionId === id);
  check(p, "No se encuentra la serie.");
  return p;
}

function pending(draft: MethodDraft, id: string) {
  const p = get(draft, id);
  check(p.state === "pending", "La serie ya no está pendiente.");
  return p;
}

function replace(draft: MethodDraft, p: SessionPosition): MethodDraft {
  const positions = draft.positions.map(row => row.positionId === p.positionId ? p : row);
  check(withinLimits(positions), "Revisa el límite de ejercicios y series.");
  return { ...draft, positions };
}

export function addPosition(draft: MethodDraft, slot: PlanSlot): MethodDraft {
  check(validSlot(slot) && !draft.positions.some(p => p.positionId === slot.slotId), "Elige una serie nueva y válida.");
  const ordinal = Math.max(0, ...draft.positions.map(p => p.ordinal)) + 1;
  const positions = [...draft.positions, fromSlot({ ...slot, ordinal }, true)];
  check(withinLimits(positions), "Revisa el límite de ejercicios y series.");
  return { ...draft, positions };
}

export function setPositionState(draft: MethodDraft, id: string, state: "pending" | "removed" | "skipped"): MethodDraft {
  const p = get(draft, id);
  check(!p.done && ["pending", "removed", "skipped"].includes(state), "Deshaz primero la serie registrada.");
  return replace(draft, { ...p, state });
}

export function postponePosition(draft: MethodDraft, id: string): MethodDraft {
  const p = pending(draft, id);
  return { ...draft, positions: [...draft.positions.filter(row => row !== p), p] };
}

export type Replacement = Pick<PlanSlot, "variant" | "unit" | "loadMode" | "target">;

export function substitutePosition(draft: MethodDraft, id: string, replacement: Replacement): MethodDraft {
  const p = pending(draft, id);
  check(!p.adjustment, "Guarda o descarta primero la edición de la serie.");
  check(validSlot({ ...replacement, slotId: id, ordinal: p.ordinal, kind: p.kind }), "Revisa los datos de la sustitución.");
  const { variant, unit, loadMode, target } = replacement;
  return replace(draft, { ...p, variant, unit, loadMode, target: { ...target }, proposal: figures(target) });
}

export function proposePosition(draft: MethodDraft, id: string, proposal: SetFigures): MethodDraft {
  const p = pending(draft, id);
  check(validSlot({ slotId: id, ordinal: p.ordinal, kind: p.kind, variant: p.variant, unit: p.unit,
    loadMode: p.loadMode, target: { ...proposal, restSec: p.target?.restSec ?? null } }), "Revisa la propuesta.");
  return replace(draft, { ...p, proposal: figures(proposal) });
}

const editable = ["reps", "seconds", "weightKg", "rir"] as const;
function validEdit(edit: PositionAdjustment, unit: SetUnit): boolean {
  return typeof edit === "object" && !Array.isArray(edit) && Object.keys(edit).every(k =>
    editable.some(f => f === k) && k !== (unit === "seconds" ? "reps" : "seconds") && typeof Reflect.get(edit, k) === "string");
}

export function adjustPosition(draft: MethodDraft, id: string, adjustment: PositionAdjustment | null): MethodDraft {
  const p = pending(draft, id);
  check(adjustment === null || validEdit(adjustment, p.unit), "Revisa la unidad de la serie.");
  return replace(draft, { ...p, adjustment: adjustment && Object.keys(adjustment).length ? { ...adjustment } : null });
}

/** Una coma sin decimales sigue siendo una edición, aunque Number("62.") diera 62. */
export function previewSet(p: SessionPosition, rirVisible: boolean): SetFigures {
  const value = p.proposal ? figures(p.proposal) : { reps: null, seconds: null, weightKg: null, rir: null };
  value.rir = null;
  const edit = p.adjustment ?? {};
  check(validEdit(edit, p.unit), "Revisa la unidad.");
  for (const field of editable) {
    const raw = edit[field];
    if (raw === undefined) continue;
    const input = raw.trim();
    if (field === "rir" && !rirVisible) {
      check(!input, "Revisa el RIR antes de guardar.");
      continue;
    }
    check(!input || /^\d+(?:[.,]\d+)?$/.test(input), "Termina de escribir la cifra.");
    value[field] = input ? Number(input.replace(",", ".")) : null;
  }
  const limits = RULES["limits.secondsPerSet"].value;
  check(parseSetValues(value).ok && (p.unit === "seconds" ?
    value.reps === null && value.seconds !== null && Number.isInteger(value.seconds) &&
      value.seconds >= limits.min && value.seconds <= limits.max : value.seconds === null), "Revisa las cifras de la serie.");
  return value;
}

function record(p: SessionPosition, values: SetFigures, at: string, source: DoneSet["source"]): SessionPosition {
  return { ...p, state: "done", adjustment: null, done: {
    ...values, rev: 1, source, completedAt: at, v1Index: null,
    rirSource: values.rir === null ? null : source === "plan" ? "bulk_target" : "visible",
  } };
}

export function registerSet(draft: MethodDraft, id: string, completedAt: string, rirVisible: boolean): MethodDraft {
  const p = pending(draft, id);
  check(validInstant(completedAt) && Date.parse(completedAt) >= Date.parse(draft.start.startedAt), "Revisa la hora de registro.");
  const values = previewSet(p, rirVisible);
  const updated = replace(draft, record(p, values, completedAt, "tap"));
  const seconds = p.target?.restSec;
  return { ...updated, rest: seconds == null ? null : {
    afterPositionId: id, endsAt: new Date(Date.parse(completedAt) + seconds * 1000).toISOString(),
  } };
}

export function undoSet(draft: MethodDraft, id: string): MethodDraft {
  const p = get(draft, id);
  check(p.done, "Esa serie no está registrada.");
  const adjustment: PositionAdjustment = {};
  for (const field of editable) {
    if (field === (p.unit === "seconds" ? "reps" : "seconds")) continue;
    const value = p.done[field];
    adjustment[field] = value === null ? "" : String(value).replace(".", ",");
  }
  const updated = replace(draft, { ...p, state: "pending", done: null, perceived: null, adjustment });
  return draft.rest?.afterPositionId === id ? finishRest(updated) : updated;
}

export function answerRir(draft: MethodDraft, id: string, perceived: RirPerception): MethodDraft {
  const p = get(draft, id);
  check(p.done && validPerception(perceived) && Date.parse(perceived.answeredAt) >= Date.parse(p.done.completedAt),
    "Guarda la serie antes de responder.");
  return replace(draft, { ...p, perceived: { ...perceived } });
}

export function restSeconds(draft: MethodDraft, now: string): number | null {
  check(validInstant(now), "Revisa la hora.");
  return draft.rest ? Math.max(0, Math.ceil((Date.parse(draft.rest.endsAt) - Date.parse(now)) / 1000)) : null;
}

export function elapsedSeconds(draft: MethodDraft, id: string, now: string): number | null {
  const p = get(draft, id);
  check(validInstant(now), "Revisa la hora.");
  return p.done ? Math.max(0, Math.floor((Date.parse(now) - Date.parse(p.done.completedAt)) / 1000)) : null;
}

export function extendRest(draft: MethodDraft, now: string): MethodDraft {
  check(validInstant(now) && draft.rest, "No hay un descanso activo.");
  const base = Math.max(Date.parse(now), Date.parse(draft.rest.endsAt));
  return { ...draft, rest: { ...draft.rest, endsAt: new Date(base + REST_EXTEND_SEC * 1000).toISOString() } };
}

export function finishRest(draft: MethodDraft): MethodDraft {
  return { ...draft, rest: null };
}

export function nextAction(draft: MethodDraft, afterId: string) {
  const previous = get(draft, afterId);
  const pending = draft.positions.filter(p => p.state === "pending");
  const same = pending.find(p => p.variant === previous.variant);
  if (same) return { action: "register" as const, positionId: same.positionId };
  if (pending.length) return { action: "next" as const, positionId: pending[0].positionId };
  return { action: "review" as const, positionId: null };
}

export function reviewClosure(draft: MethodDraft) {
  const rows = draft.positions;
  return {
    done: rows.filter(p => p.state === "done"),
    pending: rows.filter(p => p.state === "pending" && !p.adjustment && p.proposal !== null),
    skipped: rows.filter(p => p.state === "skipped"),
    removed: rows.filter(p => p.state === "removed"),
    edited: rows.filter(p => p.adjustment !== null),
  };
}

export interface CloseOptions {
  closedAt: string;
  confirm?: readonly string[];
  excludeEdits?: readonly string[];
  confirmEmpty?: boolean;
  endReason?: string | null;
}

export function closeSession(draft: MethodDraft, options: CloseOptions): SessionClosure {
  const { closedAt, confirm = [], excludeEdits = [], confirmEmpty, endReason = null } = options;
  const review = reviewClosure(draft);
  const confirmed = new Set(confirm);
  const exclusions = new Set(excludeEdits);
  check(exclusions.size === excludeEdits.length && exclusions.size === review.edited.length &&
    review.edited.every(p => exclusions.has(p.positionId)), "Registra o excluye las ediciones pendientes.");
  check(confirmed.size === confirm.length && confirm.every(id => review.pending.some(p => p.positionId === id)),
    "Confirma solo las propuestas pendientes revisadas.");
  const positions = draft.positions.map(p => confirmed.has(p.positionId) ?
    record(p, figures(p.proposal!), closedAt, "plan") : { ...p, adjustment: null });
  // Un índice v1 solo existe al cerrar. Las altas en bloque conservan el orden visto en el empate.
  const projected = positions.filter(p => p.done && p.kind === "work" && p.unit === "reps")
    .sort((a, b) => Date.parse(a.done!.completedAt) - Date.parse(b.done!.completedAt));
  projected.forEach((p, index) => { p.done = { ...p.done!, v1Index: index }; });
  const mode = closureMode(positions);
  check(mode !== "empty" || confirmEmpty === true, "Confirma que quieres cerrar sin trabajo.");
  const closure = { start: draft.start, closedAt, endReason, mode, positions };
  check(validateOperationData("POST /closures", closure), "Revisa las series y las horas del cierre.");
  return structuredClone(closure);
}
