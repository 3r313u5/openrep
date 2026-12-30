import type { LoadMode, PositionAdjustment, SessionPosition, SessionStart, SetFigures } from "../../lib/method/contracts.ts";
import type { CurrentPlan, MethodState, Operation } from "../../lib/method-client/types.ts";
import { previewSet, reviewClosure, type MethodDraft } from "../../lib/method/session.ts";
import { exerciseById } from "../../lib/training-exercises.ts";
import { sessionPositionLabel } from "./position-labels.ts";

export type Field = keyof SetFigures;
export type Back = (close: () => void) => () => void;
export type Destination = { onPending: (id: string) => void; onSummary: (id: string) => void };

export const loadLabels: Record<LoadMode, string> = {
  total: "Peso total", per_side: "Peso por lado", bodyweight: "Lastre", unknown: "Peso sin especificar",
};

export const exerciseName = (p: SessionPosition) => exerciseById(p.variant)!.name;
export const numberText = (n?: number | null) => n == null ? "" : String(n).replace(".", ",");
export const series = (n: number) => n === 1 ? "1 serie" : `${n} series`;
export const approximations = (n: number) => n === 1 ? "1 aproximación" : `${n} aproximaciones`;

// P4 valida el calendario. Una versión posterior puede conservar el ID y mover la fecha.
export function reservedDate({ origin, occurrenceId }: SessionStart, plan: CurrentPlan) {
  if (!occurrenceId || origin.kind !== "routine" || !plan.data ||
    plan.data.plan.planId !== origin.plan.planId || plan.data.plan.version !== origin.plan.version) return null;
  const active = plan.reservations.some(r => r.occurrenceId === occurrenceId && r.phase === "active");
  if (!active || !plan.agenda.states.some(s => s.occurrenceId === occurrenceId && s.status === "available")) return null;
  const item = plan.occurrences.find(o => o.occurrenceId === occurrenceId);
  return item?.dayId === origin.dayId && item.plan.planId === origin.plan.planId &&
    item.plan.version === origin.plan.version ? item.date : null;
}

export function positionLabel(session: Pick<MethodDraft, "start" | "positions">, row: SessionPosition, lower = false) {
  const text = sessionPositionLabel(session.positions, row.positionId, session.start) ?? (row.kind === "warmup" ? "Aproximación" : "Serie");
  return lower ? text.toLocaleLowerCase("es") : text;
}

// El borrador comparte la revisión de Dominio con el cierre. La lista inicial ya excluye las aproximaciones.
export function reviewWork(draft: MethodDraft) {
  const review = reviewClosure(draft);
  const work = review.done.filter(p => p.kind === "work");
  const planned = draft.start.plannedAtStart?.length;
  const extra = work.filter(p => p.origin === "extra").length;
  return { ...review, work, extra, planned, covered: work.length - extra };
}

export function progressText(draft: MethodDraft, row: SessionPosition) {
  const { work, planned, covered, extra } = reviewWork(draft);
  const warmup = row.kind === "warmup";
  if (!planned) {
    return `${warmup ? "Aproximación" : "Trabajo"} · ${series(work.length)} ${work.length === 1 ? "hecha" : "hechas"}`;
  }
  if (planned === draft.positions.length) {
    return `${positionLabel(draft, row)} de ${planned} · ${covered} ${covered === 1 ? "hecha" : "hechas"}`;
  }
  const kind = warmup ? "Aproximación" : row.origin === "extra" ? "Extra" : "Trabajo";
  const extras = extra ? ` · ${extra} ${extra === 1 ? "extra" : "extras"}` : "";
  return `${kind} · ${covered} de ${series(planned)} ${planned === 1 ? "hecha" : "hechas"}${extras}`;
}

// El objetivo de RIR nunca rellena el campo de la persona.
export function fieldText(row: SessionPosition, field: Field) {
  return row.adjustment?.[field] ?? numberText(field === "rir" ? null : row.proposal?.[field]);
}

export function showEffort(row: SessionPosition, advanced: boolean) {
  return (advanced && (row.unit === "reps" || row.target?.rir != null)) ||
    !!row.adjustment?.rir || row.done?.rirSource === "visible";
}

export function figuresText(p: SessionPosition, values = p.done ?? p.proposal) {
  if (!values) return "Sin datos";
  const { weightKg, reps, seconds, rir } = values;
  const weight = weightKg === null ? "" : `${numberText(weightKg)} kg${{
    per_side: " por lado", total: " en total", bodyweight: " de lastre", unknown: " (modalidad sin dato)",
  }[p.loadMode]}`;
  const effort = rir === null ? "" : !p.done ? `Objetivo RIR ${numberText(rir)}` :
    p.done.rirSource === "bulk_target" ? `Objetivo RIR ${numberText(rir)} · confirmado en bloque` :
    p.done.rirSource === "visible" ? `RIR percibido ${numberText(rir)}` : `RIR ${numberText(rir)}`;
  return [weight, p.unit === "seconds" ? `${seconds} s` : `${reps ?? "Sin dato de"} repeticiones`, effort]
    .filter(Boolean).join(" · ");
}

export function editText(p: SessionPosition) {
  const labels = { weightKg: loadLabels[p.loadMode], reps: "Repeticiones", seconds: "Segundos", rir: "RIR percibido" };
  return (Object.keys(p.adjustment ?? {}) as Field[])
    .map(field => `${labels[field]} ${p.adjustment?.[field] || "sin dato"}`).join(" · ");
}

export function recordedText(row: SessionPosition) {
  const { perceived } = row;
  const target = row.target?.rir;
  const objective = target != null && row.done?.source === "tap" ? ` · Objetivo RIR ${numberText(target)}` : "";
  const empty = objective && row.done?.rir == null ? " · RIR percibido sin dato" : "";
  const description = figuresText(row) + objective + empty;
  if (!perceived) return description;
  const response = perceived.answer === "skipped" ? "Omitida" : perceived.answer === "unknown" ? "No lo sé" :
    perceived.answer === "at_least" ? "4 o más" : numberText(perceived.rir);
  return `${description} · Práctica · ${response}`;
}

export function comparisonText(row: SessionPosition) {
  return editText(row) || recordedText(row);
}

export function validateFields(row: SessionPosition, visible: boolean, adjustment: PositionAdjustment | null = row.adjustment) {
  try {
    return { values: previewSet({ ...row, adjustment }, visible) };
  } catch {
    // Delega también la identificación del campo en la misma validación de Dominio.
    const errors = {
      weightKg: "Completa el peso, por ejemplo 62,5", reps: "Revisa las repeticiones",
      seconds: "Revisa los segundos", rir: "Revisa el RIR",
    };
    for (const field of Object.keys(errors) as Field[]) {
      if (adjustment?.[field] === undefined) continue;
      try {
        previewSet({ ...row, adjustment: { [field]: adjustment[field] } }, visible);
      } catch {
        return { field, error: errors[field] };
      }
    }
    return { field: row.unit as Field, error: errors[row.unit] };
  }
}

export function lastRegistered(draft: MethodDraft) {
  const { positions, rest } = draft;
  return positions.find(p => p.done && rest?.afterPositionId === p.positionId) ??
    positions.reduce<SessionPosition | undefined>((latest, p) =>
      p.done && (!latest?.done || p.done.completedAt >= latest.done.completedAt) ? p : latest, undefined);
}

export function findClosure(state: MethodState, opId: string) {
  return [...state.pending, ...state.summaries].find(op => op.kind === "POST /closures" && op.opId === opId);
}

export function pendingClosure(state: MethodState, opId: string) {
  if (!opId || !state.readable || state.status !== "ready") return;
  const op = state.pending.find(item => item.opId === opId && item.kind === "POST /closures");
  if (!op?.frozen || op.frozen.start.sessionId !== op.resourceId || op.resourceId === state.active?.draft.start.sessionId ||
    op.state === "confirmed" || op.state === "local") return;
  return op;
}

export function effective(op: Operation) {
  return (op.state === "confirmed" || op.state === "local") && op.current?.state === "completed" &&
    op.current.sessionId === op.resourceId && op.current.data.closure.start.sessionId === op.resourceId;
}

/** Solo la respuesta de esta acción y la lectura publicada de esa misma revisión permiten salir. */
export function closureDestination(state: MethodState, result: Operation, sessionId: string) {
  if (!state.readable || state.status !== "ready" || state.active || result.kind !== "POST /closures" ||
    result.resourceId !== sessionId) return null;
  const op = findClosure(state, result.opId);
  if (!op || op.rev !== result.rev || op.resourceId !== sessionId) return null;
  return effective(op) ? "summary" : state.pending.includes(op) ? "pending" : null;
}

export function mayRetry(state: MethodState, op: Operation) {
  return state.writable && !state.active && op.canRetry && (op.state === "queued" || op.state === "uncertain") &&
    state.pending.some(item => item.opId === op.opId && item.rev === op.rev && item.canRetry &&
      item.state === op.state && item.resourceId === op.resourceId && item.kind === "POST /closures");
}

export function practiceVariant(positions: MethodDraft["positions"], previous?: SessionPosition["variant"]) {
  const variants = [...new Set(positions.filter(p => p.kind === "work" && (p.state === "pending" || p.done?.source === "tap"))
    .sort((a, b) => a.ordinal - b.ordinal).map(p => p.variant))];
  const index = previous ? variants.indexOf(previous) : -1;
  return variants[index + 1] ?? variants[0];
}

export function endsPracticeExercise(draft: MethodDraft, id: string, selected: SessionPosition["variant"]) {
  const row = draft.positions.find(p => p.positionId === id);
  return row?.variant === selected && row.kind === "work" && row.done?.source === "tap" &&
    !draft.positions.some(p => p.perceived || (p.kind === "work" && p.variant === selected && p.state === "pending"));
}
