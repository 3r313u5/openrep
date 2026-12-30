import { createHash } from "node:crypto";
import { canonicalSession, parseStoredSession, sessionWeek } from "../live-session.ts";
import type { CompletedSession } from "../live-session.ts";
import type { OccurrenceState, SessionClosure, SessionPointer, SessionRead, SetCorrection } from "../method/contracts.ts";
import { effectiveSession, latestSessions } from "../method/history.ts";
import { habit, offerRirPractice } from "../method/metrics.ts";
import { RULES } from "../method/rules.ts";
import { validateSessionRead } from "../method/validation.ts";
import { exerciseById } from "../training-exercises.ts";
import { weekFromInput } from "../training-model.ts";
import { isoTime } from "./auth.ts";
import type { SqlExecutor } from "./db.ts";
import { identifier, invalid, missing, pagination, PAGE_SIZE } from "./method-access.ts";

export function contentHash(session: CompletedSession) {
  return createHash("sha256").update(canonicalSession(session)).digest("hex");
}

type FactRow = {
  user_id: string; id: string; method_origin: boolean; content_rev: number; status: string; occurrence_id: string | null;
  started_at: Date; completed_at: Date; habit_date: string; week_monday: string; projection_status: string | null;
  original: SessionClosure | null; changes: { rev: number; data: SetCorrection }[] | null;
  projection: { id: string; week_monday: string; started_at: string; completed_at: string; plan_json: unknown;
    content_hash: string; method_origin: boolean; status: string } | null;
  sets: { position: number; exercise_id: string; weight_kg: number | null; reps: number | null;
    rir: number | null; source: string; completed_at: string }[] | null;
};

// A diferencia del listado histórico v1, no se filtran ni renumeran filas de la proyección.
function reconstruct(row: FactRow): SessionRead {
  const sessionId = row.id, rev = row.content_rev;
  if (row.status === "voided" || row.projection_status === "voided") {
    return { sessionId, rev: rev + 1, state: "voided", data: null };
  }
  const incomplete: SessionRead = { sessionId, rev, state: "incomplete", data: null };
  try {
    let v1 = null;
    const p = row.projection;
    if (p) {
      const sets = row.sets ?? [];
      if (p.method_origin !== row.method_origin || sets.some((s, i) => s.position !== i)) return incomplete;
      const parsed = parseStoredSession({
        id: p.id, weekMonday: p.week_monday, startedAt: isoTime(p.started_at), completedAt: isoTime(p.completed_at),
        status: p.status, plan: p.plan_json, sets: sets.map(s => ({
          exerciseId: s.exercise_id, weightKg: s.weight_kg, reps: s.reps, rir: s.rir, source: s.source, completedAt: isoTime(s.completed_at),
        })),
      });
      if (!parsed.ok || contentHash(parsed.session) !== p.content_hash) return incomplete;
      v1 = parsed.session;
    }
    const changes = row.changes ?? [];
    if (changes.some((change, i) => change.rev !== i + 2)) return incomplete;
    const read = effectiveSession({
      sessionId, rev, provenance: row.method_origin ? "method" : "legacy", v1, closure: row.original,
      corrections: changes.map(c => c.data),
    });
    if (!validateSessionRead(read)) return incomplete;
    if (read.state === "completed") {
      const { start, closedAt } = read.data.closure;
      if (start.habitDate !== row.habit_date || start.occurrenceId !== row.occurrence_id ||
        sessionWeek(start.startedAt) !== row.week_monday || isoTime(row.started_at) !== isoTime(start.startedAt) ||
        isoTime(row.completed_at) !== isoTime(closedAt)) return incomplete;
    }
    return read;
  } catch { return incomplete; }
}

// Una baja basta para determinar el estado. Ni el detalle ni la agenda recuperan su contenido.
const visible = "h.status = 'completed' AND w.status IS DISTINCT FROM 'voided'";
const facts = `SELECT h.*, w.status AS projection_status, c.original,
       CASE WHEN ${visible} THEN to_jsonb(w) END AS projection,
       CASE WHEN ${visible} THEN (SELECT jsonb_agg(to_jsonb(s) ORDER BY s.position) FROM workout_sets s
          WHERE s.user_id = h.user_id AND s.session_id = h.id) END AS sets,
       CASE WHEN ${visible} THEN (SELECT jsonb_agg(jsonb_build_object('rev',r.rev,'data',r.correction) ORDER BY r.rev) FROM method_corrections r
          WHERE r.user_id = h.user_id AND r.session_id = h.id) END AS changes
     FROM method_sessions h
     LEFT JOIN workout_sessions w ON w.user_id = h.user_id AND w.id = h.id
     LEFT JOIN method_closures c ON c.user_id = h.user_id AND c.session_id = h.id AND ${visible}
     WHERE h.user_id = $1`;

export async function occurrenceStates(db: SqlExecutor, user: string, ids: string[]): Promise<OccurrenceState[]> {
  // Solo una cita existente sin cabecera de sesión está disponible. Si falta la propia
  // cita faltará su estado y el validador de la lectura rechazará el conjunto.
  const rows = await db.query<{ requested: string } & (FactRow | { id: null })>(
    `SELECT a.occurrence_id AS requested, s.* FROM method_agenda a
     LEFT JOIN (${facts} AND h.occurrence_id IS NOT NULL) s
       ON s.user_id = a.user_id AND s.occurrence_id = a.occurrence_id
     WHERE a.user_id = $1 AND a.occurrence_id IN (SELECT jsonb_array_elements_text($2::jsonb))
     ORDER BY a.occurrence_id`, [user, JSON.stringify(ids)]);
  return rows.map(row => ({
    occurrenceId: row.requested, status: row.id === null ? "available" : reconstruct(row).state,
  }));
}

async function batch(db: SqlExecutor, user: string, sessionId: string | null, from: string | null, to: string | null, offset: number) {
  const rows = await db.query<FactRow>(
    `${facts} AND ($2::text IS NULL OR h.id = $2)
       AND ($3::text IS NULL OR h.habit_date >= $3) AND ($4::text IS NULL OR h.habit_date <= $4)
     ORDER BY h.started_at DESC, h.id LIMIT $5 OFFSET $6`, [user, sessionId, from, to, PAGE_SIZE + 1, offset]);
  return latestSessions(rows.map(reconstruct));
}

export async function sessionDetail(db: SqlExecutor, user: string, id: string) {
  const [read] = await batch(db, user, id, null, null, 0);
  return read ?? missing();
}

export async function sessionPointer(db: SqlExecutor, user: string, id: string): Promise<SessionPointer | null> {
  const [read] = await batch(db, user, id, null, null, 0);
  return read ? { sessionId: read.sessionId, rev: read.rev, state: read.state } : null;
}

function interval(query: URLSearchParams) {
  const from = query.get("from"), to = query.get("to");
  if ([from, to].some(d => d !== null && (!/^\d{4}-\d\d-\d\d$/.test(d) || !weekFromInput(d))) || (from && to && from > to)) invalid();
  return { from, to };
}

async function occupiedSession(db: SqlExecutor, user: string, requested: string) {
  // El índice de ocupación incluye las bajas. Identidad, estado y revisión proceden
  // de la misma fila, incluso cuando no se puede devolver el contenido.
  const rows = await db.query<FactRow>(`${facts} AND h.occurrence_id = $2`, [user, requested]);
  const [row] = rows;
  if (!row || row.user_id !== user || row.occurrence_id !== requested) missing();
  const start = row.original?.start;
  if (rows.length !== 1 || (start?.sessionId !== undefined && start.sessionId !== row.id) ||
      (start?.occurrenceId !== undefined && start.occurrenceId !== row.occurrence_id)) {
    throw new Error("Ocupación de cita incoherente");
  }
  const [body] = latestSessions([reconstruct(row)]);
  if (!body || body.sessionId !== row.id) throw new Error("Sesión de la cita incoherente");
  return { body, occurrenceId: row.occurrence_id };
}

export async function history(db: SqlExecutor, user: string, query: URLSearchParams) {
  if (query.has("sessionId") || query.has("occurrenceId")) {
    if (query.size !== 1) invalid();
    if (query.has("occurrenceId")) return occupiedSession(db, user, identifier(query.get("occurrenceId")));
    return { body: await sessionDetail(db, user, identifier(query.get("sessionId"))), occurrenceId: null };
  }
  const { from, to } = interval(query);
  const variant = query.get("variantId");
  if (variant !== null && !exerciseById(variant)) invalid();
  // Inserciones, bajas y correcciones (incluidas las heredadas) solo aumentan el corte.
  const [cut] = await db.query(`SELECT count(*) AS n, sum(content_rev) AS rev,
    count(*) FILTER (WHERE status='voided') AS voided FROM method_sessions WHERE user_id=$1`, [user]);
  const { offset, page } = pagination(query.get("cursor"), [user, "history", from, to, variant, cut]);
  const items: SessionRead[] = [];
  let skip = variant ? offset : 0;
  for (let at = variant ? 0 : offset; items.length <= PAGE_SIZE; at += PAGE_SIZE + 1) {
    const rows = await batch(db, user, null, from, to, at);
    for (const read of rows) {
      if (variant && !read.data?.closure.positions.some(p => p.kind === "work" && p.done && p.variant === variant)) continue;
      if (skip > 0) skip--;
      else items.push(read);
    }
    if (rows.length <= PAGE_SIZE) break;
  }
  return { body: page(items), occurrenceId: null };
}

export async function readHabit(db: SqlExecutor, user: string, query: URLSearchParams) {
  const { from, to } = interval(query);
  const dates = new Set<string>();
  for (let at = 0; ; at += PAGE_SIZE + 1) {
    const rows = await batch(db, user, null, from, to, at);
    for (const date of habit(rows).dates) dates.add(date);
    if (rows.length <= PAGE_SIZE) break;
  }
  const [marker] = await db.query<{ op_id: string | null }>("SELECT op_id FROM method_milestones WHERE user_id = $1", [user]);
  return { dates: [...dates].sort(), count: dates.size, rirInvitationOpId: marker?.op_id ?? null };
}

const threshold = RULES["rir.invitation"].value.day;

// Sin fila = pendiente. Una fila sin op_id resuelve un histórico o importación, sin oferta.
// El umbral SQL es solo una preselección. La decisión exige los mismos hechos legibles que GET.
export async function resolveMilestone(db: SqlExecutor, user: string, cause?: { sessionId: string; opId: string }) {
  const [candidate] = await db.query(
    `SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM method_milestones WHERE user_id=$1)
      AND (SELECT count(DISTINCT habit_date) FROM method_sessions WHERE user_id=$1 AND status='completed') >= $2`,
    [user, threshold]);
  if (!candidate) return;
  const before = new Map<string, SessionRead>();
  for (let at = 0; before.size < threshold; at += PAGE_SIZE + 1) {
    const rows = await batch(db, user, null, null, null, at);
    for (const row of rows) {
      if (row.data && row.sessionId !== cause?.sessionId) before.set(row.data.closure.start.habitDate, row);
    }
    if (rows.length <= PAGE_SIZE) break;
  }
  let opId = null;
  if (before.size < threshold) {
    if (!cause || !offerRirPractice([...before.values()], await sessionDetail(db, user, cause.sessionId), false)) return;
    opId = cause.opId;
  }
  await db.query("INSERT INTO method_milestones(user_id,op_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", [user, opId]);
}

export async function resolveHistoricalMilestones(db: SqlExecutor) {
  const candidates = await db.query<{ user_id: string }>(
    `SELECT user_id FROM method_sessions WHERE status='completed'
       GROUP BY user_id HAVING count(DISTINCT habit_date) >= $1`, [threshold]);
  for (const row of candidates) await resolveMilestone(db, row.user_id);
}
