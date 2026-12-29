/** Fechas civiles de un bloque. Los almacenes asignan y conservan la identidad de cada cita. */
import { weekFromInput } from "../training-model.ts";
import { WEEKDAYS } from "./contracts.ts";
import type { LocalDate, PlanContent, PlanDay, PlanDraft, PlanVersion, Weekday } from "./contracts.ts";
import { RULES } from "./rules.ts";

export type AgendaInput = Pick<PlanContent, "weeklyFrequency"> & {
  days: readonly Pick<PlanDay, "dayId" | "weekday">[];
};

export interface AgendaDate {
  dayId: string;
  /** Desde cero dentro del bloque, independientemente de la versión y del orden del plan. */
  cycle: number;
  weekday: Weekday | null;
  date: LocalDate;
}

export function isWeekday(value: unknown): value is Weekday {
  return WEEKDAYS.some(day => day === value);
}

/** Ausente conserva la preferencia del mismo día. Un null explícito la retira. */
export function normalizePlanSchedule<T extends PlanDraft | PlanVersion>(candidate: T, current?: PlanVersion | null): T {
  const planId = "plan" in candidate ? candidate.plan.planId : candidate.planId;
  if (current && planId !== current.plan.planId) throw new RangeError("El horario pertenece a otra rutina.");
  const result = structuredClone(candidate);
  if (!current) return result;
  if (!Object.hasOwn(result, "weeklyFrequency") && current.weeklyFrequency !== undefined) {
    result.weeklyFrequency = current.weeklyFrequency;
  }
  const weekdays = new Map(current.days.map(day => [day.dayId, day.weekday]));
  for (const day of result.days) {
    const prior = weekdays.get(day.dayId);
    if (!Object.hasOwn(day, "weekday") && prior !== undefined) day.weekday = prior;
  }
  return result;
}

/** Un borrador puede conservar un conflicto pendiente, una versión a activar necesita caber. */
export function scheduleConflict(plan: AgendaInput): string | null {
  if (!plan || !Array.isArray(plan.days) || !plan.days.length) return "Faltan días en la rutina.";
  if (Object.hasOwn(plan, "weeklyFrequency") && plan.weeklyFrequency !== null && !isWeekday(plan.weeklyFrequency)) {
    return "Revisa la frecuencia semanal.";
  }
  if (plan.days.length > 7) return "No hay fechas libres para todos los días del ciclo.";
  const ids = new Set<string>();
  const fixed = new Set<Weekday>();
  for (const day of plan.days) {
    if (!day || typeof day.dayId !== "string" || !day.dayId || /[\s\0]/u.test(day.dayId) || ids.has(day.dayId)) {
      return "Falta la identidad de un día o está repetida.";
    }
    ids.add(day.dayId);
    if (!Object.hasOwn(day, "weekday") || day.weekday === null) continue;
    if (!isWeekday(day.weekday)) return "Revisa el día de la semana.";
    if (fixed.has(day.weekday)) return "Dos días fijos ocupan la misma fecha.";
    fixed.add(day.weekday);
  }
  return null;
}

/** Una sugerencia por día y ciclo en orden de plan. La frecuencia no multiplica las citas. */
export function materializeAgenda(anchorDate: LocalDate, plan: AgendaInput): AgendaDate[] {
  if (weekFromInput(anchorDate) === null) throw new RangeError("Revisa la fecha de activación.");
  const conflict = scheduleConflict(plan);
  if (conflict) throw new RangeError(conflict);

  // UTC solo representa el calendario civil. Nunca se suman horas al instante de activación.
  const anchor = new Date(anchorDate + "T12:00:00Z");
  const start = anchor.getUTCDay() || 7;
  const offsets = plan.days.map(day => day.weekday == null ? null : (day.weekday - start + 7) % 7);
  const occupied = new Set(offsets.filter(offset => offset !== null));
  const distribution = offsets.map((fixed, index) => {
    if (fixed !== null) return fixed;
    const suggested = Math.floor(7 * index / offsets.length);
    for (let step = 0; step < 7; step++) {
      const offset = (suggested + step) % 7;
      if (occupied.has(offset)) continue;
      occupied.add(offset);
      return offset;
    }
    throw new RangeError("No hay fechas libres para todos los días del ciclo.");
  });

  const dates: AgendaDate[] = [];
  for (let cycle = 0; cycle < RULES["review.blockWeeks"].value; cycle++) {
    for (const [index, day] of plan.days.entries()) {
      const civil = new Date(anchor);
      civil.setUTCDate(anchor.getUTCDate() + 7 * cycle + distribution[index]);
      const date = civil.toISOString().slice(0, 10);
      if (weekFromInput(date) === null) throw new RangeError("El bloque excede el calendario admitido.");
      dates.push({ dayId: day.dayId, cycle, weekday: day.weekday ?? null, date });
    }
  }
  return dates;
}
