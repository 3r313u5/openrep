// Integración de la capa servidor contra PostgreSQL real (PGlite en memoria) y MemoryCacheStore.
// Las peticiones pasan por dispatch, el mismo camino que usan las rutas /api.
// Con OPENREP_TEST_DATABASE_URL apuntando a una base VACÍA, la misma batería corre contra un
// servidor PostgreSQL de verdad a través del driver pg, que es el camino de producción.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { estimateOneRepMax } from "../training-exercises.ts";
import type { ExerciseId } from "../training-exercises.ts";
import { newSessionId, sessionWeek } from "../live-session.ts";
import type { CompletedSession, SessionTarget, SetValues } from "../live-session.ts";
import { demoWeek, emptyWeek } from "../training-model.ts";
import type { WeekData } from "../training-model.ts";
import * as api from "./api.ts";
import { SESSION_COOKIE, SESSION_USER_HEADER } from "./auth.ts";
import type { AppContext } from "./context.ts";
import { hashToken } from "./crypto.ts";
import pg from "pg";
import { PgExecutor, createPgliteExecutor } from "./db.ts";
import { INITIAL_FLAGS, ensureSchema } from "./migrations.ts";
import { MemoryCacheStore } from "./redis.ts";
import type { CacheStore } from "./redis.ts";
import { MAX_WEEKS_PER_REQUEST } from "./repositories.ts";
import { MAX_SESSIONS_PER_REQUEST, MAX_SESSIONS_PER_USER, MAX_SESSIONS_PER_WEEK } from "./sessions.ts";

const OWNER = "propietaria@example.test";
const OWNER_SECRET = "codigo-de-activacion-0123456789";
const PASSWORD = "clave-segura-123";
const ORIGIN = "http://openrep.test";
const WEEK = "2026-11-30", NEXT_WEEK = "2026-12-07";
let ctx: AppContext;
// Reloj de las pruebas: un miércoles de la semana WEEK, a mediodía en Madrid.
let clock = new Date("2026-12-02T11:00:00Z");
// Todas las claves que la aplicación escribe en la caché, para comprobar que ninguna es de sesión.
const writtenKeys = new Set<string>();
// El cliente de prueba conserva la identidad que recibió al entrar. Las pruebas sin sesión válida
// siguen declarando una cuenta para comprobar que la cabecera por sí sola no concede acceso.
const signedInUsers = new Map<string, string>();
type Reply = { status: number; body: Record<string, any>; cookie: string; setCookie: string }; // eslint-disable-line @typescript-eslint/no-explicit-any

async function call(handler: api.Handler, options: { method?: string; body?: unknown; cookie?: string; params?: api.Params; headers?: Record<string, string>; query?: string } = {}): Promise<Reply> {
  const method = options.method ?? (options.body === undefined ? "GET" : "POST");
  const headers: Record<string, string> = { "x-openrep-client": "2", ...options.headers };
  if (![api.register, api.login, api.me].includes(handler)) {
    headers[SESSION_USER_HEADER] ??= signedInUsers.get(options.cookie ?? "") ?? "cuenta-sin-sesion";
  }
  if (options.cookie) headers.cookie = options.cookie;
  if (method !== "GET" && !("origin" in headers)) headers.origin = ORIGIN;
  const request = new Request(ORIGIN + "/api/test" + (options.query ?? ""), { method, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const response = await api.dispatch(ctx, handler, request, options.params);
  const setCookie = response.headers.get("set-cookie") ?? "";
  const cookie = setCookie.split(";")[0], body = await response.json();
  if (cookie && body.user) signedInUsers.set(cookie, body.user.id);
  return { status: response.status, body, cookie, setCookie };
}
async function signUp(email: string, displayName = "Persona de prueba", extra: Record<string, unknown> = {}) {
  const reply = await call(api.register, { body: { email, password: PASSWORD, displayName, ...extra } });
  assert.equal(reply.status, 201, JSON.stringify(reply.body));
  return { cookie: reply.cookie, id: reply.body.user.id as string, reply };
}
// Cambia variables de entorno solo mientras dura la operación.
async function withEnv<T>(values: Record<string, string | undefined>, run: () => Promise<T>): Promise<T> {
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  const apply = (entries: Record<string, string | undefined>) => {
    for (const [key, value] of Object.entries(entries)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  };
  apply(values);
  try { return await run(); } finally { apply(previous); }
}
const asUser = (id: string) => ({ [SESSION_USER_HEADER]: id });
const saveWeeks = (cookie: string, weeks: unknown, headers: Record<string, string> = {}) => call(api.weeksSave, { cookie, method: "PUT", body: { weeks }, headers });
const listWeeks = async (cookie: string) => (await call(api.weeksList, { cookie })).body.weeks as Record<string, WeekData>;
const count = async (table: string) => Number((await ctx.db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM ${table}`))[0].n);
const patchUser = (id: string, body: unknown, cookie: string) => call(api.devUserUpdate, { cookie, method: "PATCH", params: { id }, body });

let owner: Awaited<ReturnType<typeof signUp>>, ana: Awaited<ReturnType<typeof signUp>>, bea: Awaited<ReturnType<typeof signUp>>;

before(async () => {
  process.env.OPENREP_OWNER_EMAIL = "  Propietaria@Example.TEST ";
  process.env.OPENREP_OWNER_SECRET = OWNER_SECRET;
  const memory = new MemoryCacheStore();
  const cache: CacheStore = {
    mode: memory.mode, get: key => memory.get(key), del: key => memory.del(key), delByPrefix: prefix => memory.delByPrefix(prefix), ping: () => memory.ping(),
    set: (key, value, ttl) => { writtenKeys.add(key); return memory.set(key, value, ttl); },
    incrWithTtl: (key, ttl) => { writtenKeys.add(key); return memory.incrWithTtl(key, ttl); },
    acquireLock: (key, ttl) => memory.acquireLock(key, ttl), releaseLock: (key, token) => memory.releaseLock(key, token),
  };
  const url = process.env.OPENREP_TEST_DATABASE_URL;
  const db = url ? new PgExecutor(new pg.Pool({ connectionString: url, max: 5 })) : await createPgliteExecutor();
  ctx = { db, cache, now: () => clock };
});
after(async () => { await ctx.db.close?.(); });

test("1. ensureSchema es idempotente y conserva los cambios de flags", async () => {
  await Promise.all([ensureSchema(ctx.db), ensureSchema(ctx.db)]);
  await ctx.db.query(`UPDATE feature_flags SET enabled_global = TRUE WHERE key = 'coach_voice'`);
  await ensureSchema(ctx.db);
  assert.deepEqual(await ctx.db.query(`SELECT id FROM schema_migrations ORDER BY id`),
    [{ id: "001_phase1_foundation" }, { id: "002_live_sessions" }, { id: "003_method" }, { id: "004_agenda" }]);
  const flags = await ctx.db.query<{ key: string; enabled_global: boolean }>(`SELECT key, enabled_global FROM feature_flags ORDER BY key`);
  assert.deepEqual(flags.map(f => f.key), INITIAL_FLAGS.map(f => f.key).sort());
  assert.deepEqual(flags.filter(f => f.enabled_global).map(f => f.key), ["coach_voice"], "un flag cambiado a mano no se pisa al migrar");
  await ctx.db.query(`UPDATE feature_flags SET enabled_global = FALSE WHERE key = 'coach_voice'`);
  const tables = await ctx.db.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`);
  assert.deepEqual(tables.map(t => t.table_name), ["feature_flags", "health_pillars_weekly", "method_accounts", "method_agenda",
    "method_blocks", "method_closures", "method_corrections", "method_current", "method_documents", "method_milestones", "method_occurrences",
    "method_policy", "method_proposals",
    "method_receipts", "method_sessions", "method_sources", "method_versions", "quota_usage_weekly", "schema_migrations",
    "training_weeks", "user_sessions", "users", "weekly_exercise_sets", "weekly_muscle_overrides", "workout_sessions", "workout_sets"]);
  assert.deepEqual(await api.systemHealth(ctx), { db: { ok: true, mode: ctx.db.mode }, cache: { ok: true, mode: "memory" } });
});

test("2. registro: la propietaria necesita su código, el resto entra en el nivel gratuito y la sesión es segura", async () => {
  // El correo del propietario no basta: sin el código de activación exacto no se crea la cuenta.
  const attempt = (extra: Record<string, unknown>) => call(api.register, { body: { email: " Propietaria@Example.test ", password: PASSWORD, displayName: "Impostora", ...extra }, headers: { "x-forwarded-for": "203.0.113.50" } });
  const refused = (reply: Reply, why: string) => assert.deepEqual([reply.status, reply.body.code, reply.setCookie], [403, "owner_secret_required", ""], why);
  refused(await attempt({}), "sin código");
  for (const ownerSecret of ["", "   ", "codigo-incorrecto-0123456789", OWNER_SECRET.slice(0, -1), OWNER_SECRET + "x", OWNER_SECRET.toUpperCase(), 12345, null, [OWNER_SECRET]]) {
    refused(await attempt({ ownerSecret }), "código " + JSON.stringify(ownerSecret));
  }
  // Sin OPENREP_OWNER_SECRET, o con uno débil, nadie puede activar la cuenta: ni repitiendo el valor configurado.
  await withEnv({ OPENREP_OWNER_SECRET: undefined }, async () => refused(await attempt({ ownerSecret: OWNER_SECRET }), "variable ausente"));
  for (const weak of ["", "corto", " ".repeat(16), "a".repeat(32)]) {
    await withEnv({ OPENREP_OWNER_SECRET: weak }, async () => refused(await attempt({ ownerSecret: weak }), "variable débil " + JSON.stringify(weak)));
  }
  assert.equal(await count("users"), 0);
  assert.equal(await count("user_sessions"), 0);

  owner = await signUp(" Propietaria@Example.test ", "Propietaria", { ownerSecret: "  " + OWNER_SECRET + " " });
  assert.deepEqual([owner.reply.body.user.role, owner.reply.body.user.aiQuotaTier, owner.reply.body.user.email], ["developer", "developer", OWNER]);
  ana = await signUp("ana@example.test", "Ana");
  // Para cualquier otro correo el código se ignora: no concede nada.
  bea = await signUp("bea@example.test", "Bea", { ownerSecret: OWNER_SECRET });
  for (const account of [ana, bea]) {
    const user = account.reply.body.user;
    assert.deepEqual([user.role, user.aiQuotaTier, user.weeklyAiLimit, user.weeklyVoiceLimit], ["user", "demo", 3, 0]);
    assert.deepEqual(await listWeeks(account.cookie), {}, "una cuenta nueva entra sin datos");
  }
  // La cookie es HttpOnly y Lax. Secure solo cuando la petición llegó por HTTPS.
  assert.match(ana.reply.setCookie, new RegExp("^" + SESSION_COOKIE + "=[\\w-]{43}; Path=/; HttpOnly; SameSite=Lax; Max-Age=\\d+$"));
  const https = await call(api.login, { body: { email: "ANA@example.test", password: PASSWORD }, headers: { "x-forwarded-proto": "https", origin: ORIGIN } });
  assert.equal(https.status, 200);
  assert.match(https.setCookie, /; Secure$/);
  // Ni el hash de la contraseña ni el token en claro salen de la base de datos.
  assert.ok(!JSON.stringify(ana.reply.body).includes("scrypt") && !("passwordHash" in ana.reply.body.user));
  const token = ana.cookie.split("=")[1];
  const sessions = await ctx.db.query<{ token_hash: string }>(`SELECT token_hash FROM user_sessions WHERE user_id = $1`, [ana.id]);
  assert.ok(sessions.some(s => s.token_hash === hashToken(token)) && sessions.every(s => s.token_hash !== token));
  assert.match((await ctx.db.query<{ password_hash: string }>(`SELECT password_hash FROM users WHERE id = $1`, [ana.id]))[0].password_hash, /^scrypt\$/);
  assert.equal((await call(api.me, { cookie: ana.cookie })).body.user.displayName, "Ana");
  assert.deepEqual((await call(api.me)).body, { backendConfigured: true, user: null });
  // Validaciones y duplicados.
  assert.equal((await call(api.register, { body: { email: "ana@example.test", password: PASSWORD } })).status, 409);
  assert.equal((await call(api.register, { body: { email: "sin-arroba", password: PASSWORD } })).status, 400);
  assert.equal((await call(api.register, { body: { email: "corta@example.test", password: "1234567" } })).status, 400);
  assert.equal((await call(api.login, { body: { email: "ana@example.test", password: "incorrecta-123" } })).status, 401);
  assert.equal((await call(api.login, { body: { email: "nadie@example.test", password: PASSWORD } })).status, 401);
  assert.equal(await count("users"), 3);
});

test("3. el Panel Dev es solo de la propietaria y no asciende ni se desactiva a sí misma", async () => {
  for (const cookie of [ana.cookie, ""]) {
    assert.equal((await call(api.devOverview, { cookie })).status, cookie ? 403 : 401);
    assert.equal((await patchUser(bea.id, { aiQuotaTier: "unlimited" }, cookie)).status, cookie ? 403 : 401);
    assert.equal((await call(api.devFlagUpdate, { cookie, method: "PATCH", params: { key: "coach_voice" }, body: { enabledGlobal: true } })).status, cookie ? 403 : 401);
  }
  const overview = await call(api.devOverview, { cookie: owner.cookie });
  assert.equal(overview.status, 200);
  // El reloj de la prueba está parado, así que el orden de alta no distingue: se compara ordenado.
  assert.deepEqual(overview.body.users.map((u: any) => u.email).sort(), ["ana@example.test", "bea@example.test", OWNER]); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.deepEqual([overview.body.counters.users, overview.body.counters.activeUsers, overview.body.usageWeek], [3, 3, WEEK]);
  assert.ok(!JSON.stringify(overview.body).includes("scrypt"), "el panel nunca recibe hashes de contraseña");
  // El rol developer no se asigna desde el panel, ni la propietaria puede degradarse o desactivarse.
  const promoted = await patchUser(ana.id, { role: "developer" }, owner.cookie);
  assert.deepEqual([promoted.status, promoted.body.code], [403, "owner_exclusive"]);
  for (const body of [{ isActive: false }, { role: "user" }]) {
    assert.equal((await patchUser(owner.id, body, owner.cookie)).body.code, "self_protect");
  }
  // Cambiar de nivel aplica sus límites por defecto; un límite explícito manda.
  const premium = await patchUser(bea.id, { aiQuotaTier: "standard" }, owner.cookie);
  assert.deepEqual([premium.status, premium.body.user.aiQuotaTier, premium.body.user.weeklyAiLimit, premium.body.user.weeklyVoiceLimit], [200, "standard", 100, 50]);
  const custom = await patchUser(bea.id, { aiQuotaTier: "demo", weeklyAiLimit: 2 }, owner.cookie);
  assert.deepEqual([custom.body.user.aiQuotaTier, custom.body.user.weeklyAiLimit, custom.body.user.weeklyVoiceLimit], ["demo", 2, 0]);
  for (const body of [{ weeklyAiLimit: -1 }, { weeklyAiLimit: 2.5 }, { weeklyAiLimit: "3" }, { aiQuotaTier: "oro" }, { isActive: "no" }, {}]) {
    assert.equal((await patchUser(bea.id, body, owner.cookie)).status, 400, JSON.stringify(body));
  }
  const flag = await call(api.devFlagUpdate, { cookie: owner.cookie, method: "PATCH", params: { key: "coach_voice" }, body: { enabledGlobal: true } });
  assert.deepEqual([flag.status, flag.body.flag.enabledGlobal, flag.body.flag.enabledForDevelopers], [200, true, true]);
  assert.equal((await call(api.devFlagUpdate, { cookie: owner.cookie, method: "PATCH", params: { key: "no_existe" }, body: { enabledGlobal: true } })).status, 404);
});

test("4. las semanas viajan a PostgreSQL y vuelven iguales: null sigue siendo null y 0 sigue siendo 0", async () => {
  const week = emptyWeek();
  week.volume.pectoral = 12.5;
  week.volume.abs = 0; // descanso explícito
  week.goals.sueno = { current: 6, target: 8 };
  week.goals.pasos = { current: null, target: 7 }; // solo la meta
  week.goals.energia = { current: 0, target: null }; // un 0 anotado, sin meta
  week.exercises = { press_banca: 4, sentadilla: 60 };
  const saved = await saveWeeks(ana.cookie, { [WEEK]: week }, asUser(ana.id));
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual(saved.body.weeks, { [WEEK]: week });
  const read = await listWeeks(ana.cookie);
  assert.deepEqual(read, { [WEEK]: week });
  assert.strictEqual(read[WEEK].volume.abs, 0);
  assert.strictEqual(read[WEEK].volume.biceps, null);
  assert.strictEqual(read[WEEK].goals.energia.current, 0);
  assert.strictEqual(read[WEEK].goals.energia.target, null);
  assert.strictEqual(read[WEEK].goals.pasos.current, null);
  // En la base, «sin dato» es que no hay fila: solo existen las dos series anotadas.
  assert.deepEqual(await ctx.db.query(`SELECT muscle_id, direct_sets::float8 AS sets FROM weekly_muscle_overrides WHERE user_id = $1 ORDER BY muscle_id`, [ana.id]),
    [{ muscle_id: "abs", sets: 0 }, { muscle_id: "pectoral", sets: 12.5 }]);

  // Guardar otra semana no toca la primera; volver a guardar una la sustituye entera.
  const demo = demoWeek();
  assert.deepEqual((await saveWeeks(ana.cookie, { [NEXT_WEEK]: demo })).body.weeks, { [WEEK]: week, [NEXT_WEEK]: demo });
  const edited = { ...week, volume: { ...week.volume, pectoral: null, abs: null, biceps: 0 }, exercises: {} };
  assert.deepEqual((await saveWeeks(ana.cookie, { [WEEK]: edited })).body.weeks, { [WEEK]: edited, [NEXT_WEEK]: demo });
  assert.equal(await count("weekly_exercise_sets"), Object.keys(demo.exercises).length, "lo quitado de la semana se borra de verdad");
  // Una semana vaciada a propósito sigue existiendo: no vuelve a ser «primera visita».
  assert.deepEqual((await saveWeeks(ana.cookie, { [WEEK]: emptyWeek() })).body.weeks, { [WEEK]: emptyWeek(), [NEXT_WEEK]: demo });
});

test("5. aislamiento: cada cuenta solo ve y escribe sus semanas", async () => {
  assert.deepEqual(await listWeeks(bea.cookie), {});
  assert.deepEqual(await listWeeks(owner.cookie), {}, "tampoco la propietaria lee los datos de otra cuenta");
  const beaWeek = emptyWeek();
  beaWeek.volume.gluteos = 9;
  await saveWeeks(bea.cookie, { [WEEK]: beaWeek });
  assert.deepEqual(await listWeeks(bea.cookie), { [WEEK]: beaWeek });
  assert.deepEqual((await listWeeks(ana.cookie))[WEEK], emptyWeek(), "la misma semana de Ana no cambia");
  assert.strictEqual((await listWeeks(ana.cookie))[WEEK].volume.gluteos, null);
  // Sin sesión no hay lectura ni escritura.
  assert.equal((await call(api.weeksList)).status, 401);
  assert.equal((await saveWeeks("", { [WEEK]: beaWeek })).status, 401);
  assert.equal((await saveWeeks(SESSION_COOKIE + "=" + "x".repeat(43), { [WEEK]: beaWeek })).status, 401);
});

test("6. una semana no válida se rechaza entera: el servidor no arregla ni guarda a medias", async () => {
  const before = await listWeeks(ana.cookie);
  const good = emptyWeek();
  good.volume.pectoral = 4;
  const bad = (change: (week: Record<string, any>) => void) => { const week = structuredClone(good) as Record<string, any>; change(week); return week; }; // eslint-disable-line @typescript-eslint/no-explicit-any
  const cases: [string, unknown][] = [
    ["fuera de paso", { [WEEK]: bad(w => { w.volume.pectoral = 7.3; }) }],
    ["negativo", { [WEEK]: bad(w => { w.volume.pectoral = -1; }) }],
    ["por encima del tope", { [WEEK]: bad(w => { w.volume.pectoral = 100.5; }) }],
    ["texto", { [WEEK]: bad(w => { w.volume.pectoral = "abc"; }) }],
    ["grupo desconocido", { [WEEK]: bad(w => { w.volume.cuello = 3; }) }],
    ["pilar fuera de rango", { [WEEK]: bad(w => { w.goals.sueno.current = 11; }) }],
    ["ejercicio con cero", { [WEEK]: bad(w => { w.exercises.press_banca = 0; }) }],
    ["ejercicio desconocido", { [WEEK]: bad(w => { w.exercises.inventado = 3; }) }],
    ["clave extra", { [WEEK]: bad(w => { w.notas = "hola"; }) }],
    ["semana que no es objeto", { [WEEK]: [1, 2, 3] }],
    ["día que no es lunes", { "2026-12-01": good }],
    ["fecha imposible", { "2026-13-40": good }],
    // Una semana buena no salva a la mala que viaja con ella.
    ["una buena y una mala", { [NEXT_WEEK]: good, [WEEK]: bad(w => { w.volume.pectoral = 7.3; }) }],
    ["sin semanas", {}],
    ["no es un objeto", "semanas"],
    ["demasiadas", Object.fromEntries(Array.from({ length: MAX_WEEKS_PER_REQUEST + 1 }, (_, i) => [new Date(Date.UTC(2020, 0, 6 + 7 * i)).toISOString().slice(0, 10), good]))],
  ];
  for (const [why, weeks] of cases) {
    const reply = await saveWeeks(ana.cookie, weeks);
    assert.equal(reply.status, 400, why + ": " + JSON.stringify(reply.body));
  }
  assert.deepEqual(await listWeeks(ana.cookie), before, "nada de lo anterior ha cambiado los datos");
});

test("7. la cabecera X-OpenRep-User corta la escritura de una pestaña que opera para otra cuenta", async () => {
  const before = await listWeeks(bea.cookie);
  const week = emptyWeek();
  week.volume.dorsales = 20;
  // La pestaña cree ser Ana, pero la cookie ya es de Bea (se cambió de cuenta en otra pestaña).
  const stale = await saveWeeks(bea.cookie, { [WEEK]: week }, asUser(ana.id));
  assert.deepEqual([stale.status, stale.body.code], [409, "session_mismatch"]);
  assert.deepEqual(await listWeeks(bea.cookie), before, "no se ha escrito en la cuenta equivocada");
  assert.equal((await saveWeeks(bea.cookie, { [WEEK]: before[WEEK] }, asUser(bea.id))).status, 200);
  // Una página de otro sitio no puede escribir con la cookie de la víctima.
  const forgeries: Record<string, string>[] = [{ origin: "https://sitio-atacante.test" }, { origin: ORIGIN, "sec-fetch-site": "cross-site" }];
  for (const headers of forgeries) {
    const forged = await saveWeeks(bea.cookie, { [WEEK]: week }, headers);
    assert.deepEqual([forged.status, forged.body.code], [403, "bad_origin"]);
  }
  assert.deepEqual(await listWeeks(bea.cookie), before);
});

test("8. la cuota semanal se consume en PostgreSQL, bloquea con 429 y vuelve a empezar el lunes", async () => {
  const check = (userId: string, kind: string) => call(api.devQuotaCheck, { cookie: owner.cookie, body: { userId, kind } });
  assert.equal((await call(api.devQuotaCheck, { cookie: ana.cookie, body: { userId: ana.id, kind: "ai" } })).status, 403);
  // Ana tiene el nivel gratuito: 3 adaptaciones de IA a la semana y nada de voz.
  for (const used of [1, 2, 3]) {
    const ok = await check(ana.id, "ai");
    assert.deepEqual([ok.status, ok.body.quota.used, ok.body.quota.remaining, ok.body.quota.limit, ok.body.quota.resetWeek], [200, used, 3 - used, 3, NEXT_WEEK]);
  }
  const blocked = await check(ana.id, "ai");
  assert.deepEqual([blocked.status, blocked.body.code, blocked.body.quota.used, blocked.body.quota.remaining], [429, "quota_exceeded", 3, 0]);
  assert.deepEqual([(await check(ana.id, "voice")).status, (await check(ana.id, "audio")).status], [429, 400]);
  assert.deepEqual(await ctx.db.query(`SELECT week_monday, ai_requests, voice_requests FROM quota_usage_weekly WHERE user_id = $1`, [ana.id]),
    [{ week_monday: WEEK, ai_requests: 3, voice_requests: 0 }], "lo rechazado no cuenta");
  assert.equal(await ctx.cache.get("openrep:quota:" + ana.id + ":" + WEEK + ":ai"), "3");
  // Dos peticiones a la vez con una sola unidad libre: solo pasa una.
  assert.equal((await patchUser(ana.id, { weeklyAiLimit: 4 }, owner.cookie)).status, 200);
  assert.deepEqual((await Promise.all([check(ana.id, "ai"), check(ana.id, "ai")])).map(r => r.status).sort(), [200, 429]);
  // El panel ve el consumo de la semana en curso.
  const users = (await call(api.devOverview, { cookie: owner.cookie })).body.users;
  assert.deepEqual(users.find((u: any) => u.id === ana.id).usage, { aiRequests: 4, voiceRequests: 0 }); // eslint-disable-line @typescript-eslint/no-explicit-any
  // El domingo a las 23:30 de Madrid sigue siendo la misma semana; el lunes a las 00:30 ya es otra.
  clock = new Date("2026-12-06T22:30:00Z");
  assert.equal((await check(ana.id, "ai")).status, 429);
  clock = new Date("2026-12-06T23:30:00Z");
  const fresh = await check(ana.id, "ai");
  assert.deepEqual([fresh.status, fresh.body.quota.used, fresh.body.quota.resetWeek], [200, 1, "2026-12-14"]);
  // El nivel ilimitado no tiene tope.
  assert.equal((await patchUser(bea.id, { aiQuotaTier: "unlimited" }, owner.cookie)).status, 200);
  const free = await check(bea.id, "voice");
  assert.deepEqual([free.status, free.body.quota.limit, free.body.quota.remaining], [200, null, null]);
  clock = new Date("2026-12-02T11:00:00Z");
});

test("9. desactivar una cuenta cierra sus sesiones en la siguiente petición, y cerrar sesión invalida la cookie", async () => {
  const second = await call(api.login, { body: { email: "bea@example.test", password: PASSWORD } });
  assert.equal((await call(api.me, { cookie: second.cookie })).body.user.id, bea.id);
  const off = await patchUser(bea.id, { isActive: false }, owner.cookie);
  assert.deepEqual([off.status, off.body.user.isActive], [200, false]);
  for (const cookie of [bea.cookie, second.cookie]) {
    assert.equal((await call(api.me, { cookie })).body.user, null);
    assert.equal((await call(api.weeksList, { cookie })).status, 401);
  }
  assert.deepEqual([(await call(api.login, { body: { email: "bea@example.test", password: PASSWORD } })).body.code], ["inactive"]);
  // Reactivar no revive las cookies antiguas: hay que volver a entrar. Los datos siguen ahí.
  assert.equal((await patchUser(bea.id, { isActive: true }, owner.cookie)).status, 200);
  assert.equal((await call(api.me, { cookie: bea.cookie })).body.user, null);
  const back = await call(api.login, { body: { email: "bea@example.test", password: PASSWORD } });
  assert.equal((await listWeeks(back.cookie))[WEEK].volume.gluteos, 9);
  const out = await call(api.logout, { cookie: back.cookie, method: "POST" });
  assert.equal(out.status, 200);
  assert.match(out.setCookie, /Max-Age=0/);
  assert.equal((await call(api.weeksList, { cookie: back.cookie })).status, 401);
});

test("10. el inicio de sesión frena la fuerza bruta y la caché nunca guarda sesiones ni correos", async () => {
  const guess = () => call(api.login, { body: { email: "ana@example.test", password: "adivinando-" + Math.random() }, headers: { "x-forwarded-for": "198.51.100.7" } });
  const statuses: number[] = [];
  for (let i = 0; i < 12; i += 1) statuses.push((await guess()).status);
  assert.deepEqual(statuses, [...Array(10).fill(401), 429, 429]);
  // Con el freno echado ni la contraseña correcta entra desde esa dirección; desde otra, sí.
  assert.equal((await call(api.login, { body: { email: "ana@example.test", password: PASSWORD }, headers: { "x-forwarded-for": "198.51.100.7" } })).status, 429);
  assert.equal((await call(api.login, { body: { email: "ana@example.test", password: PASSWORD }, headers: { "x-forwarded-for": "198.51.100.8" } })).status, 200);
  assert.ok(writtenKeys.size > 0);
  for (const key of writtenKeys) {
    assert.match(key, /^openrep:(rate|quota):/, key);
    assert.ok(!key.includes("@") && !key.includes("198.51.100"), "las claves de freno son huellas, no datos personales: " + key);
  }
});

// ---------- Sesiones en vivo (P3) ----------
// Cada bloque de una sesión: un ejercicio, su objetivo y las series hechas (una por minuto desde el inicio).
type Block = { exerciseId: ExerciseId; target: SessionTarget; sets: SetValues[]; source?: "tap" | "plan" };
const values = (reps: number | null, weightKg: number | null, rir: number | null): SetValues => ({ reps, weightKg, rir });
const BANCA: SessionTarget = { sets: 3, reps: 8, weightKg: 70, rir: 2, restSec: 90 };
const DOMINADAS: SessionTarget = { sets: 3, reps: 8, weightKg: 0, rir: null, restSec: 90 };
const STANDARD: Block[] = [
  { exerciseId: "press_banca", target: BANCA, sets: [values(8, 70, 2), values(8, 70, 2), values(8, 70, 2)] },
  { exerciseId: "dominadas", target: DOMINADAS, sets: [values(8, 0, null), values(8, 0, null)] },
];
function liveSession(start: string, blocks: Block[] = STANDARD): CompletedSession {
  const base = Date.parse(start);
  const at = (minutes: number) => new Date(base + minutes * 60_000).toISOString();
  let minute = 0;
  const sets = blocks.flatMap(block => block.sets.map(set => ({ exerciseId: block.exerciseId, ...set, completedAt: at(++minute), source: block.source ?? "tap" as const })));
  return { id: newSessionId(), weekMonday: sessionWeek(start) as string, startedAt: at(0), completedAt: at(minute + 1),
    plan: blocks.map(block => ({ exerciseId: block.exerciseId, target: block.target })), sets };
}
const postSessions = (cookie: string, sessions: unknown, headers: Record<string, string> = {}) => call(api.sessionsSave, { cookie, body: { sessions }, headers });
const weekSessions = async (cookie: string, week: string) => {
  const reply = await call(api.sessionsList, { cookie, query: "?week=" + week });
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  return reply.body.sessions as CompletedSession[];
};
const marksOf = async (cookie: string) => (await call(api.sessionsMarks, { cookie })).body.marks as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const voidOne = (cookie: string, id: string, headers: Record<string, string> = {}) => call(api.sessionVoid, { cookie, method: "POST", params: { id }, headers });
const rowsOf = async (table: string, userId: string) => Number((await ctx.db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM ${table} WHERE user_id = $1`, [userId]))[0].n);
const sessionRows = async (userId: string) => ({
  sessions: await ctx.db.query(`SELECT * FROM workout_sessions WHERE user_id = $1 ORDER BY id`, [userId]),
  sets: await ctx.db.query(`SELECT * FROM workout_sets WHERE user_id = $1 ORDER BY session_id, position`, [userId]),
});
const weekRows = async (userId: string) => Promise.all(["training_weeks", "weekly_muscle_overrides", "health_pillars_weekly", "weekly_exercise_sets"]
  .map(table => ctx.db.query(`SELECT * FROM ${table} WHERE user_id = $1 ORDER BY 2, 3`, [userId])));
const ids = (list: { id: string }[]) => list.map(item => item.id);

let atletaA: Awaited<ReturnType<typeof signUp>>, atletaB: Awaited<ReturnType<typeof signUp>>;
let keysBeforeSessions = new Set<string>();
const seenSessionIds: string[] = [];

test("11. una sesión cuenta una sola vez: reintentos, envíos simultáneos y el mismo id con otro contenido", async () => {
  keysBeforeSessions = new Set(writtenKeys);
  atletaA = await signUp("atleta-a@example.test", "Atleta A");
  atletaB = await signUp("atleta-b@example.test", "Atleta B");
  const session = liveSession("2026-12-01T17:00:00.000Z");
  seenSessionIds.push(session.id);
  const first = await postSessions(atletaA.cookie, [session], asUser(atletaA.id));
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.deepEqual(first.body.results, [{ id: session.id, outcome: "created" }]);
  // La respuesta se perdió y llega el reintento: una fila de sesión y sus cinco series, nada más.
  assert.deepEqual((await postSessions(atletaA.cookie, [session])).body.results, [{ id: session.id, outcome: "existing" }]);
  assert.deepEqual([await rowsOf("workout_sessions", atletaA.id), await rowsOf("workout_sets", atletaA.id)], [1, 5]);
  // El mismo contenido con las claves en otro orden y las horas sin milisegundos es la misma sesión.
  const { sets, plan, ...head } = session;
  const reordered = { sets: sets.map(({ source, completedAt, ...rest }) => ({ source, completedAt: completedAt.replace(".000Z", "Z"), ...rest })), plan, ...head };
  assert.deepEqual((await postSessions(atletaA.cookie, [reordered])).body.results, [{ id: session.id, outcome: "existing" }]);

  // Dos pestañas pulsan «Terminar» a la vez (K5/K10): una crea y la otra encuentra la misma.
  const twin = liveSession("2026-12-01T18:00:00.000Z");
  seenSessionIds.push(twin.id);
  const pair = await Promise.all([postSessions(atletaA.cookie, [twin]), postSessions(atletaA.cookie, [twin])]);
  assert.deepEqual(pair.map(reply => reply.status), [200, 200]);
  assert.deepEqual(pair.map(reply => reply.body.results[0].outcome).sort(), ["created", "existing"]);
  assert.deepEqual([await rowsOf("workout_sessions", atletaA.id), await rowsOf("workout_sets", atletaA.id)], [2, 10]);

  // Mismo id con otro contenido: 409 y no cambia ninguna fila, tampoco la sesión nueva del mismo lote.
  const before = await sessionRows(atletaA.id);
  const fresh = liveSession("2026-12-01T19:00:00.000Z");
  const altered = { ...session, sets: session.sets.slice(0, 4) };
  const conflict = await postSessions(atletaA.cookie, [fresh, altered]);
  assert.deepEqual([conflict.status, conflict.body.code, conflict.body.id], [409, "session_conflict", session.id]);
  assert.deepEqual(await sessionRows(atletaA.id), before);
  // Las dos versiones a la vez: gana una y la otra recibe 409.
  const racer = liveSession("2026-12-01T20:00:00.000Z");
  seenSessionIds.push(racer.id);
  const rival = { ...racer, completedAt: new Date(Date.parse(racer.completedAt) + 60_000).toISOString() };
  const race = await Promise.all([postSessions(atletaA.cookie, [racer]), postSessions(atletaA.cookie, [rival])]);
  assert.deepEqual(race.map(reply => reply.status).sort(), [200, 409]);
  assert.equal(race.find(reply => reply.status === 409)?.body.code, "session_conflict");
  // Un id repetido dentro del mismo lote cuenta una vez y los resultados siguen el orden de la petición.
  const repeated = liveSession("2026-12-01T21:00:00.000Z");
  seenSessionIds.push(repeated.id);
  const batch = await postSessions(atletaA.cookie, [repeated, session, repeated]);
  assert.deepEqual(batch.body.results, [{ id: repeated.id, outcome: "created" }, { id: session.id, outcome: "existing" }, { id: repeated.id, outcome: "existing" }]);
  const listed = await weekSessions(atletaA.cookie, WEEK);
  assert.deepEqual(ids(listed), [session.id, twin.id, racer.id, repeated.id], "cada sesión aparece una sola vez, por hora de inicio");
  assert.deepEqual(listed[0], session, "lo que se lee es exactamente lo guardado");
});

test("12. pertenencia: cada cuenta solo ve, crea y anula sus sesiones; la cabecera, el origen y la cookie cortan antes de escribir", async () => {
  const [mine] = await weekSessions(atletaA.cookie, WEEK);
  assert.deepEqual(await weekSessions(atletaB.cookie, WEEK), []);
  assert.deepEqual(await marksOf(atletaB.cookie), {});
  assert.ok(Object.keys(await marksOf(atletaA.cookie)).length > 0);
  // B reutiliza el id de una sesión de A: se crea una sesión de B y la de A no cambia.
  const beforeA = await sessionRows(atletaA.id);
  const borrowed = { ...liveSession("2026-12-02T08:00:00.000Z"), id: mine.id };
  assert.deepEqual((await postSessions(atletaB.cookie, [borrowed], asUser(atletaB.id))).body.results, [{ id: mine.id, outcome: "created" }]);
  assert.deepEqual(await sessionRows(atletaA.id), beforeA);
  assert.deepEqual(await weekSessions(atletaB.cookie, WEEK), [borrowed]);
  assert.deepEqual((await weekSessions(atletaA.cookie, WEEK))[0], mine);
  // B no puede anular una sesión de A, ni con un id mal formado: siempre 404, sin pistas.
  const onlyA = (await weekSessions(atletaA.cookie, WEEK))[1].id;
  for (const id of [onlyA, "no-es-un-uuid", onlyA.toUpperCase(), "x".repeat(200)]) {
    const reply = await voidOne(atletaB.cookie, id);
    assert.deepEqual([reply.status, reply.body.code], [404, "not_found"], id);
  }
  assert.ok(ids(await weekSessions(atletaA.cookie, WEEK)).includes(onlyA), "la sesión de A sigue completada");

  const totals = async () => [await count("workout_sessions"), await count("workout_sets")];
  const before = await totals();
  // La pestaña cree ser A, pero la cookie ya es de B (K7): 409 sin escribir ni anular nada.
  const stale = await postSessions(atletaB.cookie, [liveSession("2026-12-02T09:00:00.000Z")], asUser(atletaA.id));
  assert.deepEqual([stale.status, stale.body.code], [409, "session_mismatch"]);
  assert.deepEqual([(await voidOne(atletaB.cookie, mine.id, asUser(atletaA.id))).body.code], ["session_mismatch"]);
  // Otro sitio no escribe con la cookie de la víctima. Sin cookie no hay lectura ni escritura.
  const forgeries: Record<string, string>[] = [{ origin: "https://sitio-atacante.test" }, { origin: ORIGIN, "sec-fetch-site": "cross-site" }];
  for (const headers of forgeries) {
    const forged = await postSessions(atletaA.cookie, [liveSession("2026-12-02T09:30:00.000Z")], headers);
    assert.deepEqual([forged.status, forged.body.code], [403, "bad_origin"]);
    assert.deepEqual([(await voidOne(atletaA.cookie, mine.id, headers)).status], [403]);
  }
  for (const cookie of ["", SESSION_COOKIE + "=" + "x".repeat(43)]) {
    assert.equal((await postSessions(cookie, [liveSession("2026-12-02T10:00:00.000Z")])).status, 401);
    assert.equal((await call(api.sessionsList, { cookie, query: "?week=" + WEEK })).status, 401);
    assert.equal((await call(api.sessionsMarks, { cookie })).status, 401);
    assert.equal((await voidOne(cookie, mine.id)).status, 401);
  }
  assert.deepEqual(await totals(), before);
  assert.ok(ids(await weekSessions(atletaA.cookie, WEEK)).includes(mine.id) && ids(await weekSessions(atletaB.cookie, WEEK)).includes(mine.id));
});

test("13. validación y semana: lo no válido se rechaza entero, la semana es la del inicio en Madrid y null no es 0", async () => {
  const good = liveSession("2026-12-02T06:00:00.000Z");
  const bad = (change: (session: Record<string, any>) => void) => { const session = structuredClone(good) as Record<string, any>; change(session); return session; }; // eslint-disable-line @typescript-eslint/no-explicit-any
  const at = (minutes: number) => new Date(Date.parse(good.startedAt) + minutes * 60_000).toISOString();
  const cases: [string, unknown, string][] = [
    ["clave desconocida", bad(s => { s.notas = "hola"; }), "notas"],
    ["clave desconocida en una serie", bad(s => { s.sets[0].tempo = 3; }), "sets[0].tempo"],
    ["campo ausente no es null", bad(s => { delete s.sets[0].rir; }), "sets[0].rir"],
    ["ejercicio fuera del catálogo", bad(s => { s.plan[0].exerciseId = "inventado"; }), "plan[0].exerciseId"],
    ["ejercicio fuera del plan", bad(s => { s.sets[0].exerciseId = "sentadilla"; }), "sets[0].exerciseId"],
    ["peso fuera de paso", bad(s => { s.sets[0].weightKg = 7.3; }), "sets[0].weightKg"],
    ["peso negativo", bad(s => { s.sets[0].weightKg = -1; }), "sets[0].weightKg"],
    ["RIR por encima del tope", bad(s => { s.sets[0].rir = 10.5; }), "sets[0].rir"],
    ["serie de 0 repeticiones", bad(s => { s.sets[0].reps = 0; }), "sets[0].reps"],
    ["31 repeticiones", bad(s => { s.sets[0].reps = 31; }), "sets[0].reps"],
    ["objetivo de 0 series", bad(s => { s.plan[0].target.sets = 0; }), "plan[0].target.sets"],
    ["objetivo de 0 repeticiones", bad(s => { s.plan[0].target.reps = 0; }), "plan[0].target.reps"],
    ["termina antes de empezar", bad(s => { s.completedAt = at(-1); }), "completedAt"],
    ["semana incoherente", bad(s => { s.weekMonday = NEXT_WEEK; }), "weekMonday"],
    ["sin series", bad(s => { s.sets = []; }), "sets"],
    ["más de 20 series de un ejercicio", bad(s => { s.sets = Array.from({ length: 21 }, (_, i) => ({ ...s.sets[0], completedAt: at(i / 2) })); s.completedAt = at(20); }), "sets[20]"],
    ["ejercicio duplicado en el plan", bad(s => { s.plan.push(structuredClone(s.plan[0])); }), "plan[2].exerciseId"],
    ["serie fuera de la sesión", bad(s => { s.sets[4].completedAt = at(30); }), "sets[4].completedAt"],
    ["id que no es UUID v4", bad(s => { s.id = "1234"; }), "id"],
    ["id en mayúsculas", bad(s => { s.id = s.id.toUpperCase(); }), "id"],
    ["UUID de otra versión", bad(s => { s.id = s.id.slice(0, 14) + "1" + s.id.slice(15); }), "id"],
    ["no es un objeto", "sesión", ""],
    // El servidor no se fía del reloj del dispositivo: más de 24 h en el futuro no es creíble.
    ["empieza más de 24 h en el futuro", liveSession("2026-12-03T11:00:01.000Z"), "startedAt"],
  ];
  const before = await sessionRows(atletaA.id);
  for (const [why, session, path] of cases) {
    const reply = await postSessions(atletaA.cookie, [good, session]);
    assert.deepEqual([reply.status, reply.body.code, reply.body.index, reply.body.path], [400, "invalid_session", 1, path], why + ": " + JSON.stringify(reply.body));
  }
  for (const body of [{}, { sessions: "x" }, { sessions: [] }, { sessions: {} }]) {
    const reply = await call(api.sessionsSave, { cookie: atletaA.cookie, body });
    assert.deepEqual([reply.status, reply.body.code, reply.body.path], [400, "invalid_session", "sessions"], JSON.stringify(body));
  }
  assert.deepEqual(await sessionRows(atletaA.id), before, "ningún caso no válido deja filas");
  assert.equal((await postSessions(atletaA.cookie, [liveSession("2026-12-03T10:50:00.000Z")])).status, 200, "dentro del margen de 24 h");
  for (const week of ["2026-12-01", "2026-13-40", "abc", ""]) {
    const reply = await call(api.sessionsList, { cookie: atletaA.cookie, query: "?week=" + week });
    assert.deepEqual([reply.status, reply.body.code], [400, "invalid_week"], week);
  }
  assert.equal((await call(api.sessionsList, { cookie: atletaA.cookie })).status, 400, "sin semana");

  // K9: empieza el domingo 06-12 a las 23:30 en Madrid y termina el lunes a las 00:30. Cuenta en la semana del domingo.
  clock = new Date("2026-12-07T00:00:00Z");
  const sunday = liveSession("2026-12-06T22:30:00.000Z");
  sunday.completedAt = "2026-12-06T23:30:00.000Z";
  assert.equal(sunday.weekMonday, WEEK);
  assert.equal((await postSessions(atletaA.cookie, [sunday])).status, 200);
  assert.ok(ids(await weekSessions(atletaA.cookie, WEEK)).includes(sunday.id));
  assert.ok(!ids(await weekSessions(atletaA.cookie, NEXT_WEEK)).includes(sunday.id));
  clock = new Date("2026-12-02T11:00:00Z");

  // null y 0 vuelven idénticos: peso 0 y RIR 0 son datos; las repeticiones null siguen sin dato.
  const blank = liveSession("2026-12-02T07:00:00.000Z", [
    { exerciseId: "fondos", target: { sets: 2, reps: null, weightKg: 0, rir: 0, restSec: 0 }, sets: [values(null, 0, 0), values(5, null, null)], source: "plan" },
  ]);
  assert.equal((await postSessions(atletaA.cookie, [blank])).status, 200);
  const read = (await weekSessions(atletaA.cookie, WEEK)).find(item => item.id === blank.id) as CompletedSession;
  assert.deepEqual(read, blank);
  assert.deepEqual([read.sets[0].reps, read.sets[0].weightKg, read.sets[0].rir], [null, 0, 0]);
  assert.deepEqual([read.sets[1].reps, read.sets[1].weightKg, read.sets[1].rir], [5, null, null]);
  assert.deepEqual(read.plan[0].target, { sets: 2, reps: null, weightKg: 0, rir: 0, restSec: 0 });
  assert.deepEqual(await ctx.db.query(`SELECT reps, weight_kg::float8 AS kg, rir::float8 AS rir FROM workout_sets WHERE user_id = $1 AND session_id = $2 ORDER BY position`, [atletaA.id, blank.id]),
    [{ reps: null, kg: 0, rir: 0 }, { reps: 5, kg: null, rir: null }], "en la base, null es NULL y 0 es 0");
});

test("14. las semanas y las sesiones son independientes: un PUT de semana antigua no borra una sesión (K6)", async () => {
  const weeksBefore = await weekRows(atletaA.id);
  const totalsBefore = await Promise.all(["training_weeks", "weekly_muscle_overrides", "health_pillars_weekly", "weekly_exercise_sets"].map(count));
  const session = liveSession("2026-12-02T09:00:00.000Z");
  assert.equal((await postSessions(atletaA.cookie, [session])).status, 200);
  assert.deepEqual(await weekRows(atletaA.id), weeksBefore, "guardar una sesión no toca las semanas");
  assert.deepEqual(await Promise.all(["training_weeks", "weekly_muscle_overrides", "health_pillars_weekly", "weekly_exercise_sets"].map(count)), totalsBefore);
  const sessionsBefore = await weekSessions(atletaA.cookie, WEEK);
  assert.ok(ids(sessionsBefore).includes(session.id));
  // El portátil abrió la semana por la mañana y guarda un pilar con su copia antigua, sin ejercicios.
  const stale = emptyWeek();
  stale.goals.sueno = { current: 7, target: 8 };
  assert.equal((await saveWeeks(atletaA.cookie, { [WEEK]: stale }, asUser(atletaA.id))).status, 200);
  assert.deepEqual(await weekSessions(atletaA.cookie, WEEK), sessionsBefore, "la sesión sigue en el mapa");
  assert.equal((await saveWeeks(atletaA.cookie, { [WEEK]: emptyWeek() })).status, 200);
  assert.deepEqual(await weekSessions(atletaA.cookie, WEEK), sessionsBefore);
  // Anular tampoco toca las semanas.
  const weeksAfterPut = await weekRows(atletaA.id);
  assert.equal((await voidOne(atletaA.cookie, session.id)).body.outcome, "voided");
  assert.deepEqual(await weekRows(atletaA.id), weeksAfterPut);
  assert.deepEqual((await listWeeks(atletaA.cookie))[WEEK], emptyWeek());
});

test("15. anular saca la sesión de la semana y de las marcas, y las marcas siguen I1", async t => {
  const carla = await signUp("atleta-c@example.test", "Atleta C");
  const older = liveSession("2026-11-24T17:00:00.000Z");
  const heavy = liveSession("2026-12-01T17:00:00.000Z", [{ exerciseId: "press_banca", target: { ...BANCA, sets: 2 }, sets: [values(5, 80, 1), values(5, 80, 1)] }]);
  // Completada como planificada sin anotar el RIR: no hay e1RM, nunca se calcula con RIR 0 implícito.
  const planned = liveSession("2026-12-01T19:00:00.000Z", [{ exerciseId: "press_banca", target: { ...BANCA, rir: null }, sets: [values(8, 70, null)], source: "plan" }]);
  assert.deepEqual((await postSessions(carla.cookie, [planned, older, heavy])).body.results.map((r: { outcome: string }) => r.outcome), ["created", "created", "created"]);

  let marks = await marksOf(carla.cookie);
  assert.deepEqual(Object.keys(marks).sort(), ["dominadas", "press_banca"]);
  assert.deepEqual(marks.press_banca, { exerciseId: "press_banca", sessionId: planned.id, completedAt: planned.completedAt,
    sets: [{ reps: 8, weightKg: 70, rir: null, source: "plan" }], target: { ...BANCA, rir: null }, bestE1rmKg: null });
  assert.deepEqual(marks.dominadas, { exerciseId: "dominadas", sessionId: older.id, completedAt: older.completedAt,
    sets: [{ reps: 8, weightKg: 0, rir: null, source: "tap" }, { reps: 8, weightKg: 0, rir: null, source: "tap" }], target: DOMINADAS, bestE1rmKg: null });

  assert.deepEqual((await voidOne(carla.cookie, planned.id)).body, { id: planned.id, outcome: "voided" });
  assert.deepEqual((await voidOne(carla.cookie, planned.id)).body, { id: planned.id, outcome: "already_voided" });
  assert.deepEqual(ids(await weekSessions(carla.cookie, WEEK)), [heavy.id]);
  marks = await marksOf(carla.cookie);
  assert.deepEqual([marks.press_banca.sessionId, marks.press_banca.bestE1rmKg], [heavy.id, estimateOneRepMax(80, 5, 1)]);
  // Una sesión anulada no vuelve: reenviarla da "existing" y sigue anulada; otro contenido con su id choca.
  assert.deepEqual((await postSessions(carla.cookie, [planned])).body.results, [{ id: planned.id, outcome: "existing" }]);
  assert.deepEqual(await ctx.db.query(`SELECT status FROM workout_sessions WHERE user_id = $1 AND id = $2`, [carla.id, planned.id]), [{ status: "voided" }]);
  assert.equal((await postSessions(carla.cookie, [{ ...planned, completedAt: new Date(Date.parse(planned.completedAt) + 60_000).toISOString() }])).body.code, "session_conflict");
  assert.deepEqual(ids(await weekSessions(carla.cookie, WEEK)), [heavy.id]);
  assert.equal((await voidOne(carla.cookie, heavy.id)).body.outcome, "voided");
  marks = await marksOf(carla.cookie);
  assert.deepEqual([marks.press_banca.sessionId, marks.press_banca.bestE1rmKg], [older.id, estimateOneRepMax(70, 8, 2)]);
  assert.deepEqual(await weekSessions(carla.cookie, WEEK), []);

  // Lectura defensiva: las filas de un ejercicio retirado del catálogo se omiten (y se registran), nunca valen 0.
  const warn = t.mock.method(console, "warn", () => undefined);
  await ctx.db.query(`UPDATE workout_sets SET exercise_id = 'ejercicio_retirado' WHERE user_id = $1 AND session_id = $2 AND exercise_id = 'dominadas'`, [carla.id, older.id]);
  const [kept] = await weekSessions(carla.cookie, "2026-11-23");
  assert.deepEqual(kept.sets.map(set => set.exerciseId), ["press_banca", "press_banca", "press_banca"]);
  marks = await marksOf(carla.cookie);
  assert.deepEqual([Object.keys(marks), marks.press_banca.sessionId], [["press_banca"], older.id]);
  // Si lo que queda ya no es una sesión válida, se omite entera.
  await ctx.db.query(`UPDATE workout_sets SET exercise_id = 'ejercicio_retirado' WHERE user_id = $1 AND session_id = $2`, [carla.id, older.id]);
  assert.deepEqual(await weekSessions(carla.cookie, "2026-11-23"), []);
  assert.deepEqual(await marksOf(carla.cookie), {});
  assert.ok(warn.mock.callCount() >= 2, "lo omitido queda en el registro del servidor");
});

test("16. límites: 50 sesiones por semana con anuladas, 20 por petición, 5000 por cuenta, también a la vez; la caché solo guarda frenos", async () => {
  const dora = await signUp("atleta-d@example.test", "Atleta D");
  const LIMIT_WEEK = "2026-11-16";
  const starts = Array.from({ length: MAX_SESSIONS_PER_WEEK + 2 }, (_, i) => new Date(Date.parse("2026-11-16T06:00:00Z") + i * 2 * 3600_000).toISOString());
  const sessions = starts.map(start => liveSession(start));
  assert.ok(sessions.every(session => session.weekMonday === LIMIT_WEEK));
  // 21 en un lote: 400 y nada guardado.
  const tooMany = await postSessions(dora.cookie, sessions.slice(0, MAX_SESSIONS_PER_REQUEST + 1));
  assert.deepEqual([tooMany.status, tooMany.body.code, await rowsOf("workout_sessions", dora.id)], [400, "invalid_session", 0]);
  for (const slice of [sessions.slice(0, 20), sessions.slice(20, 40), sessions.slice(40, 49)]) {
    assert.equal((await postSessions(dora.cookie, slice)).status, 200);
  }
  // Una anulada sigue ocupando su hueco.
  assert.equal((await voidOne(dora.cookie, sessions[0].id)).body.outcome, "voided");
  // Dos peticiones a la vez con un solo hueco libre (49 de 50): solo pasa una.
  const race = await Promise.all([postSessions(dora.cookie, [sessions[49]]), postSessions(dora.cookie, [sessions[50]])]);
  assert.deepEqual(race.map(reply => reply.status).sort(), [200, 409]);
  assert.equal(race.find(reply => reply.status === 409)?.body.code, "sessions_limit");
  assert.equal(await rowsOf("workout_sessions", dora.id), MAX_SESSIONS_PER_WEEK);
  const before = await sessionRows(dora.id);
  const loser = race[0].status === 409 ? sessions[49] : sessions[50];
  for (const extra of [loser, sessions[51]]) {
    const reply = await postSessions(dora.cookie, [extra]);
    assert.deepEqual([reply.status, reply.body.code, reply.body.week], [409, "sessions_limit", LIMIT_WEEK]);
  }
  // Con la semana llena, un reintento de lo ya guardado sigue respondiendo "existing".
  assert.deepEqual((await postSessions(dora.cookie, [sessions[1]])).body.results, [{ id: sessions[1].id, outcome: "existing" }]);
  // Un lote con una sesión válida en otra semana y otra que no cabe: se revierte entero.
  const elsewhere = liveSession("2026-11-24T08:00:00.000Z");
  assert.equal((await postSessions(dora.cookie, [elsewhere, sessions[51]])).body.code, "sessions_limit");
  assert.deepEqual(await sessionRows(dora.id), before, "lo rechazado por los topes no deja filas");

  // Tope por cuenta: se rellena hasta 4999 con anuladas antiguas; la 5000 cabe y la 5001 no.
  await ctx.db.query(
    `INSERT INTO workout_sessions (user_id, id, week_monday, started_at, completed_at, status, plan_json, content_hash, created_at, updated_at)
     SELECT $1::text, gen_random_uuid()::text, '2000-01-03', $2::timestamptz, $2::timestamptz, 'voided', '[]'::jsonb, 'relleno', $2::timestamptz, $2::timestamptz
     FROM generate_series(1, $3::int)`,
    [dora.id, "2000-01-04T10:00:00Z", MAX_SESSIONS_PER_USER - 1 - MAX_SESSIONS_PER_WEEK]);
  assert.equal(await rowsOf("workout_sessions", dora.id), MAX_SESSIONS_PER_USER - 1);
  assert.deepEqual((await postSessions(dora.cookie, [elsewhere])).body.results, [{ id: elsewhere.id, outcome: "created" }]);
  const overflow = await postSessions(dora.cookie, [liveSession("2026-11-25T08:00:00.000Z")]);
  assert.deepEqual([overflow.status, overflow.body.code], [409, "sessions_limit"]);
  assert.equal(await rowsOf("workout_sessions", dora.id), MAX_SESSIONS_PER_USER);

  // Redis no guarda datos de sesiones: solo las claves de freno, como huellas (I10).
  const added = [...writtenKeys].filter(key => !keysBeforeSessions.has(key));
  assert.ok(added.some(key => key.startsWith("openrep:rate:sessions-save:")));
  const identifiers = [atletaA.id, atletaB.id, dora.id, ...seenSessionIds, ...sessions.map(session => session.id)];
  for (const key of added) {
    assert.match(key, /^openrep:rate:[a-z-]+:[0-9a-f]{32}$/, key);
    assert.ok(identifiers.every(id => !key.includes(id)), key);
  }
});

test("17. semana desfasada: cuenta la semana del inicio en Madrid, no la del reloj del servidor, la del fin ni la de UTC", async () => {
  let cookie = atletaB.cookie;
  const listed = async (week: string) => ids(await weekSessions(cookie, week));
  // El reintento llega el martes de la semana siguiente: la sesión sigue en la semana en que empezó.
  clock = new Date("2026-12-08T10:00:00Z");
  const sunday = liveSession("2026-12-06T22:30:00.000Z");
  sunday.completedAt = "2026-12-06T23:30:00.000Z";
  const shifted = { ...sunday, weekMonday: NEXT_WEEK };
  const before = await sessionRows(atletaB.id);
  const refused = await postSessions(atletaB.cookie, [shifted]);
  assert.deepEqual([refused.status, refused.body.code, refused.body.path], [400, "invalid_session", "weekMonday"], "la semana del fin no vale");
  assert.deepEqual(await sessionRows(atletaB.id), before);
  assert.equal((await postSessions(atletaB.cookie, [sunday])).status, 200);
  assert.ok((await listed(WEEK)).includes(sunday.id) && !(await listed(NEXT_WEEK)).includes(sunday.id));
  // 23:30 UTC del domingo ya es lunes en Madrid: la semana UTC (la anterior) se rechaza.
  const monday = liveSession("2026-12-06T23:30:00.000Z");
  assert.equal(monday.weekMonday, NEXT_WEEK);
  assert.equal((await postSessions(atletaB.cookie, [{ ...monday, weekMonday: WEEK }])).body.path, "weekMonday");
  assert.equal((await postSessions(atletaB.cookie, [monday])).status, 200);
  assert.ok((await listed(NEXT_WEEK)).includes(monday.id) && !(await listed(WEEK)).includes(monday.id));
  // Cambio de hora (25-10-2026) y cambio de año ISO (01-01-2027 pertenece a la semana del 28-12-2026).
  // Un mes después la cookie de 30 días ha caducado: se vuelve a entrar con la misma cuenta.
  clock = new Date("2027-01-02T10:00:00Z");
  assert.equal((await postSessions(cookie, [liveSession("2027-01-02T09:00:00.000Z")])).status, 401);
  cookie = (await call(api.login, { body: { email: "atleta-b@example.test", password: PASSWORD } })).cookie;
  const autumn = liveSession("2026-10-25T22:30:00.000Z");
  const newYear = liveSession("2027-01-01T10:00:00.000Z");
  assert.deepEqual([autumn.weekMonday, newYear.weekMonday], ["2026-10-19", "2026-12-28"]);
  assert.equal((await postSessions(cookie, [autumn, newYear])).status, 200);
  assert.deepEqual([await listed("2026-10-19"), await listed("2026-10-26")], [[autumn.id], []]);
  assert.deepEqual(await listed("2026-12-28"), [newYear.id]);
  clock = new Date("2026-12-02T11:00:00Z");
});
