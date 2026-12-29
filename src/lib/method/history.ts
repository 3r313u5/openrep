/** Reconstrucción desde hechos confirmados de una sola identidad. */
import { canonicalSession, parseCompletedSession, parseStoredSession, sessionWeek } from "../live-session.ts";
import type { CompletedSession, PlannedExercise, StoredSession } from "../live-session.ts";
import { CATALOG_VERSION } from "./contracts.ts";
import type {
  DataProvenance, DoneSet, LoadMode, SessionClosure, SessionPointer, SessionPosition, SessionRead,
  SetCorrection, VariantId,
} from "./contracts.ts";
import { RULES } from "./rules.ts";
import { habitDateAt, validateOperationData, validateSessionRead } from "./validation.ts";

/** Solo la proyección inicial se guarda en v1. El índice es estable aunque se corrija la serie. */
export function projectV1(closure: SessionClosure): CompletedSession | null {
  const { start, positions } = closure;
  const sets: CompletedSession["sets"] = [];
  const plan = new Map<VariantId, PlannedExercise>();
  for (const p of positions) {
    if (p.unit !== "reps" || p.kind !== "work") continue;
    if (p.done) {
      const { source, completedAt, reps, weightKg, rir, v1Index } = p.done;
      if (v1Index === null || sets[v1Index]) throw new RangeError("Índice de serie incompatible.");
      sets[v1Index] = { exerciseId: p.variant, completedAt, source, weightKg, reps, rir };
    }
    if (!p.done && p.origin !== "planned") continue;
    const entry = plan.get(p.variant);
    if (entry) {
      if (p.origin === "planned") entry.target.sets++;
    } else {
      const t = p.target;
      plan.set(p.variant, { exerciseId: p.variant, target: {
        sets: p.origin === "planned" ? 1 : 0, reps: t?.reps ?? null, weightKg: t?.weightKg ?? null,
        rir: t?.rir ?? null, restSec: t?.restSec ?? null,
      } });
    }
  }
  if (!sets.length) return null;
  for (const entry of plan.values()) {
    if (!entry.target.sets) entry.target.sets = sets.filter(s => s.exerciseId === entry.exerciseId).length;
  }
  const parsed = parseCompletedSession({
    id: start.sessionId, startedAt: start.startedAt, completedAt: closure.closedAt, weekMonday: sessionWeek(start.startedAt),
    plan: [...plan.values()], sets,
  });
  if (!parsed.ok) throw new RangeError(parsed.error);
  return parsed.session;
}

function legacyClosure(v1: StoredSession, modes: readonly LoadMode[] | undefined): SessionClosure | null {
  const startZone = RULES["habit.day"].value.defaultZone;
  const habitDate = habitDateAt(v1.startedAt, startZone);
  if (!habitDate || (modes && modes.length !== v1.sets.length)) return null;
  return {
    start: {
      sessionId: v1.id, occurrenceId: null, startedAt: v1.startedAt, startZone, habitDate,
      origin: { kind: "free" }, rulesVersion: null, catalogVersion: CATALOG_VERSION, plannedAtStart: null,
    },
    mode: "complete", endReason: null, closedAt: v1.completedAt,
    positions: v1.sets.map(({ exerciseId, ...set }, index) => ({
      positionId: "v1:" + index, ordinal: index + 1, kind: "work", origin: "extra", slotId: null,
      plannedVariant: null, variant: exerciseId, unit: "reps", loadMode: modes?.[index] ?? "unknown",
      target: null, proposal: null, adjustment: null, state: "done", perceived: null,
      done: { ...set, rev: 1, v1Index: index, rirSource: set.rir === null ? null : "legacy", seconds: null },
    })),
  };
}

/** No muta la fila original. El servidor serializa también la revisión de la sesión. */
export function applyCorrection(read: SessionRead, baseRev: number, correction: SetCorrection): SessionRead | null {
  if (!validateSessionRead(read) || read.state !== "completed" || read.rev !== baseRev ||
    !validateOperationData("POST /sessions/{sessionId}/corrections", correction) ||
    correction.sessionId !== read.sessionId) return null;
  const { closure } = read.data;
  const row = closure.positions.find(p => p.positionId === correction.positionId);
  if (!row?.done || row.done.rev !== correction.baseSetRev ||
    Date.parse(correction.correctedAt) < Date.parse(closure.closedAt)) return null;
  const { changes } = correction;
  if ((row.unit === "seconds" && "reps" in changes) || (row.unit === "reps" && "seconds" in changes)) return null;
  const done: DoneSet = { ...row.done, ...changes, rev: row.done.rev + 1 };
  if ("rir" in changes) done.rirSource = done.rir === null ? null : "visible";
  const positions = closure.positions.map(p => p === row ? { ...p, done } : p);
  const updated = { ...read, rev: read.rev + 1, data: { ...read.data, closure: { ...closure, positions } } };
  return validateSessionRead(updated) ? updated : null;
}

export interface SessionFacts {
  sessionId: string;
  rev: number;
  provenance: DataProvenance;
  voided?: boolean;
  closure?: SessionClosure | null;
  /** Si se incluye con method, se contrasta íntegra contra el original, antes de corregir. */
  v1?: StoredSession | null;
  corrections?: readonly SetCorrection[];
  /** Solo cuando la carga se documentó por fila. Nunca deducir kilos totales del nombre. */
  legacyModes?: readonly LoadMode[];
}

export function effectiveSession(input: SessionFacts): SessionRead {
  const { sessionId, rev, provenance, v1, corrections = [] } = input;
  const incomplete: SessionRead = { sessionId, rev, state: "incomplete", data: null };
  const voided: SessionRead = { sessionId, rev, state: "voided", data: null };
  if (input.voided) return voided;
  const stored = v1 == null ? null : parseStoredSession(v1);
  if (stored && (!stored.ok || stored.session.id !== sessionId)) return incomplete;
  if (stored?.ok && stored.session.status === "voided") return voided;
  if (!Array.isArray(corrections) || rev !== corrections.length + 1) return incomplete;

  let closure: SessionClosure | null;
  if (provenance === "legacy") {
    if (input.closure || !stored?.ok) return incomplete;
    closure = legacyClosure(stored.session, input.legacyModes);
  } else {
    if (!validateOperationData("POST /closures", input.closure)) return incomplete;
    closure = input.closure;
    if (Object.hasOwn(input, "v1")) {
      try {
        const expected = projectV1(closure);
        if (expected ? !stored?.ok || canonicalSession(expected) !== canonicalSession(stored.session) : v1 !== null) return incomplete;
      } catch {
        return incomplete;
      }
    }
  }
  if (!closure) return incomplete;
  let read: SessionRead = { sessionId, rev: 1, state: "completed", data: { provenance, closure } };
  if (!validateSessionRead(read)) return incomplete;
  for (const correction of corrections) {
    const next = applyCorrection(read, read.rev, correction);
    if (!next) return incomplete;
    read = next;
  }
  return read;
}

/** C8. Un puntero aún sin detalle fija el mínimo de revisión, nunca acredita trabajo. */
export function latestSessions(reads: readonly SessionRead[], pointers: readonly SessionPointer[] = []): SessionRead[] {
  const result = new Map<string, SessionRead>();
  for (const entry of [...reads, ...pointers]) {
    const { sessionId, rev } = entry;
    if (typeof sessionId !== "string" || !Number.isSafeInteger(rev) || rev <= 0) continue;
    const last = result.get(sessionId);
    if (last && last.rev > rev) continue;
    if (entry.state === "voided" || last?.state === "voided") {
      result.set(sessionId, { sessionId, rev, state: "voided", data: null });
    } else if (validateSessionRead(entry) && entry.state === "completed") {
      if (entry.data.provenance === "legacy" && last && (last.state === "incomplete" ||
        (last.state === "completed" && last.data.provenance === "method"))) {
        if (rev > last.rev) result.set(sessionId, { sessionId, rev, state: "incomplete", data: null });
        continue;
      }
      result.set(sessionId, entry);
    } else if (!last || rev > last.rev || entry.state === "incomplete") {
      result.set(sessionId, { sessionId, rev, state: "incomplete", data: null });
    }
  }
  return [...result.values()];
}

export function workPositions(closure: SessionClosure) {
  return closure.positions.filter((p): p is SessionPosition & { done: DoneSet } =>
    p.kind === "work" && p.state === "done" && p.done !== null);
}
