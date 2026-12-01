// Integración de la capa servidor contra PostgreSQL real (PGlite en memoria) y MemoryCacheStore.
// Las peticiones pasan por dispatch, el mismo camino que usan las rutas /api.
// Con OPENREP_TEST_DATABASE_URL apuntando a una base VACÍA, la misma batería corre contra un
// servidor PostgreSQL de verdad a través del driver pg, que es el camino de producción.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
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
type Reply = { status: number; body: Record<string, any>; cookie: string; setCookie: string }; // eslint-disable-line @typescript-eslint/no-explicit-any

async function call(handler: api.Handler, options: { method?: string; body?: unknown; cookie?: string; params?: api.Params; headers?: Record<string, string> } = {}): Promise<Reply> {
  const method = options.method ?? (options.body === undefined ? "GET" : "POST");
  const headers: Record<string, string> = { ...options.headers };
  if (options.cookie) headers.cookie = options.cookie;
  if (method !== "GET" && !("origin" in headers)) headers.origin = ORIGIN;
  const request = new Request(ORIGIN + "/api/test", { method, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const response = await api.dispatch(ctx, handler, request, options.params);
  const setCookie = response.headers.get("set-cookie") ?? "";
  return { status: response.status, body: await response.json(), cookie: setCookie.split(";")[0], setCookie };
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
  assert.deepEqual(await ctx.db.query(`SELECT id FROM schema_migrations ORDER BY id`), [{ id: "001_phase1_foundation" }]);
  const flags = await ctx.db.query<{ key: string; enabled_global: boolean }>(`SELECT key, enabled_global FROM feature_flags ORDER BY key`);
  assert.deepEqual(flags.map(f => f.key), INITIAL_FLAGS.map(f => f.key).sort());
  assert.deepEqual(flags.filter(f => f.enabled_global).map(f => f.key), ["coach_voice"], "un flag cambiado a mano no se pisa al migrar");
  await ctx.db.query(`UPDATE feature_flags SET enabled_global = FALSE WHERE key = 'coach_voice'`);
  const tables = await ctx.db.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`);
  assert.deepEqual(tables.map(t => t.table_name), ["feature_flags", "health_pillars_weekly", "quota_usage_weekly", "schema_migrations",
    "training_weeks", "user_sessions", "users", "weekly_exercise_sets", "weekly_muscle_overrides"]);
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
