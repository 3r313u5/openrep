/** Derivados de una lectura vigente. Nunca se persisten ni se suman a las anotaciones manuales. */
import { estimateOneRepMax } from "../training-exercises.ts";
import { intensity, MUSCLES, weekFromInput } from "../training-model.ts";
import type { MuscleId } from "../training-model.ts";
import type {
  DoneSet, EffectiveSession, LoadMode, OneRepMaxEstimate, PlanDay, SessionRead, SessionTotals,
  SetFigures, SetUnit, StrengthReference, VariantId,
} from "./contracts.ts";
import { latestSessions, workPositions } from "./history.ts";
import { CONTRIBUTIONS, RULES, RULES_VERSION, TWELFTHS_PER_SET } from "./rules.ts";
import type { ContributionRow } from "./rules.ts";
import { validateOperationData } from "./validation.ts";

function completed(reads: readonly SessionRead[]) {
  return latestSessions(reads).flatMap(r => r.state === "completed" ? [r.data] : []);
}

export function sessionTotals({ closure }: EffectiveSession): SessionTotals {
  const planned = closure.start.plannedAtStart;
  const rows = workPositions(closure);
  const worked = new Set(rows.map(p => p.positionId));
  let workSeconds = 0, counted = 0, tonnage = 0, extras = 0;
  for (const { done, unit, loadMode, origin } of rows) {
    if (origin === "extra") extras++;
    if (unit === "seconds") workSeconds += done.seconds!;
    if (unit === "reps" && loadMode === "total" && done.weightKg !== null && done.reps !== null) {
      tonnage += done.weightKg * done.reps;
      counted++;
    }
  }
  return {
    workSets: rows.length, workSeconds, extras,
    tonnageKg: counted || !rows.length ? tonnage : null, tonnageCoverage: { counted, of: rows.length },
    compliance: planned === null ? null : { done: planned.filter(id => worked.has(id)).length, planned: planned.length },
  };
}

export function habit(reads: readonly SessionRead[]) {
  const dates = [...new Set(completed(reads).map(s => s.closure.start.habitDate))].sort();
  return { dates, count: dates.length };
}

/** Solo se llama al conciliar un cierre nuevo. La interfaz guarda si ya ofreció el reto. */
export function offerRirPractice(before: readonly SessionRead[], confirmed: SessionRead, alreadyOffered: boolean): boolean {
  const day = RULES["rir.invitation"].value.day;
  return !alreadyOffered && confirmed.state === "completed" && confirmed.data.provenance === "method" &&
    habit(before).count === day - 1 && habit([...before, confirmed]).count === day;
}

export type MuscleTwelfths = Record<MuscleId, number | null>;
export type ContributionTable = Readonly<Partial<Record<VariantId, ContributionRow>>>;
export interface MuscleMap {
  physicalSets: number;
  twelfths: MuscleTwelfths;
  byVariant: Partial<Record<VariantId, { physicalSets: number; twelfths: MuscleTwelfths }>>;
}

function blank(): MuscleTwelfths {
  return Object.fromEntries(MUSCLES.map(m => [m.id, null])) as MuscleTwelfths;
}

export function muscleMap(variants: readonly VariantId[], table: ContributionTable = CONTRIBUTIONS): MuscleMap {
  const twelfths = blank();
  const byVariant: MuscleMap["byVariant"] = {};
  for (const variant of variants) {
    const group = byVariant[variant] ??= { physicalSets: 0, twelfths: blank() };
    group.physicalSets++;
    for (const { id } of MUSCLES) {
      const contribution = table[variant]?.[id];
      if (contribution === undefined) continue;
      twelfths[id] = (twelfths[id] ?? 0) + contribution;
      group.twelfths[id] = (group.twelfths[id] ?? 0) + contribution;
    }
  }
  return { physicalSets: variants.length, twelfths, byVariant };
}

export function plannedMap(days: readonly PlanDay[], table?: ContributionTable) {
  return muscleMap(days.flatMap(d => d.slots.filter(s => s.kind === "work").map(s => s.variant)), table);
}

function performed(sessions: readonly EffectiveSession[], table?: ContributionTable) {
  return muscleMap(sessions.flatMap(s => workPositions(s.closure).map(p => p.variant)), table);
}

export function actualMap(reads: readonly SessionRead[], table?: ContributionTable) {
  return performed(completed(reads), table);
}

/** Referencia común para ambas vistas. El color representa volumen. */
export function volumeDisplay(twelfths: number | null, scale: number = RULES["volume.weeklySets"].value.max) {
  const sets = twelfths === null ? null : twelfths / TWELFTHS_PER_SET;
  return { sets, intensity: intensity(sets, scale) };
}

export function sessionTimes({ closure }: EffectiveSession) {
  const times = closure.positions.flatMap(p => p.done ? [p.done] : [])
    .sort((a, b) => Date.parse(a.completedAt) - Date.parse(b.completedAt));
  const intervalsSec: number[] = [];
  for (let i = 1; i < times.length; i++) {
    const prior = times[i - 1];
    const next = times[i];
    if (prior.source === "tap" && next.source === "tap") {
      intervalsSec.push((Date.parse(next.completedAt) - Date.parse(prior.completedAt)) / 1000);
    }
  }
  return {
    totalSec: (Date.parse(closure.closedAt) - Date.parse(closure.start.startedAt)) / 1000,
    intervalsSec, includesBulk: times.some(d => d.source === "plan"),
  };
}

interface Stimulus {
  sessionId: string;
  at: string;
  precision: "tap" | "bulk";
  hoursSincePrevious: number | null;
}

function frequency(sessions: readonly EffectiveSession[], table: ContributionTable) {
  const result: Partial<Record<MuscleId, Stimulus[]>> = {};
  const threshold = RULES["stimulus.relevantSets"].value * TWELFTHS_PER_SET;
  for (const { closure } of sessions) {
    const rows = workPositions(closure).sort((a, b) => Date.parse(a.done.completedAt) - Date.parse(b.done.completedAt));
    for (const { id } of MUSCLES) {
      const contributions = rows.filter(p => (table[p.variant]?.[id] ?? 0) > 0);
      if (contributions.reduce((sum, p) => sum + table[p.variant]![id]!, 0) < threshold) continue;
      const tap = contributions.find(p => p.done.source === "tap");
      (result[id] ??= []).push({
        sessionId: closure.start.sessionId, at: tap?.done.completedAt ?? contributions[0].done.completedAt,
        precision: tap ? "tap" : "bulk", hoursSincePrevious: null,
      });
    }
  }
  for (const entries of Object.values(result)) {
    entries.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    for (let i = 1; i < entries.length; i++) {
      const prior = entries[i - 1];
      const next = entries[i];
      if (prior.precision === "tap" && next.precision === "tap") {
        next.hoursSincePrevious = (Date.parse(next.at) - Date.parse(prior.at)) / 3_600_000;
      }
    }
  }
  return result;
}

export function trainingWindows(reads: readonly SessionRead[], today: string, table: ContributionTable = CONTRIBUTIONS) {
  const monday = weekFromInput(today);
  if (!monday) throw new RangeError("Revisa la fecha de consulta.");
  const first = new Date(Date.parse(today + "T00:00:00Z") - 6 * 86_400_000).toISOString().slice(0, 10);
  const sessions = completed(reads);
  const agenda = sessions.filter(s => weekFromInput(s.closure.start.habitDate) === monday);
  const toDate = sessions.filter(s => s.closure.start.habitDate <= today);
  return {
    agenda: { monday, ...performed(agenda, table) },
    lastSeven: { from: first, to: today, ...performed(toDate.filter(s => s.closure.start.habitDate >= first), table) },
    frequency: frequency(toDate, table),
  };
}

function estimate(
  variant: VariantId, f: SetFigures, from: OneRepMaxEstimate["from"],
): OneRepMaxEstimate | null {
  if (f.rir == null || f.seconds !== null) return null;
  const valueKg = estimateOneRepMax(f.weightKg, f.reps, f.rir);
  return valueKg === null ? null : { variant, valueKg, formula: RULES["estimation.formula"].value.id, rulesVersion: RULES_VERSION, from };
}

export function estimateReference(reference: StrengthReference): OneRepMaxEstimate | null {
  if (!validateOperationData("PUT /references/{id}", reference) || reference.kind !== "recent_set" ||
    reference.loadMode === "unknown" || reference.loadMode === "bodyweight") return null;
  return estimate(reference.variant, reference.figures, { kind: "reference", referenceId: reference.referenceId });
}

export interface ExerciseSeries {
  sessionId: string;
  positionId: string;
  date: string;
  done: DoneSet;
  estimate: OneRepMaxEstimate | null;
}

export interface ExerciseHistory {
  variant: VariantId;
  unit: SetUnit;
  loadMode: LoadMode;
  series: ExerciseSeries[];
  /** Última observación con magnitud conocida, sin transformar un objetivo copiado en marca. */
  lastMark: ExerciseSeries | null;
  references: StrengthReference[];
  bestEstimate: OneRepMaxEstimate | null;
  testedMax: StrengthReference | null;
}

/** Agrupar por variante, unidad y convención evita comparar un lado con el peso total. */
export function exerciseHistory(reads: readonly SessionRead[], references: readonly StrengthReference[] = []) {
  const histories = new Map<string, ExerciseHistory>();
  function find(variant: VariantId, unit: SetUnit, loadMode: LoadMode) {
    const key = [variant, unit, loadMode].join("/");
    const group: ExerciseHistory = histories.get(key) ??
      { variant, unit, loadMode, series: [], references: [], lastMark: null, bestEstimate: null, testedMax: null };
    histories.set(key, group);
    return group;
  }
  function mark(group: ExerciseHistory, next: OneRepMaxEstimate | null) {
    if (next && (!group.bestEstimate || group.bestEstimate.valueKg < next.valueKg)) group.bestEstimate = next;
  }
  for (const { closure } of completed(reads)) {
    const { sessionId, habitDate } = closure.start;
    for (const { variant, unit, loadMode, done, positionId } of workPositions(closure)) {
      const group = find(variant, unit, loadMode);
      const next = done.rirSource === "visible" && (loadMode === "total" || loadMode === "per_side") ?
        estimate(variant, done, { kind: "set", sessionId, positionId }) : null;
      group.series.push({ sessionId, positionId, date: habitDate, done, estimate: next });
      mark(group, next);
    }
  }
  for (const ref of references) {
    if (!validateOperationData("PUT /references/{id}", ref)) continue;
    const group = find(ref.variant, ref.figures.seconds === null ? "reps" : "seconds", ref.loadMode);
    group.references.push(ref);
    if (ref.kind === "tested_max" && (!group.testedMax || ref.figures.weightKg! > group.testedMax.figures.weightKg!)) {
      group.testedMax = ref;
    }
    mark(group, estimateReference(ref));
  }
  for (const group of histories.values()) {
    group.series.sort((a, b) => Date.parse(b.done.completedAt) - Date.parse(a.done.completedAt));
    group.lastMark = group.series.find(({ done }) => done.rirSource !== "bulk_target" &&
      (done.weightKg !== null || done.reps !== null || done.seconds !== null)) ?? null;
    group.references.sort((a, b) => b.date.localeCompare(a.date));
  }
  return [...histories.values()];
}
