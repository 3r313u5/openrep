/** Entrevista, editor y recomendación comparten la misma instantánea de PlanDraft. */
import { EXERCISES, exerciseById } from "../training-exercises.ts";
import type { Exercise } from "../training-exercises.ts";
import { MUSCLES } from "../training-model.ts";
import type { MuscleId } from "../training-model.ts";
import { isWeekday } from "./agenda.ts";
import type {
  Interview, InterviewSchedule, LoadMode, MethodProfile, PlanDay, PlanDraft, PlanSlot, StrengthReference, VariantId, Weekday,
} from "./contracts.ts";
import { answered, blankDay, manualPlan, planRestrictions, removeSlots } from "./editor.ts";
import { plannedMap } from "./metrics.ts";
import { proposeLoad } from "./progression.ts";
import { CONTRIBUTIONS, RULES, RULE_KEYS, TWELFTHS_PER_SET } from "./rules.ts";
import type { RuleKey } from "./rules.ts";
import { dayTiming, usefulMinutes } from "./time.ts";
import type { PersonalTiming } from "./time.ts";
import { validateOperationData, withinLimits } from "./validation.ts";

export {
  acceptDraft, answerStep, answered, blankDay, copyDay, editDay, editSlot, manualPlan, nextStep,
  planRestrictions, removeSlots, reorderSlots, restoreVersion,
} from "./editor.ts";
export { dayTiming, usefulMinutes } from "./time.ts";
export type { PersonalTiming } from "./time.ts";

export interface PlanRequest {
  planId: string;
  baseVersion?: number;
  profile: MethodProfile;
  profileRev: number;
  interview: Interview;
  references?: readonly StrengthReference[];
  timing?: PersonalTiming;
  /** Material documentado para una variante concreta. Sin convención de carga no se convierten kilos. */
  material?: Partial<Record<VariantId, { stepKg: number; loadMode: LoadMode }>>;
  /** Solo para la variante por tiempo cuando la persona quiere programarla. */
  plankSeconds?: number;
}

export interface DayRecommendation {
  dayId: string;
  weekday: number | null;
  timing: ReturnType<typeof dayTiming>;
  decisions: { variant: VariantId; reasons: RuleKey[]; referenceId: string | null }[];
}

export interface Recommendation {
  draft: PlanDraft;
  feasible: boolean;
  fit: "unknown" | "fits" | "over";
  usefulMinutes: number | null;
  schedule: InterviewSchedule | null;
  days: DayRecommendation[];
  unmet: string[];
  blockers: string[];
  provisional: RuleKey[];
  /** Alternativa a revisar, sin activar ni sustituir el borrador solicitado. */
  shorter: PlanDraft | null;
}

const compound = (e: Exercise) => e.pattern !== "aislamiento" && e.pattern !== "core";
const midpoint = (range: { min: number; max: number }) => Math.round((range.min + range.max) / 2);
const beginnerBands = RULES["volume.beginnerBands"].value;
const weekly = RULES["volume.weeklySets"].value;
const hypertrophy = RULES["goal.hypertrophy"].value;
const strength = RULES["goal.strength"].value;
const relevant = RULES["stimulus.relevantSets"].value;
const scale = TWELFTHS_PER_SET;

function dayDistribution(schedule: InterviewSchedule): (Weekday | null)[] {
  // La entrevista ya está validada, pero un horario antiguo tipa sus días como number.
  return schedule.kind === "fixed_days" ? schedule.weekdays.filter(isWeekday).sort((a, b) => a - b) :
    Array.from({ length: schedule.sessionsPerWeek ?? 1 }, () => null);
}

// Con días consecutivos, reparte los básicos y sus auxiliares en lugar de repetirlos todos.
// Las fechas sin hora solo permiten orientar el reparto, no acreditar intervalos de recuperación.
function distribute(exercises: Exercise[], calendar: (number | null)[], unmet: Set<string>) {
  const close = calendar.some((d, i) => {
    const next = calendar[(i + 1) % calendar.length];
    return d !== null && next !== null && calendar.length > 1 &&
      ((next - d + 7) % 7) * 24 < RULES["stimulus.hoursBetween"].value.min;
  });
  if (!close && calendar.length * hypertrophy.sets.min <= weekly.max) return calendar.map(() => exercises);
  const lower = new Set<MuscleId>();
  for (const e of exercises) {
    if (e.pattern === "rodilla" || e.pattern === "cadera") {
      lower.add(e.primaryGroup);
      for (const muscle of e.secondaryGroups) lower.add(muscle);
    }
  }
  const groups = [
    exercises.filter(e => !lower.has(e.primaryGroup)),
    exercises.filter(e => lower.has(e.primaryGroup)),
  ];
  if (groups.some(group => !group.length)) {
    unmet.add("Revisa la frecuencia. El material disponible limita el reparto entre días.");
    return calendar.map(() => exercises);
  }
  return calendar.map((_, i) => groups[i % groups.length]);
}

function referenceFor(variant: VariantId, references: readonly StrengthReference[]) {
  return references.filter(r => r.variant === variant).sort((a, b) => b.date.localeCompare(a.date))[0];
}

function selectExercises(
  available: Exercise[], priorities: readonly MuscleId[], movements: readonly VariantId[], preferences: readonly VariantId[],
  references: readonly StrengthReference[], unmet: Set<string>,
): Exercise[] {
  function priority(e: Exercise) {
    if (movements.includes(e.id)) return 0;
    if (preferences.includes(e.id)) return 1;
    return references.some(r => r.variant === e.id) ? 2 : 3;
  }
  const ranked = [...available].sort((a, b) => priority(a) - priority(b));
  const result = new Set<Exercise>();
  for (const id of movements) {
    const exercise = ranked.find(e => e.id === id);
    if (exercise) result.add(exercise);
    else unmet.add("No está disponible " + exerciseById(id)!.name + ". Revisa material y exclusiones.");
  }
  const muscles: MuscleId[] = [...new Set<MuscleId>([...priorities, "pectoral", "dorsales", "cuadriceps", "femorales"])];
  for (const muscle of muscles) {
    if ([...result].some(e => e.primaryGroup === muscle)) continue;
    const direct = ranked.filter(e => e.primaryGroup === muscle);
    const chosen = direct.find(compound) ?? direct[0];
    if (chosen) result.add(chosen);
    else unmet.add("Falta trabajo directo de " + MUSCLES.find(m => m.id === muscle)!.label + ". Revisa el material disponible.");
  }
  for (const pref of preferences) {
    const e = ranked.find(row => row.id === pref);
    if (!e) unmet.add("No encaja " + exerciseById(pref)!.name + " con el material o las exclusiones.");
    else if (![...result].some(r => r.primaryGroup === e.primaryGroup)) result.add(e);
    else if (!result.has(e)) unmet.add("Se ha priorizado otro ejercicio de " + MUSCLES.find(m => m.id === e.primaryGroup)!.label + ".");
  }
  if (!result.size && ranked.length) result.add(ranked[0]);
  const rank = (e: Exercise) => e.primaryGroup === "abs" && preferences.includes(e.id) ? 0 : compound(e) ? 1 : 2;
  return [...result].sort((a, b) => rank(a) - rank(b));
}

function planLoad(
  exercise: Exercise, input: PlanRequest, references: StrengthReference[], reps: number, rir: number | null,
  goal: "hybrid" | "strength" | "hypertrophy", unmet: Set<string>,
) {
  const reference = referenceFor(exercise.id, references);
  const material = input.material?.[exercise.id];
  const loadMode = material?.loadMode ?? reference?.loadMode ??
    (exercise.equipment === "peso_corporal" ? "bodyweight" : exercise.equipment === "mancuernas" ? "unknown" : "total");
  const proposed = reference && rir !== null ? proposeLoad(reference, {
    variant: exercise.id, loadMode, reps, rir, goal, stepKg: material?.stepKg,
  }) : null;
  if (reference && !proposed) unmet.add("Revisa la referencia, las repeticiones y el paso del material de " + exercise.name + ". No se ha asignado peso.");
  return { loadMode, weightKg: proposed?.weightKg ?? null, referenceId: proposed?.referenceId ?? null };
}

function shorterDay(day: PlanDay, input: PlanRequest, budget: PlanDraft["timeBudget"], unmet: Set<string>) {
  let candidate = day;
  const accessories = new Set(day.slots.filter(s => !compound(exerciseById(s.variant)!)).map(s => s.variant));
  for (const variant of [...accessories].reverse()) {
    if (dayTiming(candidate, budget ?? null, input.timing).fit !== "over") break;
    const other = removeSlots(candidate, candidate.slots.filter(s => s.variant === variant).map(s => s.slotId));
    if (!other.slots.some(s => s.kind === "work")) break;
    candidate = other;
    unmet.add("Para conservar los básicos, puedes mover " + exerciseById(variant)!.name + " a otro día.");
  }
  return candidate;
}

export function recommendPlan(input: PlanRequest): Recommendation {
  if (!validateOperationData("PUT /interview", input.interview) || !validateOperationData("PUT /profile", input.profile) ||
    !Number.isSafeInteger(input.profileRev) || input.profileRev < 1) throw new RangeError("Revisa el perfil y las respuestas.");
  const { answers } = input.interview;
  const level = answered(answers, "level") ?? (answers.level ? undefined : input.profile.level);
  const goals = answered(answers, "goals");
  const schedule = answered(answers, "schedule") ?? null;
  const equipment = answered(answers, "equipment") ?? (answers.equipment ? null : input.profile.equipment);
  const budget = answered(answers, "time") ?? (answers.time ? null : input.profile.timeBudget);
  const avoid = answered(answers, "avoid") ?? [];
  const preferences = answered(answers, "preferences") ?? [];
  const priorities = goals?.some(g => g !== "habit") ? answered(answers, "priorities") : undefined;
  const muscles = priorities?.muscles ?? [];
  const movements = priorities?.variants ?? [];
  const beginner = level === "beginner";
  const wantsStrength = !beginner && !!goals?.includes("strength");
  const goal = wantsStrength ? goals?.includes("hypertrophy") ? "hybrid" : "strength" : "hypertrophy";
  const reasons = new Set<RuleKey>(["selection.priorities", "selection.order", "time.usefulMinutes", "warmup.placement",
    "contribution.byVariant", "stimulus.relevantSets", "plan.changesNeedAcceptance"]);
  const unmet = new Set<string>();
  const blockers: string[] = [];
  if (!level || !goals) blockers.push("Indica el nivel y el objetivo o crea una rutina manual.");
  if (!equipment?.length) blockers.push("Elige el material disponible, incluido el peso corporal si corresponde.");
  if (!schedule) blockers.push("Elige días, turnos o entrenar cuando puedas.");
  if (answers.avoid?.state === "invalidated" || answers.avoid?.state === "unknown") blockers.push("Revisa qué movimientos quieres evitar.");
  if (!budget || budget.changingRoomMinutes === null) unmet.add("Falta aclarar el tiempo útil y si incluye vestuario.");
  if (schedule && schedule.kind !== "fixed_days" && schedule.sessionsPerWeek === null) {
    unmet.add("Se propone un día repetible. No se presupone una frecuencia semanal.");
  }
  if (beginner) reasons.add("level.beginnerWithoutRir");
  if (goals?.includes("habit") || beginner) reasons.add("adherence.noDebtNoBonus");
  if (wantsStrength) reasons.add("goal.strength");
  if (goals?.includes("hypertrophy")) reasons.add("goal.hypertrophy");
  if (beginner && goals?.includes("strength")) unmet.add("Empieza con poca carga y cuida la técnica antes de buscar fuerza máxima.");
  const references: StrengthReference[] = [];
  if (!beginner && goals?.some(g => g !== "habit")) {
    for (const refId of answered(answers, "references") ?? []) {
      const row = input.references?.find(r => r.referenceId === refId);
      if (row && validateOperationData("PUT /references/{id}", row) && !avoid.includes(row.variant) &&
        equipment?.includes(exerciseById(row.variant)!.equipment)) references.push(row);
      else unmet.add("Hay una referencia que no encaja. Puedes corregirla u omitirla.");
    }
  }
  const available = EXERCISES.filter(e => equipment?.includes(e.equipment) && !avoid.includes(e.id) &&
    (e.id !== "plancha" || input.plankSeconds !== undefined));
  if (!available.length && equipment?.length) blockers.push("No queda un ejercicio compatible. Revisa material, exclusiones o duración de la plancha.");
  const selected = blockers.length ? [] : selectExercises(available, muscles, movements, preferences, references, unmet);
  const calendar = schedule && selected.length ? dayDistribution(schedule) : [];
  const distribution = distribute(selected, calendar, unmet);
  const days: PlanDay[] = [];
  const details: DayRecommendation[] = [];
  const shorterDays: PlanDay[] = [];
  const priorStimulus = new Map<MuscleId, number>();
  const weeklyFrequency = schedule?.kind === "fixed_days" ? schedule.weekdays.length : schedule?.sessionsPerWeek;
  const hasFrequency = weeklyFrequency != null;
  const base = manualPlan(input.planId, input.baseVersion, weeklyFrequency);
  let fits: Recommendation["fit"] = calendar.length && budget ? "fits" : "unknown";
  let canShorten = true;

  for (const [index, weekday] of calendar.entries()) {
    const day = blankDay(input.planId + "/d" + (index + 1), "Día " + (index + 1), weekday);
    const slots: PlanSlot[] = [];
    const decisions: DayRecommendation["decisions"] = [];
    const contributions = new Map<MuscleId, number>();
    const warmed = new Set<MuscleId>();
    for (const exercise of distribution[index]) {
      const { id, primaryGroup: muscle } = exercise;
      const priority = muscles.includes(muscle) || movements.includes(id);
      const indirect = contributions.get(muscle) ?? 0;
      const prior = priorStimulus.get(muscle);
      const close = weekday !== null && prior !== undefined && (weekday - prior) * 24 < RULES["stimulus.hoursBetween"].value.min;
      if (close) unmet.add("Hay días consecutivos. Revisa las horas entre estímulos de " + exercise.name + ".");
      const local = new Set<RuleKey>(["selection.order", "selection.priorities"]);
      const frequency = hasFrequency ? distribution.filter(group => group.includes(exercise)).length : 1;
      const band = priority ? beginnerBands.priority : beginnerBands.usual;
      const habitual = goals?.every(g => g === "habit");
      let series: number = beginner || habitual ? relevant : wantsStrength ? strength.sets.min : hypertrophy.sets.min;
      if (beginner && !habitual && hasFrequency) series = Math.min(hypertrophy.sets.min, Math.max(relevant, Math.ceil(band.min / frequency)));
      if (muscle === "abs") {
        local.add("abs.weekly");
        series = hasFrequency ? Math.max(relevant, Math.ceil(RULES["abs.weekly"].value.sets.min / frequency)) : relevant;
      }
      const work = Math.max(1, series - Math.floor(indirect / scale));
      if (indirect) local.add("contribution.byVariant");
      if (priority) local.add(beginner ? "volume.beginnerBands" : "volume.weeklySets");
      const timeBased = id === "plancha";
      const reps = wantsStrength ? midpoint(strength.reps) : midpoint(hypertrophy.usualReps);
      const rir = beginner || timeBased ? null : RULES["rir.advancedTarget"].value.max;
      if (rir !== null) local.add("rir.advancedTarget");
      const load = planLoad(exercise, input, references, reps, rir, goal, unmet);
      if (load.referenceId) {
        local.add("load.roundingStep");
        if (referenceFor(id, references)?.kind === "recent_set") local.add("estimation.formula");
      }
      const prepare = !timeBased && !warmed.has(muscle) && (compound(exercise) || !indirect);
      if (prepare) local.add("warmup.placement");
      const block: PlanSlot[] = [];
      function add(kind: PlanSlot["kind"], n: number) {
        const warmup = kind === "warmup";
        block.push({
          slotId: day.dayId + "/" + id + "/" + kind + n, ordinal: slots.length + block.length + 1, kind, variant: id,
          unit: timeBased ? "seconds" : "reps", loadMode: load.loadMode, target: {
            reps: timeBased ? null : reps, seconds: timeBased ? input.plankSeconds! : null,
            weightKg: warmup || timeBased ? null : load.weightKg, rir: warmup ? null : rir,
            restSec: wantsStrength ? null : midpoint(hypertrophy.restSec),
          },
        });
      }
      if (prepare) add("warmup", 1);
      for (let n = 1; n <= work; n++) add("work", n);
      if (!withinLimits([...slots, ...block])) {
        unmet.add("Se supera el límite de series o ejercicios. Mueve " + exercise.name + " a otro día.");
        continue;
      }
      slots.push(...block);
      warmed.add(muscle);
      for (const { id: m } of MUSCLES) {
        const units = CONTRIBUTIONS[id][m];
        if (units !== undefined) contributions.set(m, (contributions.get(m) ?? 0) + units * work);
      }
      for (const reason of local) reasons.add(reason);
      decisions.push({ variant: id, reasons: [...local], referenceId: load.referenceId });
    }
    const proposed = { ...day, slots };
    const timing = dayTiming(proposed, budget, input.timing);
    if (timing.fit === "over") {
      fits = "over";
      blockers.push(day.name + " supera el tiempo disponible. Amplía el tiempo o revisa el contenido.");
      const shorter = shorterDay(proposed, input, budget, unmet);
      if (dayTiming(shorter, budget, input.timing).fit === "over") {
        canShorten = false;
        unmet.add("Ni los básicos caben. Prueba otro reparto, más tiempo o un día manual.");
      }
      shorterDays.push(shorter);
    } else {
      shorterDays.push(proposed);
      if (timing.fit === "unknown" && fits !== "over") fits = "unknown";
    }
    if (timing.missing.length) unmet.add("El tiempo mostrado es el mínimo conocido. Falta confirmar el ritmo personal.");
    if (weekday !== null) for (const [m, units] of contributions) if (units >= relevant * scale) priorStimulus.set(m, weekday);
    details.push({ dayId: day.dayId, weekday, decisions, timing });
    days.push(proposed);
  }

  if (hasFrequency && days.length) {
    reasons.add("stimulus.hoursBetween");
    reasons.add(beginner ? "volume.beginnerBands" : "volume.weeklySets");
    const map = plannedMap(days);
    for (const { id, label } of MUSCLES) {
      const amount = map.twelfths[id];
      if (amount === null) continue;
      const band = id === "abs" ? RULES["abs.weekly"].value.sets :
        beginner ? (muscles.includes(id) ? beginnerBands.priority : beginnerBands.usual) : weekly;
      if (amount < scale * band.min || amount > scale * band.max) {
        unmet.add("Revisa el volumen semanal de " + label + ". Queda fuera de la referencia de " + band.min + " a " + band.max + " series.");
      }
    }
  }
  const draft: PlanDraft = { ...base, origin: "method", profileRev: input.profileRev, timeBudget: budget && { ...budget },
    reasons: [...reasons], days };
  if (!validateOperationData("PUT /plans/{planId}/draft", draft)) throw new RangeError("Revisa los parámetros de las series.");
  blockers.push(...planRestrictions(draft, answers));
  return {
    draft, feasible: !blockers.length && !!days.length, fit: fits, usefulMinutes: budget && usefulMinutes(budget),
    schedule: structuredClone(schedule), days: details, blockers, unmet: [...new Set([...blockers, ...unmet])],
    provisional: RULE_KEYS.filter(key => reasons.has(key) && RULES[key].use === "provisional"),
    shorter: canShorten && fits === "over" ? structuredClone({ ...draft, days: shorterDays }) : null,
  };
}
