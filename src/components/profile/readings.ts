import type { EffectiveSession, LoadMode, SessionPointer, SessionPosition, SessionRead, SessionTotals, SetFigures, StrengthReference, Measure } from "../../lib/method/contracts.ts";
import { sessionPositionLabel } from "../live/position-labels.ts";
import type { CurrentPlan, MethodRecords, MethodState, Operation, Page, Task } from "../../lib/method-client/types.ts";
import { latestSessions } from "../../lib/method/history.ts";
import { sessionTotals, volumeDisplay, type MuscleMap } from "../../lib/method/metrics.ts";
import { habitDateAt, validateCurrentPlanRead, validateOperationData, validateSessionRead } from "../../lib/method/validation.ts";
import { MUSCLES, type MuscleId } from "../../lib/training-model.ts";

export type Completed = Extract<SessionRead, {state: "completed"}>;
export type Entry = Measure | StrengthReference;
export const entryId = (row: Entry) => "measureId" in row ? row.measureId : row.referenceId;
export const documentKey = (measure: boolean, id: string) => (measure ? "m:" : "r:") + id;
export const modes: Record<LoadMode, string> = {
  total: "Carga total", per_side: "Por lado", bodyweight: "Autocarga", unknown: "Modo sin verificar",
};

const format = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 3, useGrouping: "always" });
export const number = (n: number) => format.format(n);
export const today = () => habitDateAt(new Date().toISOString())!;
export function dateLabel(date: string, year = true) {
  return new Date(date + "T12:00:00Z").toLocaleDateString("es-ES", {
    timeZone: "UTC", day: "numeric", month: "long", year: year ? "numeric" : undefined,
  });
}
export function figuresText(f: SetFigures) {
  if (f.seconds !== null) return number(f.seconds) + " s";
  const kg = f.weightKg === null ? "" : number(f.weightKg) + " kg";
  const reps = f.reps === null ? "" : number(f.reps) + (kg ? "" : " repeticiones");
  return [kg, reps].filter(Boolean).join(" × ") || "Sin datos";
}
export function seriesText(t: SessionTotals, work = false) {
  const count = t.compliance ? t.compliance.done + " de " + t.compliance.planned : String(t.workSets);
  return count + ((t.compliance?.planned ?? t.workSets) === 1 ? " serie" : " series") + (work ? " de trabajo" : "") +
    (t.workSeconds ? " · " + number(t.workSeconds) + " s de trabajo" : "");
}

export function positionName(session: EffectiveSession, row: SessionPosition) {
  const {positions, start} = session.closure;
  const label = session.provenance === "method" && start && sessionPositionLabel(positions, row.positionId, start);
  return label || (row.kind === "warmup" ? "Aproximación" : "Serie");
}

export function sessionWhen(read: SessionRead) {
  if (read.state !== "completed") return;
  const {habitDate, startedAt, startZone} = read.data.closure.start;
  if (read.data.provenance !== "method") return dateLabel(habitDate);
  return dateLabel(habitDate) + " a las " + new Date(startedAt).toLocaleTimeString("es-ES", {timeZone:startZone});
}

export function removalNotice(when?: string) {
  return when ? "Sesión anulada · " + when : "Sesión anulada. Se ha retirado del historial.";
}

export function breakdown(session: EffectiveSession, totals: SessionTotals) {
  const warmups = session.closure.positions.filter(row => row.kind === "warmup");
  const done = warmups.filter(row => row.done).length;
  const lines = [seriesText(totals, !!warmups.length)];
  if (done) lines.push(done + (done === 1 ? " aproximación hecha" : " aproximaciones hechas"));
  if (totals.compliance && totals.extras) lines.push(totals.extras + (totals.extras === 1 ? " serie extra" : " series extra"));
  const onlyWarmups = done > 0 && !totals.workSets;
  // El modo persistido describe solo trabajo. Una aproximación también es una ejecución.
  if (!totals.workSets && !done) lines.push("Cierre vacío");
  return {lines, onlyWarmups};
}

export function completionText({compliance}: SessionTotals) {
  if (!compliance?.planned) return "";
  const {done, planned} = compliance;
  const rounded = Math.round(done / planned * 100);
  return done < planned && rounded === 100 ? "Más del 99 %" : rounded + " %";
}
export function totalText(t: ReturnType<typeof sessionTotals>) {
  return t.workSets && t.tonnageKg !== null ? number(t.tonnageKg) + " kg" : null;
}

/** La reserva local acompaña al estado de la cita, incluso si ya no está disponible. */
export function agendaRows({reservations, ...read}: CurrentPlan) {
  if (!validateCurrentPlanRead(read)) throw new Error();
  const states = new Map(read.agenda?.states.map(row => [row.occurrenceId, row.status]));
  const holds = new Map(reservations.map(row => [row.occurrenceId, row.phase]));
  if (holds.size !== reservations.length || reservations.some(row => !states.has(row.occurrenceId)))
    throw new Error();
  return read.occurrences.map(({occurrenceId:id, dayId, date}) => {
    const day = read.data?.days.find(day => day.dayId === dayId);
    const status = states.get(id);
    if (!day || !status) throw new Error();
    return {day, date, id, status, reservation:holds.get(id)};
  }).sort((a, b) => a.date.localeCompare(b.date));
}

// Solo hay cero acreditado cuando había una previsión concreta y no se hizo trabajo.
function performedVolume(id: MuscleId, map?: MuscleMap, target?: MuscleMap) {
  return map?.physicalSets === 0 && target?.twelfths[id] != null ? 0 : map?.twelfths[id] ?? null;
}

export function leadingMuscle(map: MuscleMap, target?: MuscleMap) {
  let best = -1;
  let selected = MUSCLES[0].id;
  for (const {id} of MUSCLES) {
    const value = performedVolume(id, map, target) ?? -1;
    if (value > best) {
      best = value;
      selected = id;
    }
  }
  return selected;
}

export function muscleReading(id: MuscleId, actual: MuscleMap | undefined, plan: MuscleMap | undefined,
  period: "same" | "week" | "routine") {
  const made = volumeDisplay(performedVolume(id, actual, plan));
  const target = volumeDisplay(plan?.twelfths[id] ?? null);
  const known = (value: number | null, map: MuscleMap | undefined, label: string) =>
    value === null ? (map?.physicalSets ? "Sin clasificar" : "Sin datos") : number(value) + " " + label;
  const actualText = known(made.sets, actual, made.sets === 1 ? "hecha" : "hechas");
  const plannedText = known(target.sets, plan, target.sets === 1 ? "prevista" : "previstas");
  const forecast = period === "routine" ? " en la rutina" : " por semana";
  const text = period === "same" && made.sets !== null && target.sets !== null
    ? actualText + " de " + plannedText
    : actualText === plannedText ? actualText
    : [actual && actualText + " en 7 días", plan && plannedText + forecast].filter(Boolean).join(" · ");
  return { made, target, text };
}

export function confirmed(op: Operation) {
  return op.state === "confirmed" || op.state === "local";
}

export function summaryOperation(state: MethodState, opId: string) {
  if (!state.readable || state.status !== "ready" || state.active || state.pending.some(op => op.opId === opId)) return null;
  const op = state.summaries.find(o => o.opId === opId && o.kind === "POST /closures");
  if (!op || !confirmed(op) || op.current?.state !== "completed" ||
    op.current.sessionId !== op.resourceId || !validateSessionRead(op.current)) return null;
  return op;
}

/** Solo mínimos de revisión durante esta visita. Nunca conserva cifras ni cuerpos. */
export class Observed {
  private sessions = new Map<string, SessionPointer>();
  private entries = new Map<string, number>();
  private deleted = new Set<string>();

  voided(sessionId: string) {
    return this.sessions.get(sessionId)?.state === "voided";
  }

  observe({sessionId, rev, state}: SessionPointer) {
    const old = this.sessions.get(sessionId);
    if (!old || rev >= old.rev) this.sessions.set(sessionId, {
      sessionId, rev, state: old?.state === "voided" ? "voided" : state,
    });
  }

  effective(rows: readonly SessionRead[], state: MethodState) {
    for (const op of [...state.summaries, ...state.pending]) {
      if (op.current && op.current.sessionId === op.resourceId) this.observe(op.current);
    }
    const unique = latestSessions(rows);
    if (unique.length !== new Set(rows.map(s => s.sessionId)).size) throw new Error();
    const pointers = unique.flatMap(row => {
      const min = this.sessions.get(row.sessionId);
      if (min?.state === "voided") return [{...min, rev:Math.max(min.rev, row.rev)}];
      return min && min.rev > row.rev ? [min] : [];
    });
    const checked = latestSessions(unique, pointers);
    for (const row of checked) this.observe(row);
    return checked;
  }

  document(key: string, rev: number, deleted: boolean) {
    if (!Number.isSafeInteger(rev) || rev <= 0 || rev < (this.entries.get(key) ?? 0) ||
      (!deleted && this.deleted.has(key))) throw new Error();
    if (deleted) this.deleted.add(key);
    this.entries.set(key, rev);
  }

  removed(key: string) {
    return this.deleted.has(key);
  }

  async detail(records: MethodRecords, measure: boolean, id: string, valid: () => boolean) {
    const key = documentKey(measure, id);
    if (this.deleted.has(key)) return {rev:this.entries.get(key)!, data:null, deleted:true} as const;
    // La página no transporta rev. Desde que se pide este detalle no basta una fila sin verificar.
    if (!this.entries.has(key)) this.entries.set(key, 0);
    const result = measure ? await value(records.measure(id)) : await value(records.reference(id));
    if (!valid()) throw new Error();
    this.document(key, result.rev, !!result.deleted);
    if (!result.deleted && (!result.data || entryId(result.data) !== id || !this.live([result.data], measure).length))
      throw new Error();
    return result;
  }

  async page(records: MethodRecords, rows: readonly Entry[], measure: boolean, valid: () => boolean) {
    const checked: Entry[] = [];
    for (const row of this.live(rows, measure)) {
      const id = entryId(row);
      if (!this.entries.has(documentKey(measure, id))) checked.push(row);
      else {
        if (!valid()) throw new Error();
        const fresh = await this.detail(records, measure, id, valid);
        if (fresh.data) checked.push(fresh.data);
      }
    }
    return checked;
  }

  live(items: readonly Entry[], measures: boolean) {
    return items.filter(row => {
      if (!validateOperationData(measures ? "PUT /measures/{id}" : "PUT /references/{id}", row)) throw new Error();
      return !this.deleted.has(documentKey(measures, entryId(row)));
    });
  }
}

export async function value<T>(task: Task<T>) {
  const result = await task;
  if (!result.ok) throw result;
  return result.value;
}

export type PageRequest<T> = (cursor?: string) => Task<Page<T>>;
export type Position = { cursors: (string | undefined)[]; index: number };
export const first: Position = { cursors: [undefined], index: 0 };

/** Recuperar la misma página tras una invalidación, sin mezclar dos cortes. */
export async function pageAt<T>(request: PageRequest<T>, at: Position, valid: () => boolean) {
  let index = at.index;
  let cursors = at.cursors.slice(0, index + 1);
  let restarted = false;
  while (valid()) {
    const result = await request(cursors[index]);
    if (!result.ok) {
      if (!restarted && result.code === "cursor_stale" && index > 0) {
        restarted = true;
        index = 0;
        cursors = [undefined];
        continue;
      }
      throw result;
    }
    const { items, nextCursor } = result.value;
    if (!Array.isArray(items) || (nextCursor !== null && (!nextCursor || cursors.includes(nextCursor)))) throw new Error();
    if (nextCursor) cursors.push(nextCursor);
    if (!nextCursor || index === at.index) return { items, cursors, index, restarted };
    index++;
  }
  throw { reason: "stale" };
}

/** Agregados de un intervalo delimitado. Un corte interrumpido nunca se publica como completo. */
export async function collect<T>(request: PageRequest<T>, valid: () => boolean) {
  const items: T[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  while (valid() && seen.size < 100) {
    const page = await value(request(cursor));
    items.push(...page.items);
    if (page.nextCursor === null) return items;
    if (!page.nextCursor || seen.has(page.nextCursor)) throw new Error();
    seen.add(page.nextCursor);
    cursor = page.nextCursor;
  }
  throw new Error();
}
