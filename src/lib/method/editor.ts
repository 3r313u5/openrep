/** Entrevista recuperable y editor compartido por los dos orígenes del plan. */
import { EXERCISES, exerciseById } from "../training-exercises.ts";
import { normalizePlanSchedule, scheduleConflict } from "./agenda.ts";
import { CATALOG_VERSION, INTERVIEW_STEPS } from "./contracts.ts";
import type {
  Interview, InterviewAnswer, InterviewAnswers, InterviewStep, InterviewValues, PlanDay, PlanDraft, PlanSlot, PlanVersion,
  StrengthReference,
} from "./contracts.ts";
import { RULES_VERSION } from "./rules.ts";
import { dayTiming } from "./time.ts";
import type { PersonalTiming } from "./time.ts";
import { validDay, validInstant, validSlot, validateOperationData } from "./validation.ts";

export function answered<K extends InterviewStep>(answers: InterviewAnswers, step: K): InterviewValues[K] | undefined {
  const answer = answers[step];
  return answer?.state === "answered" ? answer.value : undefined;
}

function relevant(answers: InterviewAnswers, step: InterviewStep) {
  const goals = answered(answers, "goals") ?? [];
  if (step === "priorities") return goals.some(g => g !== "habit");
  if (step !== "preferences" && step !== "references") return true;
  const equipment = answered(answers, "equipment");
  const avoid = answered(answers, "avoid") ?? [];
  const choices = EXERCISES.filter(e => equipment?.includes(e.equipment) && !avoid.includes(e.id));
  if (step === "preferences") return choices.length > 1;
  return answered(answers, "level") === "advanced" && goals.some(g => g !== "habit") &&
    choices.some(e => e.equipment !== "peso_corporal");
}

export function nextStep(answers: InterviewAnswers): Interview["step"] {
  return INTERVIEW_STEPS.find(step => relevant(answers, step) && (!answers[step] || answers[step]?.state === "invalidated")) ?? "done";
}

export function answerStep<K extends InterviewStep>(
  interview: Interview, step: K, answer: InterviewAnswer<InterviewValues[K]>,
  references?: readonly StrengthReference[],
): Interview {
  const result: Interview = { step, answers: { ...interview.answers, [step]: answer } };
  if (!validateOperationData("PUT /interview", result)) throw new RangeError("Revisa la respuesta.");
  let answers = result.answers;
  const equipment = answered(answers, "equipment");
  const avoid = answered(answers, "avoid") ?? [];
  const choices = EXERCISES.filter(e => (!equipment || equipment.includes(e.equipment)) && !avoid.includes(e.id));
  function invalidate(key: InterviewStep) {
    const current = answers[key];
    if (key !== step && current?.state === "answered") answers = { ...answers, [key]: { state: "invalidated", value: current.value } };
  }
  if (step === "level" || step === "goals") {
    if (!relevant(answers, "references")) invalidate("references");
    if (!relevant(answers, "priorities")) invalidate("priorities");
  }
  if (step === "equipment" || step === "avoid") {
    const preferences = answered(answers, "preferences");
    const priorities = answered(answers, "priorities");
    if (preferences?.some(id => !choices.some(e => e.id === id))) invalidate("preferences");
    if (priorities?.variants.some(id => !choices.some(e => e.id === id)) ||
      priorities?.muscles.some(m => !choices.some(e => e.primaryGroup === m || e.secondaryGroups.includes(m)))) invalidate("priorities");
    if (!relevant(answers, "references") || (references && answered(answers, "references")?.some(id =>
      !references.some(r => r.referenceId === id && choices.some(e => e.id === r.variant))))) invalidate("references");
  }
  return structuredClone({ step: nextStep(answers), answers });
}

export function manualPlan(planId: string, baseVersion = 0, weeklyFrequency?: PlanDraft["weeklyFrequency"]): PlanDraft {
  const draft: PlanDraft = {
    planId, baseVersion, origin: "manual", rulesVersion: RULES_VERSION, catalogVersion: CATALOG_VERSION,
    profileRev: null, reasons: [], days: [], ...(weeklyFrequency === undefined ? {} : { weeklyFrequency }),
  };
  if (!validateOperationData("PUT /plans/{planId}/draft", draft)) throw new RangeError("Revisa la rutina y su frecuencia.");
  return draft;
}

export function blankDay(dayId: string, name: string, weekday?: PlanDay["weekday"]): PlanDay {
  const day = { dayId, name, slots: [], ...(weekday === undefined ? {} : { weekday }) };
  if (!validDay(day)) throw new RangeError("Revisa el identificador, nombre y horario del día.");
  return day;
}

/** La copia es un día nuevo. Solo ocupa un día fijo si se indica al copiar. */
export function copyDay(day: PlanDay, dayId: string, name: string, weekday?: PlanDay["weekday"]): PlanDay {
  if (day.dayId === dayId || !validDay(day)) throw new RangeError("Elige otro identificador para la copia.");
  const copy = blankDay(dayId, name, weekday);
  return { ...copy, slots: day.slots.map(s => ({ ...s, slotId: dayId + "/" + s.slotId, target: { ...s.target } })) };
}

export function editDay(draft: PlanDraft, day: PlanDay): PlanDraft {
  if (!validDay(day)) throw new RangeError("Revisa los datos del día.");
  const prior = draft.days.find(d => d.dayId === day.dayId);
  const replacement = prior?.weekday !== undefined && !Object.hasOwn(day, "weekday") ?
    { ...day, weekday: prior.weekday } : day;
  const days = prior ? draft.days.map(d => d === prior ? replacement : d) : [...draft.days, day];
  const updated = { ...draft, days };
  if (!validateOperationData("PUT /plans/{planId}/draft", updated)) throw new RangeError("Revisa las series, identificadores y límites del día.");
  return structuredClone(updated);
}

export function editSlot(day: PlanDay, slot: PlanSlot): PlanDay {
  if (!validSlot(slot)) throw new RangeError("Revisa los valores de la serie.");
  const existing = day.slots.some(s => s.slotId === slot.slotId);
  const slots = existing ? day.slots.map(s => s.slotId === slot.slotId ? slot : s) : [...day.slots, slot];
  const next = { ...day, slots: slots.sort((a, b) => a.ordinal - b.ordinal) };
  if (!validDay(next)) throw new RangeError("Revisa los límites o el número de la serie.");
  return structuredClone(next);
}

export function reorderSlots(day: PlanDay, ids: readonly string[]): PlanDay {
  if (ids.length !== day.slots.length || new Set(ids).size !== ids.length) throw new RangeError("Revisa el orden.");
  const rows = new Map(day.slots.map(s => [s.slotId, s]));
  return { ...day, slots: ids.map((id, i) => {
    const slot = rows.get(id);
    if (!slot) throw new RangeError("Falta una serie del día.");
    return { ...slot, ordinal: i + 1, target: { ...slot.target } };
  }) };
}

export function removeSlots(day: PlanDay, ids: readonly string[]): PlanDay {
  const remaining = day.slots.filter(s => !ids.includes(s.slotId));
  return reorderSlots({ ...day, slots: remaining }, remaining.map(s => s.slotId));
}

export function planRestrictions(draft: PlanDraft, answers: InterviewAnswers): string[] {
  const avoid = answered(answers, "avoid") ?? [];
  const equipment = answered(answers, "equipment");
  const issues = new Set<string>();
  for (const slot of draft.days.flatMap(d => d.slots)) {
    const exercise = exerciseById(slot.variant);
    if (!exercise) throw new RangeError("Variante no disponible.");
    if (avoid.includes(slot.variant)) issues.add("Has excluido " + exercise.name + ". Sustitúyelo o revisa tus exclusiones.");
    if (equipment && !equipment.includes(exercise.equipment)) issues.add("Falta material para " + exercise.name + ". Elige otra variante.");
  }
  return [...issues];
}

export function acceptDraft(
  draft: PlanDraft, current: number | PlanVersion, acceptedAt: string,
  context: { answers?: InterviewAnswers; timing?: PersonalTiming } = {},
): PlanVersion | null {
  const currentVersion = typeof current === "number" ? current : current.plan.version;
  if (!validateOperationData("PUT /plans/{planId}/draft", draft) || !validInstant(acceptedAt) ||
    (typeof current !== "number" && current.plan.planId !== draft.planId) ||
    currentVersion !== draft.baseVersion || !Number.isSafeInteger(currentVersion + 1) ||
    !draft.days.some(day => day.slots.some(s => s.kind === "work")) ||
    (context.answers && planRestrictions(draft, context.answers).length) ||
    draft.days.some(day => dayTiming(day, draft.timeBudget ?? null, context.timing).fit === "over")) return null;
  const { planId, baseVersion, ...content } = normalizePlanSchedule(draft, typeof current === "number" ? null : current);
  if (scheduleConflict(content)) return null;
  return { ...content, parentVersion: baseVersion, plan: { planId, version: baseVersion + 1 }, acceptedAt };
}

export function restoreVersion(
  previous: PlanVersion, current: PlanVersion, observedVersion: number, acceptedAt: string,
): PlanVersion | null {
  if (previous.plan.planId !== current.plan.planId || observedVersion !== current.plan.version ||
    !validateOperationData("POST /plans/{planId}/versions", {
      action: "restore", baseVersion: observedVersion, restoreVersion: previous.plan.version,
    }) || !validInstant(acceptedAt) || !Number.isSafeInteger(observedVersion + 1)) return null;
  const restored = normalizePlanSchedule(previous, current);
  if (scheduleConflict(restored)) return null;
  return {
    ...restored, plan: { planId: current.plan.planId, version: observedVersion + 1 },
    parentVersion: previous.plan.version, acceptedAt,
  };
}
