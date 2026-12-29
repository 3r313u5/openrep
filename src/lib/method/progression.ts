/** Orientaciones editables. No se escribe en la rutina ni se infiere el esfuerzo de la persona. */
import { LIVE_LIMITS, parseSetValues } from "../live-session.ts";
import { estimateOneRepMax, loadForReps, roundLoadDown } from "../training-exercises.ts";
import type {
  LoadMode, MethodLevel, PlanSlot, SessionPosition, SessionRead, SetFigures, StrengthReference, VariantId,
} from "./contracts.ts";
import { latestSessions } from "./history.ts";
import { estimateReference, sessionTotals } from "./metrics.ts";
import { RULES } from "./rules.ts";
import type { RuleKey } from "./rules.ts";
import { validSlot, validateOperationData } from "./validation.ts";

export interface LoadRequest {
  variant: VariantId;
  loadMode: LoadMode;
  reps: number;
  rir: number;
  goal: "strength" | "hypertrophy" | "hybrid";
  stepKg?: number;
}

const validStep = (n: number) => Number.isFinite(n) && n > 0 && n <= LIVE_LIMITS.weightMaxKg && n % LIVE_LIMITS.weightStepKg === 0;
const reliable = RULES["estimation.formula"].value.reliableRepsToFailure;
const high = RULES["load.maxIntensity"].value.percent1rm.min;

export function proposeLoad(reference: StrengthReference, request: LoadRequest) {
  const { variant, loadMode, reps, rir, goal, stepKg = RULES["load.roundingStep"].value.stepKg } = request;
  const strength = RULES["goal.strength"].value;
  const hypertrophy = RULES["goal.hypertrophy"].value;
  const range = goal === "hypertrophy" ? hypertrophy.reps : strength.reps;
  if (!validateOperationData("PUT /references/{id}", reference) || reference.variant !== variant ||
    reference.loadMode !== loadMode || (loadMode !== "total" && loadMode !== "per_side") ||
    reps < range.min || reps > range.max || reps + rir > reliable || rir < RULES["rir.advancedTarget"].value.min ||
    rir > RULES["rir.advancedTarget"].value.max || !validStep(stepKg)) return null;
  const { figures } = reference;
  if (reference.kind === "recent_set" && (figures.reps === null || figures.rir === null || figures.reps + figures.rir > reliable)) return null;
  const estimated = estimateReference(reference);
  const maxKg = reference.kind === "tested_max" ? figures.weightKg : estimated?.valueKg;
  if (!maxKg) return null;
  const rawKg = loadForReps(maxKg, reps, rir);
  if (!rawKg || rawKg / maxKg * 100 >= high) return null;
  const weightKg = roundLoadDown(rawKg, stepKg);
  const percent = weightKg / maxKg * 100;
  const band = goal === "hybrid" ? strength.hybridPercent1rm : goal === "hypertrophy" ? hypertrophy.percent1rm : null;
  if (weightKg <= 0 || weightKg > LIVE_LIMITS.weightMaxKg || (band && (percent < band.min || percent > band.max))) return null;
  return { referenceId: reference.referenceId, estimated, maxKg, rawKg, weightKg, stepKg, provisional: true as const };
}

export interface ProgressionInput {
  previous: SessionPosition;
  next: PlanSlot;
  level: MethodLevel;
  techniqueConfirmed: boolean;
  /** Paso elegido expresamente para esa variante y ese material. No hay incremento automático. */
  incrementKg?: number;
  knownMaxKg?: number;
}

export function proposeNextSet(input: ProgressionInput): { values: SetFigures; reason: RuleKey; message: string } | null {
  const { previous, next, techniqueConfirmed, level, incrementKg, knownMaxKg } = input;
  const { done } = previous;
  const goal = next.target;
  const rule = RULES["progression.double"].value;
  if (level !== "advanced" || !techniqueConfirmed || !validSlot(next) || previous.kind !== "work" ||
    next.kind !== "work" || previous.variant !== next.variant || previous.unit !== "reps" || next.unit !== previous.unit ||
    next.loadMode !== previous.loadMode || (next.loadMode !== "total" && next.loadMode !== "per_side") ||
    previous.state !== "done" || !done || done.rirSource !== "visible" || !parseSetValues(done).ok ||
    done.weightKg === null || done.weightKg <= 0 || done.reps === null || done.rir === null ||
    goal.reps === null || goal.reps < rule.range.min || goal.reps > rule.range.max || goal.rir === null ||
    goal.rir < RULES["rir.advancedTarget"].value.min || goal.rir > RULES["rir.advancedTarget"].value.max ||
    incrementKg === undefined || !validStep(incrementKg)) return null;
  const raise = done.reps >= rule.raiseAtReps && done.rir >= goal.rir;
  const lower = done.reps < rule.range.min || done.rir < goal.rir;
  if (!raise && !lower) return null;
  const weightKg = done.weightKg + (raise ? incrementKg : -incrementKg);
  if (weightKg <= 0 || weightKg > LIVE_LIMITS.weightMaxKg ||
    (knownMaxKg !== undefined && (!Number.isFinite(knownMaxKg) || knownMaxKg <= 0 || weightKg / knownMaxKg * 100 >= high))) return null;
  // El paso declarado por sí solo no justifica un salto incompatible con el rendimiento observado.
  const ceiling = loadForReps(estimateOneRepMax(done.weightKg, done.reps, done.rir), rule.returnNearReps, goal.rir);
  if (raise && (!ceiling || weightKg > ceiling)) return null;
  return {
    values: { weightKg, reps: rule.returnNearReps, rir: goal.rir, seconds: null }, reason: "progression.double",
    message: raise ? "Prueba el paso elegido y vuelve al inicio del rango." :
      "Prueba menos carga solo en esta serie y revisa cómo te encuentras.",
  };
}

export function canGroupManually(level: MethodLevel, slots: readonly PlanSlot[], betweenSec: number, afterSec: number) {
  if (level !== "advanced" || (slots.length !== 2 && slots.length !== 3) ||
    ![betweenSec, afterSec].every(s => Number.isInteger(s) && s >= 0 && s <= LIVE_LIMITS.restMaxSec && s % LIVE_LIMITS.restStepSec === 0) ||
    new Set(slots.map(s => s.slotId)).size !== slots.length) return false;
  return slots.every(s => validSlot(s) && s.kind === "work" && s.unit === slots[0].unit &&
    s.loadMode === slots[0].loadMode && s.loadMode !== "unknown" &&
    (s.unit === "seconds" ? s.target.seconds !== null : s.target.reps !== null) && s.target.restSec === afterSec);
}

export interface ReviewSignals {
  elapsedWeeks?: number;
  requested?: boolean;
  fatigue?: "difficult_day" | "local" | "general";
  techniqueConcern?: boolean;
  /** Comparabilidad y falta de mejora declaradas por la persona, nunca deducidas de huecos. */
  reportedPlateau?: boolean;
  sessions?: readonly SessionRead[];
}

export function reviewReasons(input: ReviewSignals): string[] {
  const result: string[] = [];
  if (input.requested) result.push("Revisión solicitada.");
  if (input.elapsedWeeks !== undefined && input.elapsedWeeks >= RULES["review.blockWeeks"].value) result.push("Toca revisar el bloque.");
  if (input.fatigue === "difficult_day") result.push("Has señalado un día difícil. Revisa la próxima sesión.");
  if (input.fatigue === "local") result.push("Revisa el trabajo de la zona que has señalado.");
  if (input.fatigue === "general") result.push("Revisa el volumen y la recuperación que has comunicado.");
  if (input.reportedPlateau || input.techniqueConcern) result.push("Revisa la técnica y el margen real en las series comparables.");
  if (latestSessions(input.sessions ?? []).some(r => {
    if (r.state !== "completed") return false;
    const c = sessionTotals(r.data).compliance;
    return c && c.done < c.planned;
  })) result.push("Quedó trabajo pendiente. Revisa si la rutina te encaja, sin acumular lo que faltó.");
  return result;
}
