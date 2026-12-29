// Repositorios SQL. Toda función de datos recibe el userId autenticado y toda consulta filtra por user_id.
import { isDeepStrictEqual } from "node:util";
import { EXERCISES, EXERCISE_SETS_MAX } from "../training-exercises.ts";
import { defaultLimitsForTier, evaluateQuota, isQuotaTier, isRole, limitFor, validWeeklyLimit } from "../quotas.ts";
import type { QuotaDecision, QuotaKind } from "../quotas.ts";
import { GOALS, GOAL_MAX, GOAL_STEP, MUSCLES, VOLUME_MAX, VOLUME_STEP, emptyWeek, monday, normalizeWeekReport, numeric, weekFromInput } from "../training-model.ts";
import type { GoalId, MuscleId, WeekData, Weeks } from "../training-model.ts";
import type { ExerciseId } from "../training-exercises.ts";
import { USER_COLUMNS, isOwnerEmail, isoTime, mapUser, revokeUserSessions } from "./auth.ts";
import type { AppUser } from "./auth.ts";
import type { AppContext } from "./context.ts";
import type { SqlExecutor } from "./db.ts";
import { HttpError } from "./http.ts";
import { guardLegacy } from "./method-access.ts";

type Row = Record<string, unknown>;
type Input = Record<string, unknown>;
const invalid = (message: string, code = "invalid") => new HttpError(400, message, code);
const has = (input: Input, key: string) => Object.hasOwn(input, key);
const isRecord = (value: unknown): value is Input => typeof value === "object" && value !== null && !Array.isArray(value);

// ---------- Semanas de entrenamiento ----------
// Tope por petición y por cuenta (diez años de semanas): un cliente defectuoso no llena la base.
export const MAX_WEEKS_PER_REQUEST = 60;
const MAX_WEEKS_PER_IMPORT = 50;
export const MAX_WEEKS_PER_USER = 520;

const MUSCLE_IDS = new Set<string>(MUSCLES.map(muscle => muscle.id));
const PILLAR_IDS = new Set<string>(GOALS.map(goal => goal.id));
const EXERCISE_IDS = new Set<string>(EXERCISES.map(exercise => exercise.id));

// Valida las semanas que envía un cliente. El servidor no «arregla» nada: si una clave no es un lunes
// o una semana trae algo que el modelo no reconoce, se rechaza la petición entera y no se guarda nada.
export function parseWeeksInput(raw: unknown, limit = MAX_WEEKS_PER_REQUEST): Weeks {
  if (!isRecord(raw)) throw invalid("Se esperaba un objeto con las semanas a guardar.", "invalid_weeks");
  const keys = Object.keys(raw);
  if (keys.length === 0) throw invalid("No hay semanas que guardar.", "invalid_weeks");
  if (keys.length > limit) throw invalid("Demasiadas semanas en una sola petición.", "too_many_weeks");
  const weeks: Weeks = {};
  for (const key of keys) {
    if (weekFromInput(key) !== key) throw new HttpError(400, "La semana " + key.slice(0, 20) + " no es un lunes válido.", "invalid_week", { week: key.slice(0, 20) });
    const report = normalizeWeekReport(raw[key]);
    if (!isRecord(raw[key]) || report.discarded > 0) {
      throw new HttpError(400, "La semana " + key + " contiene datos que no son válidos.", "invalid_week", { week: key });
    }
    weeks[key] = report.week;
  }
  return weeks;
}

async function storedMondays(db: SqlExecutor, userId: string) {
  const rows = await db.query<Row>(`SELECT week_monday FROM training_weeks WHERE user_id = $1 ORDER BY week_monday`, [userId]);
  return rows.map(row => String(row.week_monday));
}

async function readWeeks(db: SqlExecutor, userId: string, selected?: string[]) {
  const weeks: Weeks = {};
  const unreadable = new Set<string>();
  const mondays = selected ?? await storedMondays(db, userId);
  if (!mondays.length) return { weeks, unreadable };
  for (const key of mondays) weeks[key] = emptyWeek();
  const where = selected ? "WHERE user_id = $1 AND week_monday = ANY($2::text[])" : "WHERE user_id = $1";
  const params = selected ? [userId, selected] : [userId];
  // Lo leído pasa por la misma validación del dominio: un identificador que el catálogo ya no conoce
  // o un valor fuera de rango siguen sin mostrarse, pero impiden declarar igualdad al importar.
  for (const row of await db.query<Row>(`SELECT week_monday, muscle_id, direct_sets FROM weekly_muscle_overrides ${where}`, params)) {
    const key = String(row.week_monday), week = weeks[key], id = String(row.muscle_id);
    const sets = numeric(String(row.direct_sets), VOLUME_MAX, VOLUME_STEP);
    if (week && MUSCLE_IDS.has(id) && sets !== null) week.volume[id as MuscleId] = sets;
    else unreadable.add(key);
  }
  for (const row of await db.query<Row>(`SELECT week_monday, pillar_id, current_value, target_value FROM health_pillars_weekly ${where}`, params)) {
    const key = String(row.week_monday), week = weeks[key], id = String(row.pillar_id);
    if (!week || !PILLAR_IDS.has(id)) { unreadable.add(key); continue; }
    const read = (value: unknown) => (value === null || value === undefined ? null : numeric(Number(value), GOAL_MAX, GOAL_STEP));
    const current = read(row.current_value), target = read(row.target_value);
    if ((row.current_value !== null && current === null) || (row.target_value !== null && target === null)) unreadable.add(key);
    week.goals[id as GoalId] = { current, target };
  }
  for (const row of await db.query<Row>(`SELECT week_monday, exercise_id, sets FROM weekly_exercise_sets ${where}`, params)) {
    const key = String(row.week_monday), week = weeks[key], id = String(row.exercise_id);
    const sets = numeric(Number(row.sets), EXERCISE_SETS_MAX, 1);
    if (week && EXERCISE_IDS.has(id) && sets !== null && sets > 0) week.exercises[id as ExerciseId] = sets;
    else unreadable.add(key);
  }
  return { weeks, unreadable };
}

// Inserta varias filas de una vez. Las columnas son literales del código; los valores viajan como parámetros.
async function insertRows(db: SqlExecutor, table: string, columns: readonly string[], rows: readonly unknown[][]) {
  if (rows.length === 0) return;
  const width = columns.length;
  const tuples = rows.map((_, r) => "(" + columns.map((_, c) => "$" + (r * width + c + 1)).join(", ") + ")");
  await db.query(`INSERT INTO ${table} (${columns.join(", ")}) VALUES ${tuples.join(", ")}`, rows.flat());
}

async function writeWeek(db: SqlExecutor, userId: string, weekKey: string, week: WeekData, now: Date, mode: "create" | "replace") {
  // La importación solo hace INSERT. Incluso una colisión inesperada revierte el lote sin sustituir nada.
  const onConflict = mode === "replace" ? "ON CONFLICT (user_id, week_monday) DO UPDATE SET updated_at = $3" : "";
  await db.query(
    `INSERT INTO training_weeks (user_id, week_monday, created_at, updated_at) VALUES ($1, $2, $3, $3) ${onConflict}`,
    [userId, weekKey, now.toISOString()]);
  if (mode === "replace") {
    for (const table of ["weekly_muscle_overrides", "health_pillars_weekly", "weekly_exercise_sets"]) {
      await db.query(`DELETE FROM ${table} WHERE user_id = $1 AND week_monday = $2`, [userId, weekKey]);
    }
  }
  // Solo se escribe lo registrado. Un 0 es un dato y se guarda; un null no genera fila.
  await insertRows(db, "weekly_muscle_overrides", ["user_id", "week_monday", "muscle_id", "direct_sets"],
    MUSCLES.filter(({ id }) => week.volume[id] !== null).map(({ id }) => [userId, weekKey, id, week.volume[id]]));
  await insertRows(db, "health_pillars_weekly", ["user_id", "week_monday", "pillar_id", "current_value", "target_value"],
    GOALS.filter(({ id }) => week.goals[id].current !== null || week.goals[id].target !== null)
      .map(({ id }) => [userId, weekKey, id, week.goals[id].current, week.goals[id].target]));
  await insertRows(db, "weekly_exercise_sets", ["user_id", "week_monday", "exercise_id", "sets"],
    EXERCISES.filter(({ id }) => week.exercises[id] !== undefined).map(({ id }) => [userId, weekKey, id, week.exercises[id]]));
}

export async function listWeeks(ctx: AppContext, userId: string): Promise<Weeks> {
  return (await readWeeks(ctx.db, userId)).weeks;
}

// Un lunes ausente no se puede bloquear. Ambos escritores toman primero la fila de la cuenta
// hasta el COMMIT, también entre réplicas. El recuento y la comparación se hacen después del bloqueo.
async function lockWeekWrites(tx: SqlExecutor, userId: string, weeks: Weeks) {
  const account = await tx.query(`SELECT id FROM users WHERE id = $1 AND is_active = TRUE FOR NO KEY UPDATE`, [userId]);
  if (!account.length) throw new HttpError(401, "Inicia sesión para continuar.", "unauthenticated");
  const existing = new Set(await storedMondays(tx, userId));
  const keys = Object.keys(weeks).sort();
  const missing = keys.filter(key => !existing.has(key));
  return { keys, missing, existing, total: existing.size + missing.length };
}

function assertWeekLimit(total: number) {
  if (total > MAX_WEEKS_PER_USER) throw new HttpError(409, "La cuenta ha alcanzado el máximo de semanas guardadas.", "weeks_limit");
}

// Guarda las semanas indicadas (cada una sustituye entera a la que hubiera) y devuelve todas las de la cuenta.
// Las semanas que no vienen en la petición no se tocan. Todo ocurre en una transacción.
export async function saveWeeks(ctx: AppContext, userId: string, raw: unknown): Promise<Weeks> {
  const weeks = parseWeeksInput(raw);
  const now = ctx.now();
  return ctx.db.transaction(async tx => {
    const { keys, total } = await lockWeekWrites(tx, userId, weeks);
    await guardLegacy(tx, userId, "replace");
    assertWeekLimit(total);
    for (const key of keys) await writeWeek(tx, userId, key, weeks[key], now, "replace");
    return (await readWeeks(tx, userId)).weeks;
  });
}

export async function importWeeks(ctx: AppContext, userId: string, raw: unknown) {
  const weeks = parseWeeksInput(raw, MAX_WEEKS_PER_IMPORT);
  const now = ctx.now();
  return ctx.db.transaction(async tx => {
    const { keys, missing, existing, total } = await lockWeekWrites(tx, userId, weeks);
    await guardLegacy(tx, userId, "append");
    const existingMondays = keys.filter(key => existing.has(key));
    const stored = await readWeeks(tx, userId, existingMondays);
    const conflictMondays = existingMondays.filter(key =>
      stored.unreadable.has(key) || !isDeepStrictEqual(stored.weeks[key], weeks[key]));
    if (conflictMondays.length) {
      throw new HttpError(409, "Hay semanas distintas en la cuenta. No se ha importado el lote.", "import_conflict", { conflictMondays });
    }
    assertWeekLimit(total);
    for (const key of missing) await writeWeek(tx, userId, key, weeks[key], now, "create");
    return { createdMondays: missing, existingMondays };
  });
}

// ---------- Cuota semanal ----------
const quotaCacheKey = (userId: string, week: string, kind: QuotaKind) => "openrep:quota:" + userId + ":" + week + ":" + kind;
// La clave lleva la semana, así que basta con que caduque algo después de terminarla.
const QUOTA_MIRROR_TTL_SECONDS = 8 * 24 * 3600;

// Consume una unidad de la cuota de la semana (lunes ISO de Madrid). El incremento y la comprobación del
// límite son una sola sentencia SQL: dos peticiones simultáneas no pueden pasar las dos con una unidad libre.
export async function consumeQuota(ctx: AppContext, userId: string, kind: QuotaKind): Promise<QuotaDecision> {
  const users = await ctx.db.query<Row>(`SELECT ${USER_COLUMNS.join(", ")} FROM users WHERE id = $1 AND is_active = TRUE`, [userId]);
  if (!users[0]) throw new HttpError(404, "El usuario no existe o está desactivado.", "not_found");
  const user = mapUser(users[0]);
  const now = ctx.now(), weekMonday = monday(now);
  const limit = limitFor(user, kind);
  const ai = kind === "ai" ? 1 : 0, voice = kind === "voice" ? 1 : 0;
  let rows: Row[] = [];
  if (limit === null || limit > 0) {
    rows = await ctx.db.query<Row>(
      `INSERT INTO quota_usage_weekly (user_id, week_monday, ai_requests, voice_requests, updated_at) VALUES ($1, $2, $3, $4, $6)
       ON CONFLICT (user_id, week_monday) DO UPDATE
         SET ai_requests = quota_usage_weekly.ai_requests + $3, voice_requests = quota_usage_weekly.voice_requests + $4, updated_at = $6
         WHERE $5::int IS NULL OR quota_usage_weekly.ai_requests * $3 + quota_usage_weekly.voice_requests * $4 < $5::int
       RETURNING ai_requests, voice_requests`,
      [userId, weekMonday, ai, voice, limit, now.toISOString()]);
  }
  const consumed = rows.length > 0;
  const current = consumed ? rows : await ctx.db.query<Row>(
    `SELECT ai_requests, voice_requests FROM quota_usage_weekly WHERE user_id = $1 AND week_monday = $2`, [userId, weekMonday]);
  const usage = { weekMonday, aiRequests: Number(current[0]?.ai_requests ?? 0), voiceRequests: Number(current[0]?.voice_requests ?? 0) };
  const state = evaluateQuota(user, usage, kind);
  // Redis refleja el contador de la semana para las lecturas rápidas del asistente.
  await ctx.cache.set(quotaCacheKey(userId, weekMonday, kind), String(state.used), QUOTA_MIRROR_TTL_SECONDS);
  return { ...state, allowed: consumed };
}

// ---------- Panel de desarrollador ----------
export interface FeatureFlag { key: string; description: string; enabledGlobal: boolean; enabledForDevelopers: boolean; updatedAt: string }
function mapFlag(row: Row): FeatureFlag {
  return { key: String(row.key), description: String(row.description), enabledGlobal: row.enabled_global === true,
    enabledForDevelopers: row.enabled_for_developers === true, updatedAt: isoTime(row.updated_at) };
}
export async function listFlags(ctx: AppContext): Promise<FeatureFlag[]> {
  return (await ctx.db.query<Row>(`SELECT key, description, enabled_global, enabled_for_developers, updated_at FROM feature_flags ORDER BY key`)).map(mapFlag);
}
export async function updateFlag(ctx: AppContext, key: string, input: Input): Promise<FeatureFlag> {
  for (const field of ["enabledGlobal", "enabledForDevelopers"]) {
    if (has(input, field) && typeof input[field] !== "boolean") throw invalid("Valor del flag no válido.");
  }
  const rows = await ctx.db.query<Row>(
    `UPDATE feature_flags SET enabled_global = COALESCE($2, enabled_global), enabled_for_developers = COALESCE($3, enabled_for_developers), updated_at = $4
     WHERE key = $1 RETURNING key, description, enabled_global, enabled_for_developers, updated_at`,
    [key, input.enabledGlobal ?? null, input.enabledForDevelopers ?? null, ctx.now().toISOString()]);
  if (!rows[0]) throw new HttpError(404, "El flag no existe.", "not_found");
  return mapFlag(rows[0]);
}

export interface AdminUser extends AppUser { usage: { aiRequests: number; voiceRequests: number }; weekCount: number; sessionCount: number }
export async function listUsersWithUsage(ctx: AppContext): Promise<{ usageWeek: string; users: AdminUser[] }> {
  const now = ctx.now(), usageWeek = monday(now);
  const rows = await ctx.db.query<Row>(
    `SELECT ${USER_COLUMNS.map(column => "u." + column).join(", ")},
       COALESCE(q.ai_requests, 0) AS ai_requests, COALESCE(q.voice_requests, 0) AS voice_requests,
       (SELECT COUNT(*)::int FROM training_weeks w WHERE w.user_id = u.id) AS week_count,
       (SELECT COUNT(*)::int FROM user_sessions s WHERE s.user_id = u.id AND s.expires_at > $2) AS session_count
     FROM users u LEFT JOIN quota_usage_weekly q ON q.user_id = u.id AND q.week_monday = $1
     ORDER BY u.created_at, u.id LIMIT 500`,
    [usageWeek, now.toISOString()]);
  return { usageWeek, users: rows.map(row => ({ ...mapUser(row), usage: { aiRequests: Number(row.ai_requests), voiceRequests: Number(row.voice_requests) },
    weekCount: Number(row.week_count), sessionCount: Number(row.session_count) })) };
}

export async function updateUserAsDeveloper(ctx: AppContext, actor: AppUser, targetId: string, input: Input): Promise<AppUser> {
  const changes: [column: string, value: unknown][] = [];
  if (has(input, "isActive")) {
    if (typeof input.isActive !== "boolean") throw invalid("Estado de la cuenta no válido.");
    changes.push(["is_active", input.isActive]);
  }
  // El rol no se asciende desde el panel: developer pertenece solo a la cuenta propietaria.
  // Lo único que se acepta es degradar a "user" a quien lo conserve sin serlo.
  if (has(input, "role")) {
    if (!isRole(input.role)) throw invalid("Rol no válido.");
    if (input.role === "user") changes.push(["role", "user"]);
  }
  if (has(input, "aiQuotaTier")) {
    if (!isQuotaTier(input.aiQuotaTier)) throw invalid("Nivel de cuenta no válido.");
    changes.push(["ai_quota_tier", input.aiQuotaTier]);
    // Cambiar de nivel aplica sus límites por defecto, salvo que se indiquen otros.
    const limits = defaultLimitsForTier(input.aiQuotaTier);
    if (!has(input, "weeklyAiLimit")) changes.push(["weekly_ai_limit", limits.weeklyAiLimit]);
    if (!has(input, "weeklyVoiceLimit")) changes.push(["weekly_voice_limit", limits.weeklyVoiceLimit]);
  }
  for (const [field, column] of [["weeklyAiLimit", "weekly_ai_limit"], ["weeklyVoiceLimit", "weekly_voice_limit"]]) {
    if (!has(input, field)) continue;
    if (!validWeeklyLimit(input[field])) throw invalid("Los límites semanales deben ser enteros entre 0 y 100000.");
    changes.push([column, input[field]]);
  }
  const promotes = input.role === "developer";
  if (!changes.length && !promotes) throw invalid("No hay cambios que aplicar.");
  const restricts = input.isActive === false || input.role === "user";
  if (restricts && targetId === actor.id) throw new HttpError(400, "No puedes desactivar ni degradar tu propia cuenta.", "self_protect");
  return ctx.db.transaction(async tx => {
    const target = await tx.query<Row>(`SELECT ${USER_COLUMNS.join(", ")} FROM users WHERE id = $1 FOR UPDATE`, [targetId]);
    if (!target[0]) throw new HttpError(404, "El usuario no existe.", "not_found");
    const owner = isOwnerEmail(String(target[0].email));
    if (promotes && (!owner || target[0].role !== "developer")) {
      throw new HttpError(403, "El rol developer es exclusivo de la cuenta propietaria y no se asigna desde el panel.", "owner_exclusive");
    }
    if (restricts && owner) {
      throw new HttpError(409, "La cuenta propietaria no se puede desactivar ni degradar.", "owner_protect");
    }
    // Pedir "developer" para quien ya lo es por ser propietario no cambia nada.
    if (!changes.length) return mapUser(target[0]);
    // Los nombres de columna salen de la lista fija anterior. Los valores viajan como parámetros.
    const sets = changes.map(([column], index) => column + " = $" + (index + 3));
    const rows = await tx.query<Row>(
      `UPDATE users SET ${sets.join(", ")}, updated_at = $2 WHERE id = $1 RETURNING ${USER_COLUMNS.join(", ")}`,
      [targetId, ctx.now().toISOString(), ...changes.map(([, value]) => value)]);
    const updated = mapUser(rows[0]);
    // Desactivar y cerrar sesiones van en la misma transacción. El resto de cambios (límites, nivel)
    // no necesita invalidar nada: cada petición lee al usuario de PostgreSQL.
    if (!updated.isActive) await revokeUserSessions(tx, targetId);
    return updated;
  });
}

export async function systemCounters(ctx: AppContext) {
  const rows = await ctx.db.query<Row>(
    `SELECT (SELECT COUNT(*)::int FROM users) AS users, (SELECT COUNT(*)::int FROM users WHERE is_active) AS active_users,
       (SELECT COUNT(*)::int FROM user_sessions WHERE expires_at > $1) AS sessions,
       (SELECT COUNT(*)::int FROM training_weeks) AS weeks,
       (SELECT COUNT(*)::int FROM weekly_exercise_sets) AS exercise_entries`,
    [ctx.now().toISOString()]);
  const n = (key: string) => Number(rows[0][key]);
  return { users: n("users"), activeUsers: n("active_users"), sessions: n("sessions"), weeks: n("weeks"), exerciseEntries: n("exercise_entries") };
}
