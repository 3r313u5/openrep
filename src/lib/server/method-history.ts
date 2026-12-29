import { isDeepStrictEqual } from "node:util";
import { sessionWeek } from "../live-session.ts";
import type { CompletedSession } from "../live-session.ts";
import type { SessionClosure, SetCorrection } from "../method/contracts.ts";
import { applyCorrection, projectV1 } from "../method/history.ts";
import type { SqlExecutor } from "./db.ts";
import { conflict, identifier, invalid, missing, revision } from "./method-access.ts";
import { versionAt } from "./method-plans.ts";
import { requireOccurrence } from "./method-agenda.ts";
import { contentHash, sessionDetail } from "./method-reader.ts";
import { assertLimits, FUTURE_TOLERANCE_MS, insertSets, markVoided, UUID_V4 } from "./sessions.ts";

async function verifyOrigin(db: SqlExecutor, user: string, closure: SessionClosure) {
  const { origin, occurrenceId } = closure.start;
  if (origin.kind === "free") return;
  const version = await versionAt(db, user, identifier(origin.plan.planId), origin.plan.version);
  await requireOccurrence(db, user, version, origin.dayId, identifier(occurrenceId));
  const day = version.days.find(d => d.dayId === origin.dayId);
  if (!day) missing();
  const planned = closure.positions.filter(p => p.origin === "planned");
  if (planned.length !== day.slots.length) invalid();
  for (const slot of day.slots) {
    const row = planned.find(p => p.slotId === slot.slotId);
    if (!row || row.plannedVariant !== slot.variant || row.kind !== slot.kind || row.ordinal !== slot.ordinal) invalid();
    if (row.variant === slot.variant && (row.unit !== slot.unit || row.loadMode !== slot.loadMode ||
      !isDeepStrictEqual(row.target, slot.target))) invalid();
  }
}

export async function closeSession(db: SqlExecutor, user: string, base: number, closure: SessionClosure, now: Date) {
  const { start, closedAt } = closure;
  const { sessionId, occurrenceId, startedAt, habitDate } = start;
  revision(base, 0);
  if (!UUID_V4.test(sessionId) || Date.parse(closedAt) > now.getTime() + FUTURE_TOLERANCE_MS) invalid();
  const [present] = await db.query(`SELECT id FROM method_sessions WHERE user_id = $1 AND id = $2`, [user, sessionId]);
  if (present) conflict("session_conflict", { sessionId });
  await verifyOrigin(db, user, closure);
  if (occurrenceId !== null) {
    const [existing] = await db.query(`SELECT id FROM method_sessions
      WHERE user_id = $1 AND occurrence_id = $2 AND status = 'completed'`, [user, occurrenceId]);
    if (existing) conflict("occurrence_conflict", { sessionId: existing.id });
  }
  let projection: CompletedSession | null;
  try { projection = projectV1(closure); } catch { invalid(); }
  const week = sessionWeek(startedAt);
  if (week === null) invalid();
  await db.query(`INSERT INTO method_sessions
    (user_id,id,week_monday,started_at,completed_at,method_origin,occurrence_id,habit_date,status)
    VALUES ($1,$2,$3,$4,$5,TRUE,$6,$7,'completed')`, [user, sessionId, week, startedAt, closedAt, occurrenceId, habitDate]);
  if (projection) {
    await db.query(`INSERT INTO workout_sessions
      (user_id,id,week_monday,started_at,completed_at,status,plan_json,content_hash,created_at,updated_at,method_origin)
      VALUES ($1,$2,$3,$4,$5,'completed',$6::jsonb,$7,$8,$8,TRUE)`,
      [user, sessionId, week, startedAt, closedAt, JSON.stringify(projection.plan), contentHash(projection), now.toISOString()]);
    await insertSets(db, user, projection);
  }
  await db.query(`INSERT INTO method_closures (user_id, session_id, original) VALUES ($1,$2,$3::jsonb)`,
    [user, sessionId, JSON.stringify(closure)]);
  await assertLimits(db, user, new Set([week]));
  return { resourceId: sessionId, appliedRev: 1 };
}

export async function updateSession(db: SqlExecutor, user: string, id: string, base: number, correction: SetCorrection | null, now: Date) {
  if (correction && (correction.sessionId !== id || Date.parse(correction.correctedAt) > now.getTime() + FUTURE_TOLERANCE_MS)) invalid();
  const current = await sessionDetail(db, user, id);
  revision(base, current.rev);
  if (current.state !== "completed") conflict("session_conflict");
  if (correction) {
    const next = applyCorrection(current, base, correction);
    if (!next) conflict("revision_conflict");
    await db.query(`INSERT INTO method_corrections (user_id,session_id,rev,correction) VALUES ($1,$2,$3,$4::jsonb)`,
      [user, id, next.rev, JSON.stringify(correction)]);
    await db.query(`UPDATE method_sessions SET content_rev = $3 WHERE user_id = $1 AND id = $2`, [user, id, next.rev]);
  } else {
    await markVoided(db, user, id, now);
  }
  return { resourceId: id, appliedRev: base + 1 };
}
