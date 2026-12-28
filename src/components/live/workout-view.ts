import type { LiveDraft, PlannedExercise, SetValues } from "../../lib/live-session.ts";
import { exerciseById } from "../../lib/training-exercises.ts";
import { formatReading, SESSION_PRESETS } from "../../lib/training-model.ts";

/** El plan en vivo no guarda un título. Solo lo rotulamos si los grupos coinciden con una rutina. */
export function routineLabel(plan: LiveDraft["plan"]): string {
  const groups = plan.map(({ exerciseId }) => exerciseById(exerciseId)?.primaryGroup);
  if (!groups.length) return "Sesión libre";
  const preset = SESSION_PRESETS.find(
    (item) => item.id !== "full" && groups.every((group) => group && item.plan[group]),
  );
  return preset?.label ?? "Sesión libre";
}

export function setsForExercise(draft: LiveDraft, entry: PlannedExercise) {
  // Conservamos el índice del registro original, aunque se hayan alternado ejercicios.
  const done = draft.sets
    .map((set, index) => ({ set, index }))
    .filter(({ set }) => set.exerciseId === entry.exerciseId);
  const number = done.length + 1;
  return { done, number, extra: number > entry.target.sets };
}

export function seriesReading(values: SetValues, unit = false): string {
  const weight = formatReading(values.weightKg, "—");
  const kg = unit && values.weightKg !== null ? " kg" : "";
  return `${weight}${kg} × ${formatReading(values.reps, "—")}`;
}
