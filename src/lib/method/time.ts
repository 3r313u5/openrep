import type { PlanDay, TimeBudget } from "./contracts.ts";
import { validBudget, validDay } from "./validation.ts";

/** Referencias personales explícitas en segundos. Un hueco nunca se toma como cero. */
export interface PersonalTiming {
  warmupSec?: number;
  warmupSetSec?: number;
  workSetSec?: number;
  stationChangeSec?: number;
  openRestSec?: number;
}

export function usefulMinutes(budget: TimeBudget): number | null {
  return validBudget(budget) && budget.changingRoomMinutes !== null ? budget.declaredMinutes - budget.changingRoomMinutes : null;
}

export function dayTiming(day: PlanDay, budget: TimeBudget | null, timing: PersonalTiming = {}) {
  if (!validDay(day) || (budget !== null && !validBudget(budget))) throw new RangeError("Revisa el día y el tiempo disponible.");
  const parts = { warmupSec: 0, warmupSetSec: 0, workSetSec: 0, stationChangeSec: 0, restSec: 0 };
  const missing = new Set<keyof PersonalTiming>();
  function count(key: keyof PersonalTiming, seconds: number | undefined) {
    if (seconds === undefined) {
      missing.add(key);
      return;
    }
    if (!Number.isSafeInteger(seconds) || seconds < 0 ||
      (seconds === 0 && (key === "workSetSec" || key === "warmupSetSec"))) {
      throw new RangeError("Revisa la duración indicada en segundos.");
    }
    parts[key === "openRestSec" ? "restSec" : key] += seconds;
  }
  const slots = [...day.slots].sort((a, b) => a.ordinal - b.ordinal);
  if (slots.length) count("warmupSec", timing.warmupSec);
  for (const [i, slot] of slots.entries()) {
    if (i > 0 && slot.variant !== slots[i - 1].variant) count("stationChangeSec", timing.stationChangeSec);
    const key = slot.kind === "work" ? "workSetSec" : "warmupSetSec";
    count(key, slot.unit === "seconds" ? slot.target.seconds! : timing[key]);
    // No existe un intervalo entre series después de la última.
    if (i + 1 < slots.length) count("openRestSec", slot.target.restSec ?? timing.openRestSec);
  }
  const minimumSec = Object.values(parts).reduce((sum, n) => sum + n, 0);
  const minutes = budget && usefulMinutes(budget);
  const marginSec = minutes === null ? null : minutes * 60 - minimumSec;
  const over = marginSec !== null ? marginSec < 0 || (marginSec === 0 &&
    (missing.has("workSetSec") || missing.has("warmupSetSec"))) : budget !== null && minimumSec > budget.declaredMinutes * 60;
  const fit = over ? "over" : missing.size || minutes === null ? "unknown" : "fits";
  return {
    parts, minimumSec, estimatedSec: missing.size ? null : minimumSec, missing: [...missing],
    usefulMinutes: minutes, maxMarginSec: marginSec, fit,
  } as const;
}
