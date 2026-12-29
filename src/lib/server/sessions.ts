// Sesiones en vivo de la cuenta (contrato §7). Toda función recibe el userId autenticado y toda consulta
// filtra por user_id. Lo que entra y lo que sale pasa por la validación del dominio (live-session.ts):
// el servidor no arregla nada al guardar, y al leer omite lo que ya no valida en vez de convertirlo en 0.
import { lastMarks, parseCompletedSession, sessionWeek } from "../live-session.ts";
import type { CompletedSession, Marks } from "../live-session.ts";
import { exerciseById } from "../training-exercises.ts";
import { weekFromInput } from "../training-model.ts";
import { isoTime } from "./auth.ts";
import type { AppContext } from "./context.ts";
import type { SqlExecutor } from "./db.ts";
import { conflict, guardLegacy, lockAccount } from "./method-access.ts";
import { contentHash, resolveMilestone } from "./method-reader.ts";
import { HttpError } from "./http.ts";

type Row = Record<string, unknown>;

export const MAX_SESSIONS_PER_REQUEST = 20;
// Cuentan también las anuladas: anular no libera hueco.
export const MAX_SESSIONS_PER_WEEK = 50;
export const MAX_SESSIONS_PER_USER = 5000;
// Las marcas salen de las últimas sesiones completadas, no de todo el historial.
export const MARKS_WINDOW = 100;
// Margen para un reloj de dispositivo adelantado. Más allá, la fecha no es creíble.
export const FUTURE_TOLERANCE_MS = 24 * 3600 * 1000;

export const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export type SaveOutcome = "created" | "existing";
export interface SaveResult { id: string; outcome: SaveOutcome }
export interface VoidResult { id: string; outcome: "voided" | "already_voided" }

const invalidSession = (message: string, index: number | null, path: string) =>
  new HttpError(400, message, "invalid_session", { index, path });

export { contentHash };

// Valida el lote entero antes de tocar la base: un solo elemento no válido rechaza la petición.
// Devuelve las sesiones normalizadas por el dominio (fechas con milisegundos), que son las que se guardan.
export function parseSessionsInput(raw: unknown, now: Date): CompletedSession[] {
  if (!Array.isArray(raw)) throw invalidSession("Se esperaba una lista de sesiones.", null, "sessions");
  if (raw.length === 0 || raw.length > MAX_SESSIONS_PER_REQUEST) {
    throw invalidSession(`Envía de 1 a ${MAX_SESSIONS_PER_REQUEST} sesiones por petición.`, null, "sessions");
  }
  const latest = now.getTime() + FUTURE_TOLERANCE_MS;
  return raw.map((item, index) => {
    const parsed = parseCompletedSession(item);
    if (!parsed.ok) throw invalidSession(parsed.error, index, parsed.path);
    const { session } = parsed;
    // La semana es la del inicio según el reloj de Madrid. El servidor la recalcula y no se fía del cliente.
    if (sessionWeek(session.startedAt) !== session.weekMonday) {
      throw invalidSession("La semana no corresponde al inicio de la sesión.", index, "weekMonday");
    }
    for (const field of ["startedAt", "completedAt"] as const) {
      if (Date.parse(session[field]) > latest) {
        throw invalidSession("La sesión tiene una fecha futura. Revisa la hora del dispositivo.", index, field);
      }
    }
    return session;
  });
}

// Inserta varias filas de una vez. Las columnas son literales del código; los valores viajan como parámetros.
async function insertRows(db: SqlExecutor, table: string, columns: readonly string[], rows: readonly unknown[][]) {
  if (rows.length === 0) return;
  const width = columns.length;
  const tuples = rows.map((_, r) => "(" + columns.map((_, c) => "$" + (r * width + c + 1)).join(", ") + ")");
  await db.query(`INSERT INTO ${table} (${columns.join(", ")}) VALUES ${tuples.join(", ")}`, rows.flat());
}

const SET_COLUMNS = ["user_id", "session_id", "position", "exercise_id", "reps", "weight_kg", "rir", "source", "completed_at"] as const;

export function insertSets(tx: SqlExecutor, userId: string, session: CompletedSession) {
  return insertRows(tx, "workout_sets", SET_COLUMNS, session.sets.map((set, position) =>
    [userId, session.id, position, set.exerciseId, set.reps, set.weightKg, set.rir, set.source, set.completedAt]));
}

async function countSessions(db: SqlExecutor, userId: string, weekMonday?: string) {
  const rows = weekMonday === undefined
    ? await db.query<Row>(`SELECT COUNT(*)::int AS n FROM method_sessions WHERE user_id = $1`, [userId])
    : await db.query<Row>(`SELECT COUNT(*)::int AS n FROM method_sessions WHERE user_id = $1 AND week_monday = $2`, [userId, weekMonday]);
  return Number(rows[0]?.n ?? 0);
}

// Se comprueba después de insertar y dentro de la misma transacción: si un tope se supera, se revierte todo.
export async function assertLimits(db: SqlExecutor, userId: string, weeks: ReadonlySet<string>) {
  for (const week of [...weeks].sort()) {
    if (await countSessions(db, userId, week) > MAX_SESSIONS_PER_WEEK) {
      throw new HttpError(409, `La semana ya tiene el máximo de ${MAX_SESSIONS_PER_WEEK} sesiones.`, "sessions_limit", { week });
    }
  }
  if (await countSessions(db, userId) > MAX_SESSIONS_PER_USER) {
    throw new HttpError(409, `La cuenta ha alcanzado el máximo de ${MAX_SESSIONS_PER_USER} sesiones guardadas.`, "sessions_limit");
  }
}

// Guarda un lote de sesiones terminadas. Es idempotente por (user_id, id):
// - id nuevo: se crea con sus series → "created";
// - id existente con el mismo contenido (también si está anulada) → "existing", sin cambios;
// - id existente con otro contenido → 409 session_conflict y se revierte la petición entera.
// Los resultados siguen el orden de la petición.
export async function saveSessions(ctx: AppContext, userId: string, raw: unknown): Promise<SaveResult[]> {
  const now = ctx.now();
  const sessions = parseSessionsInput(raw, now);
  // Orden por id: dos lotes que se solapan toman los mismos bloqueos en el mismo orden.
  const order = sessions.map((_, index) => index)
    .sort((a, b) => (sessions[a].id < sessions[b].id ? -1 : sessions[a].id > sessions[b].id ? 1 : a - b));
  return ctx.db.transaction(async tx => {
    // Pone en fila las escrituras de sesiones de la misma cuenta: el recuento de los topes no puede
    // quedarse viejo por otra petición simultánea. El guardado de semanas usa el mismo bloqueo de cuenta.
    await lockAccount(tx, userId, true);
    await guardLegacy(tx, userId, "append");
    if ((await tx.query(`SELECT 1 FROM method_sessions WHERE user_id = $1 AND id = ANY($2::text[]) AND method_origin LIMIT 1`,
      [userId, sessions.map(s => s.id)])).length) {
      throw new HttpError(409, "La sesión ya tiene un registro del método.", "session_conflict");
    }
    const stamp = now.toISOString();
    const results: SaveResult[] = new Array(sessions.length);
    const createdWeeks = new Set<string>();
    for (const index of order) {
      const session = sessions[index], hash = contentHash(session);
      const inserted = await tx.query(
        `INSERT INTO workout_sessions (user_id, id, week_monday, started_at, completed_at, status, plan_json, content_hash, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, 'completed', $6::jsonb, $7, $8, $8)
         ON CONFLICT (user_id, id) DO NOTHING RETURNING id`,
        [userId, session.id, session.weekMonday, session.startedAt, session.completedAt, JSON.stringify(session.plan), hash, stamp]);
      if (inserted.length) {
        await insertSets(tx, userId, session);
        createdWeeks.add(session.weekMonday);
        results[index] = { id: session.id, outcome: "created" };
        continue;
      }
      const stored = await tx.query<Row>(`SELECT content_hash FROM workout_sessions WHERE user_id = $1 AND id = $2`, [userId, session.id]);
      if (!stored[0]) throw new Error("La sesión existente desapareció durante el guardado.");
      if (stored[0].content_hash !== hash) {
        throw new HttpError(409, "Ya hay guardada otra versión de esta sesión. Se conserva la guardada.", "session_conflict", { id: session.id });
      }
      results[index] = { id: session.id, outcome: "existing" };
    }
    if (createdWeeks.size) {
      await assertLimits(tx, userId, createdWeeks);
      await resolveMilestone(tx, userId);
    }
    return results;
  });
}

const SESSION_SELECT = `SELECT id, week_monday, started_at, completed_at, plan_json, content_hash FROM workout_sessions`;
const nullableNumber = (value: unknown) => (value === null || value === undefined ? null : Number(value));
const knownExercise = (value: unknown) => exerciseById(value) !== null;

// Reconstruye cada sesión desde sus filas y la vuelve a validar con el dominio. NUMERIC llega como texto
// tanto con pg como con PGlite. Las filas de un ejercicio retirado del catálogo se omiten; si lo que queda
// ya no es una sesión válida, se omite la sesión entera. Todo lo omitido queda en el registro del servidor.
function assemble(sessionRows: readonly Row[], setRows: readonly Row[]): CompletedSession[] {
  const setsBySession = new Map<string, Row[]>();
  for (const row of setRows) {
    const id = String(row.session_id);
    const list = setsBySession.get(id);
    if (list) list.push(row); else setsBySession.set(id, [row]);
  }
  const sessions: CompletedSession[] = [];
  for (const row of sessionRows) {
    const id = String(row.id);
    try {
      const rawPlan: unknown = typeof row.plan_json === "string" ? JSON.parse(row.plan_json) : row.plan_json;
      const plan = Array.isArray(rawPlan) ? rawPlan.filter(entry => knownExercise((entry as Row | null)?.exerciseId)) : rawPlan;
      const setsRows = setsBySession.get(id) ?? [];
      const sets = setsRows.filter(set => knownExercise(set.exercise_id)).map(set => ({
        exerciseId: String(set.exercise_id), reps: nullableNumber(set.reps), weightKg: nullableNumber(set.weight_kg),
        rir: nullableNumber(set.rir), completedAt: isoTime(set.completed_at), source: String(set.source),
      }));
      const dropped = setsRows.length - sets.length + (Array.isArray(rawPlan) && Array.isArray(plan) ? rawPlan.length - plan.length : 0);
      if (dropped > 0) console.warn("[openrep] se omitieron ejercicios fuera del catálogo");
      const parsed = parseCompletedSession({
        id, weekMonday: String(row.week_monday), startedAt: isoTime(row.started_at), completedAt: isoTime(row.completed_at), plan, sets,
      });
      if (parsed.ok) sessions.push(parsed.session);
      else console.warn("[openrep] sesión no válida al leer");
    } catch {
      console.warn("[openrep] no se pudo leer la sesión");
    }
  }
  return sessions;
}

// Lee las series de las sesiones dadas por su id. Así una sesión de la lista nunca se queda sin las suyas
// aunque otra petición cree o anule sesiones entre las dos consultas.
async function withSets(db: SqlExecutor, userId: string, sessionRows: readonly Row[], requireComplete: boolean): Promise<CompletedSession[]> {
  if (sessionRows.length === 0) return [];
  const ids = sessionRows.map(row => String(row.id));
  const setRows = await db.query<Row>(
    `SELECT session_id, position, exercise_id, reps, weight_kg, rir, source, completed_at FROM workout_sets
     WHERE user_id = $1 AND session_id IN (${ids.map((_, i) => "$" + (i + 2)).join(", ")})
     ORDER BY session_id, position`,
    [userId, ...ids]);
  const sessions = assemble(sessionRows, setRows);
  if (requireComplete && (sessions.length !== sessionRows.length ||
    sessions.some((session, i) => contentHash(session) !== sessionRows[i].content_hash))) conflict("client_outdated");
  return sessions;
}

// Sesiones completadas de una semana (las anuladas no salen), por inicio y, a igualdad, por id.
export async function listSessionsOfWeek(ctx: AppContext, userId: string, week: unknown): Promise<{ week: string; sessions: CompletedSession[] }> {
  const monday = weekFromInput(week);
  if (monday === null || monday !== week) {
    throw new HttpError(400, "La semana debe ser un lunes válido (YYYY-MM-DD).", "invalid_week");
  }
  return ctx.db.transaction(async tx => {
    await lockAccount(tx, userId, false);
    const activated = await guardLegacy(tx, userId, "read");
    const rows = await tx.query<Row>(
      `${SESSION_SELECT} WHERE user_id = $1 AND week_monday = $2 AND status = 'completed' ORDER BY started_at, id`, [userId, monday]);
    return { week: monday, sessions: await withSets(tx, userId, rows, activated) };
  });
}

// Última marca de cada ejercicio entre las MARKS_WINDOW sesiones completadas más recientes.
export async function listMarks(ctx: AppContext, userId: string): Promise<Marks> {
  return ctx.db.transaction(async tx => {
    await lockAccount(tx, userId, false);
    const activated = await guardLegacy(tx, userId, "read");
    const rows = await tx.query<Row>(
      `${SESSION_SELECT} WHERE user_id = $1 AND status = 'completed' ORDER BY completed_at DESC, id DESC LIMIT ${MARKS_WINDOW}`, [userId]);
    return lastMarks(await withSets(tx, userId, rows, activated));
  });
}

// Anula una sesión propia. Es idempotente y la sesión anulada no vuelve: sus filas se conservan como lápida.
// Un id mal formado o de otra cuenta responde igual que uno inexistente.
export async function voidSession(ctx: AppContext, userId: string, id: string): Promise<VoidResult> {
  const notFound = new HttpError(404, "La sesión no existe.", "not_found");
  if (!UUID_V4.test(id)) throw notFound;
  return ctx.db.transaction(async tx => {
    await lockAccount(tx, userId, true);
    await guardLegacy(tx, userId, "append");
    const rows = await tx.query<Row>(`SELECT status FROM method_sessions WHERE user_id = $1 AND id = $2 FOR UPDATE`, [userId, id]);
    if (!rows[0]) throw notFound;
    if (rows[0].status === "voided") return { id, outcome: "already_voided" };
    await markVoided(tx, userId, id, ctx.now());
    return { id, outcome: "voided" };
  });
}

export async function markVoided(tx: SqlExecutor, userId: string, id: string, now: Date) {
  await tx.query(`UPDATE method_sessions SET status = 'voided' WHERE user_id = $1 AND id = $2`, [userId, id]);
  await tx.query(`UPDATE workout_sessions SET status = 'voided', updated_at = $3 WHERE user_id = $1 AND id = $2`,
    [userId, id, now.toISOString()]);
}
