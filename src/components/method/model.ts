import { planPositionLabel } from "../live/position-labels.ts";
import type { CurrentPlan, Operation } from "../../lib/method-client/types.ts";
import type {
  Interview, InterviewAnswers, InterviewStep, MethodProfile, Occurrence, PlanDay, PlanDraft, PlanSlot, PlanVersion,
  TimeBudget,
} from "../../lib/method/contracts.ts";
import { INTERVIEW_STEPS } from "../../lib/method/contracts.ts";
import { answered, nextStep, reorderSlots, usefulMinutes } from "../../lib/method/plan.ts";
import { validateCurrentPlanRead, validateSessionRead } from "../../lib/method/validation.ts";
import { RULES } from "../../lib/method/rules.ts";
import type { PlanChange } from "../../lib/method/review.ts";
import { exerciseById } from "../../lib/training-exercises.ts";

// P4 distingue titular y plan. Antes de la primera aceptación aún no hay puntero ni índice de borradores.
export const firstPlan = { manual: "rutina-manual", method: "rutina-metodo" } as const;

export const weekdays = ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"];
export const stepNames: Record<InterviewStep, string> = {
  level: "nivel", goals: "objetivos", priorities: "prioridades", equipment: "material",
  preferences: "ejercicios preferidos", avoid: "movimientos que evitar", references: "referencias de fuerza",
  schedule: "disponibilidad", time: "tiempo",
};

export function priorSteps({ answers, step }: Interview) {
  const end = step === "done" ? INTERVIEW_STEPS.length : INTERVIEW_STEPS.indexOf(step);
  return INTERVIEW_STEPS.slice(0, end).filter(key => {
    const test = { ...answers };
    delete test[key];
    return !!answers[key] && nextStep(test) === key;
  });
}

export function asDraft(value: PlanVersion): PlanDraft {
  const { plan, origin, catalogVersion, rulesVersion, profileRev, reasons, days, timeBudget, weeklyFrequency } = value;
  return { planId: plan.planId, baseVersion: plan.version, origin, catalogVersion, rulesVersion, profileRev,
    reasons, days, ...(weeklyFrequency === undefined ? {} : { weeklyFrequency }),
    ...(timeBudget === undefined ? {} : { timeBudget }) };
}

export function restrictions(answers: InterviewAnswers, profile: MethodProfile | null): InterviewAnswers {
  if (answered(answers, "equipment") || !profile?.equipment) return answers;
  return { ...answers, equipment: { state: "answered", value: profile.equipment } };
}

export function budgetText(budget?: TimeBudget | null) {
  if (!budget) return "Sin duración asignada";
  const useful = usefulMinutes(budget);
  if (useful === null) return budget.declaredMinutes + " min · falta aclarar el vestuario";
  return budget.declaredMinutes + " min · " + budget.changingRoomMinutes + " de vestuario · " + useful + " útiles";
}

export function formatDate(date: string, withYear = false) {
  return new Date(date + "T12:00:00Z").toLocaleDateString("es-ES", {
    day: "numeric", month: "long", year: withYear ? "numeric" : undefined, timeZone: "UTC",
  });
}

export function positionName(day: PlanDay, slot: PlanSlot) {
  return planPositionLabel(day.slots, slot.slotId) ?? (slot.kind === "warmup" ? "Aproximación" : "Serie");
}

export function setCounts(slots: readonly PlanSlot[]) {
  const work = slots.filter(slot => slot.kind === "work").length;
  const warmup = slots.length - work;
  return [
    work && (work === 1 ? "1 serie de trabajo" : work + " series de trabajo"),
    warmup && (warmup === 1 ? "1 aproximación" : warmup + " aproximaciones"),
  ].filter(Boolean).join(" · ") || "Sin series";
}

export function validAgenda({ rev, data, occurrences, agenda }: CurrentPlan) {
  return validateCurrentPlanRead({ rev, data, occurrences, agenda });
}

export function completed(op: Operation) {
  return (op.state === "local" || op.state === "confirmed") && op.current?.state === "completed" &&
    op.resourceId === op.current.sessionId && validateSessionRead(op.current) ? op.current.data.closure : null;
}

export function agenda(current: CurrentPlan) {
  const states = new Map(current.agenda?.states.map(row => [row.occurrenceId, row.status]));
  const holds = new Map(current.reservations.map(row => [row.occurrenceId, row.phase]));
  return [...current.occurrences].sort((a, b) => a.date.localeCompare(b.date)).map(occurrence => {
    const day = current.data!.days.find(d => d.dayId === occurrence.dayId)!;
    const state = states.get(occurrence.occurrenceId);
    const hold = holds.get(occurrence.occurrenceId);
    const status = hold === "pending" ? "Por confirmar" : hold === "conflict" ? "En conflicto" :
      hold === "active" ? "En curso" : state === "voided" ? "Anulada" : state === "completed" ? "Sesión guardada" :
        state === "available" ? null : "Por recuperar";
    return { occurrence, day, status, flexible: day.weekday == null, completed: !hold && state === "completed" };
  });
}

export function homeAgenda(current: CurrentPlan, today: string) {
  const entries = agenda(current);
  const available = entries.filter(row => row.status === null);
  const repeat = current.data?.weeklyFrequency == null && current.data?.days.length === 1 &&
    current.data.days[0].weekday == null;
  const due = available.find(row => row.occurrence.date <= today) ?? (repeat ? available[0] : undefined);
  const next = available.find(row => row !== due);
  const elapsed = current.agenda ? (Date.parse(today) - Date.parse(current.agenda.anchorDate)) / 604800000 : 0;
  const review = !!current.data && (!available.length || elapsed >= RULES["review.blockWeeks"].value);
  const repeated = repeat && entries.some(row => row.completed &&
    row.occurrence.plan.planId === current.data?.plan.planId);
  return { entries, available, repeat, repeated, due, next, review };
}

export function sameOccurrence(a: Occurrence, b: Occurrence) {
  return a.occurrenceId === b.occurrenceId && a.dayId === b.dayId && a.date === b.date &&
    a.plan.version === b.plan.version && a.plan.planId === b.plan.planId;
}

export const exerciseName = (id: PlanSlot["variant"]) => exerciseById(id)!.name;

// La petición describe el cambio elegido. Las reglas generales no acreditan una causa personal.
export function changeIntent(change: PlanChange, before?: PlanDay) {
  switch (change.kind) {
    case "time": return "reservar " + budgetText(change.after);
    case "name": return "cambiar el nombre de «" + change.before + "» a «" + change.after + "»";
    case "order": return change.dayId === null ? "cambiar el orden de los días" : "cambiar el orden de las series";
    case "day": return change.after ? "añadir el día «" + change.after.name + "»" : "retirar el día «" + change.before!.name + "»";
    case "slots": {
      const [old] = change.before;
      const [next] = change.after;
      const series = (slots: PlanSlot[]) => {
        const count = slots.some(s => s.kind === "warmup") ? setCounts(slots) :
          slots.length + (slots.length === 1 ? " serie" : " series");
        return count + " de " + exerciseName(slots[0].variant);
      };
      if (!old) return "añadir " + series(change.after);
      if (!next) return "quitar " + series(change.before);
      if (old.variant === next.variant) {
        const name = before ? positionName(before, old) : old.kind === "warmup" ? "Aproximación" : "Serie";
        return "ajustar la " + name.toLowerCase() + " de " + exerciseName(old.variant);
      }
      return "cambiar " + exerciseName(old.variant) + " por " + exerciseName(next.variant);
    }
  }
}

export function changeCaption(change: PlanChange, base: PlanVersion) {
  if (change.kind !== "slots" || !change.before[0] || change.before[0].variant !== change.after[0]?.variant) {
    return change.summary;
  }
  const day = base.days.find(d => d.dayId === change.dayId);
  const intent = changeIntent(change, day);
  return intent.charAt(0).toUpperCase() + intent.slice(1) + (day ? " en " + day.name : "");
}

export function groups(day: PlanDay) {
  const blocks: PlanSlot[][] = [];
  for (const slot of [...day.slots].sort((a, b) => a.ordinal - b.ordinal)) {
    const last = blocks.at(-1);
    if (last && last[0].variant === slot.variant) last.push(slot);
    else blocks.push([slot]);
  }
  return blocks;
}

// El editor valida el día completo con editDay. Una serie aislada dejaría dos variantes a mitad del cambio.
export function replaceExercise(day: PlanDay, rows: readonly PlanSlot[], variant: PlanSlot["variant"], loadMode: PlanSlot["loadMode"]) {
  const selected = new Map(rows.map(row => [row.slotId, row]));
  if (!selected.size || selected.size !== rows.length) return null;
  const slots = day.slots.map(slot => {
    const original = selected.get(slot.slotId);
    if (!original || !sameData(original, slot)) return slot;
    selected.delete(slot.slotId);
    return { ...slot, variant, loadMode, target: { ...slot.target, weightKg: null } };
  });
  return selected.size ? null : { ...day, slots };
}

export function moveBlock(day: PlanDay, id: string, to: string) {
  const blocks = groups(day);
  const from = blocks.findIndex(b => b[0].slotId === id);
  const target = blocks.findIndex(b => b[0].slotId === to);
  if (from < 0 || target < 0 || from === target) return day;
  blocks.splice(target, 0, ...blocks.splice(from, 1));
  return reorderSlots(day, blocks.flat().map(s => s.slotId));
}

export function sameData(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object" ||
    Array.isArray(left) !== Array.isArray(right)) return false;
  return Object.keys(left).length === Object.keys(right).length &&
    Object.entries(left).every(([key, value]) => Object.hasOwn(right, key) && sameData(value, Reflect.get(right, key)));
}
