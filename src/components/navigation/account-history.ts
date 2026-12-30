import type { CompletedSession } from "../../lib/live-session.ts";
import { exerciseLogFromSessions } from "../../lib/live-session.ts";
import type { SessionRead } from "../../lib/method/contracts.ts";
import { latestSessions, workPositions } from "../../lib/method/history.ts";
import type { MethodRecords } from "../../lib/method-client/types.ts";

/** El detalle efectivo de una sesión anterior lleva sus series, pero no el plan JSON de v1.
 * Permite contrastar el trabajo. Nunca equivale a un recibo ni libera el original. */
export async function inspectLegacy(records: Pick<MethodRecords, "session">, original: CompletedSession) {
  const result = await records.session(original.id);
  if (!result.ok || result.value.sessionId !== original.id) return "unknown";
  const row = result.value;
  if (row.state === "voided") return "voided";
  if (row.state !== "completed" || row.data.provenance !== "legacy") return "unknown";
  const { start, closedAt, positions } = row.data.closure;
  if (start.startedAt !== original.startedAt || closedAt !== original.completedAt ||
    positions.length !== original.sets.length) return "unknown";
  return positions.every(({ done, variant }, i) => {
    const set = original.sets[i];
    return done && done.v1Index === i && variant === set.exerciseId && done.completedAt === set.completedAt &&
      done.weightKg === set.weightKg && done.reps === set.reps && done.rir === set.rir && done.source === set.source;
  }) ? "found" : "unknown";
}

/** Solo para el resumen semanal anterior. El historial y sus acciones usan el lector de Perfil. */
export async function accountWeek(records: Pick<MethodRecords, "history">, from: string, current: () => boolean) {
  const sunday = new Date(from + "T12:00:00Z");
  sunday.setUTCDate(sunday.getUTCDate() + 6);
  const to = sunday.toISOString().slice(0, 10);
  const rows: SessionRead[] = [];
  let cursor: string | undefined;
  do {
    if (!current()) return;
    const page = await records.history({ from, to, cursor });
    if (!current() || !page.ok) return;
    rows.push(...page.value.items);
    cursor = page.value.nextCursor ?? undefined;
  } while (cursor);
  const sessions = latestSessions(rows);
  if (sessions.some(r => r.state === "incomplete")) return;
  const completed = sessions.flatMap(r => r.state === "completed" ? [r.data.closure] : []);
  if (completed.some(c => c.start.habitDate < from || c.start.habitDate > to)) return;
  const counts = exerciseLogFromSessions(completed.map(c => ({
    id: c.start.sessionId, sets: workPositions(c).map(p => ({ exerciseId: p.variant })),
  })));
  return { counts, sessions: completed.length, workSets: completed.reduce((n, c) => n + workPositions(c).length, 0) };
}
