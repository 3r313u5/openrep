// Contrato de continuidad. Solo PGlite en memoria, también al invocar los Route Handlers reales.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import { GET as identity } from "../../app/api/auth/me/route.ts";
import { GET as health } from "../../app/api/health/route.ts";
import { GET as capabilities } from "../../app/api/v2/capabilities/route.ts";
import { POST as importBatch } from "../../app/api/v2/imports/weeks/route.ts";
import type { CompletedSession } from "../live-session.ts";
import { EXERCISES } from "../training-exercises.ts";
import { emptyWeek } from "../training-model.ts";
import * as api from "./api.ts";
import { getAppContext } from "./context.ts";
import type { AppContext } from "./context.ts";
import { fingerprint } from "./crypto.ts";
import type { SqlExecutor } from "./db.ts";

const ORIGIN = "https://continuidad.test";
const MON = "2026-11-30", NEXT = "2026-12-07", LATER = "2026-12-14";
const V2 = { "x-openrep-client": "2" };
const params = { params: Promise.resolve({}) };
type Headers = Record<string, string>;
let ctx: AppContext;

before(async () => {
  for (const key of ["DATABASE_URL", "OPENREP_TEST_DATABASE_URL", "REDIS_URL", "OPENREP_OWNER_EMAIL", "OPENREP_OWNER_SECRET"]) {
    delete process.env[key];
  }
  process.env.AUTH_SECRET = randomUUID();
  process.env.OPENREP_PGLITE_DIR = "memory";
  const context = await getAppContext();
  assert.ok(context && context.db.mode === "pglite" && context.cache.mode === "memory");
  context.now = () => new Date("2026-12-02T12:00:00Z");
  ctx = context;
});
after(async () => { await ctx?.db.close?.(); });

function request(path: string, method: string, headers: Headers, body?: unknown) {
  return new Request(ORIGIN + path, { method, headers: { origin: ORIGIN, ...headers }, body: JSON.stringify(body) });
}

async function reply(response: Response) {
  assert.equal(response.headers.get("cache-control"), "no-store");
  if (!response.ok) assert.equal(response.headers.has("set-cookie"), false);
  return { status: response.status, body: await response.json() };
}

function call(handler: api.Handler, headers: Headers, body?: unknown, method = body === undefined ? "GET" : "POST",
  routeParams: api.Params = {}, context = ctx) {
  return api.dispatch(context, handler, request("/api/test?week=" + MON, method, headers, body), routeParams).then(reply);
}

const credentials = (name: string) => ({ email: name + "@example.test", password: "clave-ficticia-de-prueba" });
async function register(name: string) {
  const response = await api.dispatch(ctx, api.register, request("/api/auth/register", "POST", V2, credentials(name)));
  const { status, body } = await reply(response);
  assert.equal(status, 201);
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  const id: string = body.user.id;
  return { id, cookie, headers: { ...V2, cookie, "x-openrep-user": id } };
}

async function importWeeks(headers: Headers, weeks: unknown) {
  return reply(await importBatch(request("/api/v2/imports/weeks", "POST", headers, { weeks }), params));
}

function session(): CompletedSession {
  return {
    id: randomUUID(), weekMonday: MON, startedAt: "2026-12-01T10:00:00.000Z", completedAt: "2026-12-01T10:02:00.000Z",
    plan: [{ exerciseId: "press_banca", target: { sets: 1, weightKg: 60, reps: 10, rir: null, restSec: 90 } }],
    sets: [{ exerciseId: "press_banca", weightKg: 60, reps: 10, rir: 0, source: "tap", completedAt: "2026-12-01T10:01:00.000Z" }],
  };
}

test("E0 · salud y capacidades públicas, arranque compatible y sin cuenta aun sin backend", async () => {
  delete process.env.OPENREP_PGLITE_DIR;
  try {
    assert.deepEqual(await reply(await health()), { status: 200, body: {
      ok: true, backendConfigured: false, db: { ok: false, mode: "none" }, cache: { ok: true, mode: "memory" },
    } });
    assert.deepEqual(await reply(await capabilities(request("/api/v2/capabilities", "GET", {}))), { status: 200, body: { minClient: 2, methodEnabled: false } });
    const me = (headers: Headers) => identity(request("/api/auth/me", "GET", headers), params).then(reply);
    assert.deepEqual(await me(V2), { status: 200, body: { backendConfigured: false, user: null } });
    assert.deepEqual(await me({}), { status: 409, body: { code: "client_outdated", error: "Actualiza la página" } });
    assert.equal((await importWeeks({ ...V2, "x-openrep-user": "sin-cuenta" }, {})).status, 503);
  } finally { process.env.OPENREP_PGLITE_DIR = "memory"; }
  assert.deepEqual(await reply(await capabilities(request("/api/v2/capabilities", "GET", {}))), { status: 200, body: { minClient: 2, methodEnabled: false } });
  assert.deepEqual(await reply(await health()), { status: 200, body: {
    ok: true, backendConfigured: true, db: { ok: true, mode: "pglite" }, cache: { ok: true, mode: "memory" },
  } });
});

test("E0 · el cliente incompatible no crea usuario, sesión, cookie ni copia. Alta y login compatibles sin importación", async () => {
  const counts = () => ctx.db.query(`SELECT (SELECT count(*)::int FROM users) AS users,
    (SELECT count(*)::int FROM user_sessions) AS sessions, (SELECT count(*)::int FROM training_weeks) AS weeks,
    (SELECT count(*)::int FROM workout_sessions) AS workouts`);
  const baseline = await counts();
  const data = credentials("alta");
  const outdated = { status: 409, body: { code: "client_outdated", error: "Actualiza la página" } };
  const clients: Headers[] = [{}, { "x-openrep-client": "1" }, { "x-openrep-client": "3" }, { "x-openrep-client": "2, 2" }];
  for (const headers of clients) {
    assert.deepEqual(await call(api.register, headers, data), outdated);
    assert.deepEqual(await call(api.login, headers, data), outdated);
    assert.deepEqual(await call(api.me, headers), outdated);
  }
  assert.equal((await call(api.register, { ...V2, origin: "https://otro.test" }, data)).body.code, "bad_origin");
  assert.deepEqual(await counts(), baseline);
  const a = await register("alta");
  const afterRegister = await counts();
  const old = { cookie: a.cookie, "x-openrep-user": a.id };
  assert.deepEqual(await call(api.login, old, data), outdated);
  assert.deepEqual(await call(api.me, old), outdated);
  assert.deepEqual(await counts(), afterRegister);
  assert.equal((await call(api.login, V2, data)).body.user.id, a.id);
  assert.equal((await call(api.me, { ...V2, cookie: a.cookie })).body.user.id, a.id);
  assert.deepEqual((await call(api.weeksList, a.headers)).body.weeks, {});
  assert.deepEqual((await call(api.sessionsList, a.headers)).body.sessions, []);
});

test("E0 · cada ruta privada valida cliente, titular y sesión antes de leer, escribir, cerrar o actualizar actividad", async () => {
  const a = await register("titular-a"), b = await register("titular-b");
  const sessions = [session()], weeks = { [MON]: emptyWeek() };
  const routes: [api.Handler, string, unknown?, api.Params?][] = [
    [api.weeksList, "GET"], [api.weeksSave, "PUT", { weeks }], [api.weeksImport, "POST", { weeks }],
    [api.sessionsList, "GET"], [api.sessionsMarks, "GET"], [api.sessionsSave, "POST", { sessions }],
    [api.sessionVoid, "POST", {}, { id: sessions[0].id }], [api.logout, "POST", {}],
    [api.devOverview, "GET"], [api.devFlagUpdate, "PATCH", { enabledGlobal: true }, { key: "coach_voice" }],
    [api.devUserUpdate, "PATCH", { isActive: false }, { id: a.id }], [api.devQuotaCheck, "POST", { userId: a.id, kind: "ai" }],
  ];
  await ctx.db.query(`UPDATE user_sessions SET last_seen_at = last_seen_at - interval '10 minutes' WHERE user_id = $1`, [b.id]);
  const activity = () => ctx.db.query("SELECT last_seen_at FROM user_sessions WHERE user_id = $1", [b.id]);
  const before = await activity();
  for (const [handler, method, body, args] of routes) {
    const send = (headers: Headers) => call(handler, headers, body, method, args);
    const expected = { "x-openrep-user": a.id };
    for (const client of ["1", "99", "2.0"]) {
      assert.deepEqual(await send({ ...b.headers, "x-openrep-client": client }),
        { status: 409, body: { code: "client_outdated", error: "Actualiza la página" } }, handler.name);
    }
    assert.equal((await send({ cookie: b.cookie, ...expected })).body.code, "client_outdated");
    assert.equal((await send({ ...V2, cookie: b.cookie })).status, 400, handler.name);
    assert.equal((await send({ ...V2, ...expected })).status, 401, handler.name);
    assert.deepEqual(await send({ ...V2, ...expected, cookie: b.cookie }), {
      status: 409, body: { code: "session_mismatch", error: "La sesión activa cambió en otra pestaña. Recargando tu cuenta." },
    }, handler.name);
  }
  assert.deepEqual(await activity(), before);
  assert.deepEqual((await call(api.weeksList, b.headers)).body, { weeks: {} });
  assert.deepEqual((await call(api.sessionsList, b.headers)).body, { week: MON, sessions: [] });
  assert.equal((await call(api.devOverview, b.headers)).status, 403);
  const forged = await importWeeks({ ...b.headers, origin: "https://otro.test" }, weeks);
  assert.deepEqual([forged.status, forged.body.code], [403, "bad_origin"]);
  assert.deepEqual((await call(api.weeksList, b.headers)).body, { weeks: {} });
});

function filledWeek() {
  const week = emptyWeek();
  week.volume.pectoral = 12.5;
  week.volume.abs = 0;
  week.goals.energia = { current: 0, target: null };
  week.goals.sueno = { current: null, target: 8 };
  week.exercises = { sentadilla: 3, press_banca: 4 };
  return week;
}

test("E0 · importa, recupera un acuse perdido sin duplicar y solo añade lo ausente de un lote mixto", async t => {
  const a = await register("importar");
  const week = filledWeek(), weeks = { [MON]: week };
  // No se consume el acuse. La lectura posterior comprueba el efecto en la fuente original.
  await importBatch(request("/api/v2/imports/weeks", "POST", a.headers, { weeks }), params);
  const rows = () => ctx.db.query("SELECT * FROM training_weeks WHERE user_id = $1 AND week_monday = $2", [a.id, MON]);
  const original = await rows();
  assert.equal(original.length, 1);
  t.mock.method(console, "error", () => undefined);
  let attempts = 0;
  const db: SqlExecutor = {
    mode: ctx.db.mode,
    transaction: () => { throw new Error("Una consulta no puede iniciar un nuevo envío"); },
    query: (sql, values) => {
      if (sql.includes("FROM training_weeks")) { attempts++; throw new Error("consulta simulada"); }
      return ctx.db.query(sql, values);
    },
  };
  const failed = await call(api.weeksList, a.headers, undefined, "GET", {}, { ...ctx, db });
  assert.deepEqual([failed.status, failed.body.code, attempts], [500, "internal", 1]);
  assert.deepEqual(await rows(), original);
  assert.deepEqual(await call(api.weeksList, a.headers), { status: 200, body: { weeks } });
  assert.deepEqual(await importWeeks(a.headers, weeks), { status: 200, body: { createdMondays: [], existingMondays: [MON] } });
  const reordered = {
    exercises: { press_banca: 4, sentadilla: 3 }, volume: { abs: 0, pectoral: "12.5" },
    goals: { sueno: { target: 8 }, energia: { target: null, current: 0 } },
  };
  assert.deepEqual(await importWeeks(a.headers, { [NEXT]: {}, [MON]: reordered }),
    { status: 200, body: { createdMondays: [NEXT], existingMondays: [MON] } });
  assert.deepEqual(await rows(), original);
  assert.deepEqual((await call(api.weeksList, a.headers)).body.weeks, { ...weeks, [NEXT]: emptyWeek() });
});

test("E0 · conflicto completo, incluidos lunes vaciado, ceros, metas, ejercicios y datos fuera de catálogo", async () => {
  const a = await register("conflicto");
  const keys = [MON, NEXT, LATER, "2026-12-21", "2026-12-28", "2027-01-04", "2027-01-11"];
  const weeks = Object.fromEntries(keys.map(key => [key, filledWeek()]));
  assert.equal((await call(api.weeksSave, a.headers, { weeks }, "PUT")).status, 200);
  assert.equal((await call(api.weeksSave, a.headers, { weeks: { [MON]: emptyWeek() } }, "PUT")).status, 200);
  assert.deepEqual((await importWeeks(a.headers, { [MON]: {} })).body, { createdMondays: [], existingMondays: [MON] });
  await ctx.db.query(`INSERT INTO weekly_exercise_sets (user_id, week_monday, exercise_id, sets)
    VALUES ($1, $2, 'retirado', 2)`, [a.id, keys[5]]);
  const snapshot = (await call(api.weeksList, a.headers)).body;
  weeks[NEXT].volume.abs = null;
  weeks[LATER].goals.energia.current = null;
  weeks[keys[3]].goals.sueno.target = 0;
  delete weeks[keys[4]].exercises.sentadilla;
  const mixed = { "2026-01-05": filledWeek(), ...Object.fromEntries(Object.entries(weeks).reverse()) };
  const failed = await importWeeks(a.headers, mixed);
  assert.deepEqual([failed.status, failed.body.code, failed.body.conflictMondays], [409, "import_conflict", keys.slice(0, 6)]);
  assert.deepEqual((await call(api.weeksList, a.headers)).body, snapshot);
  assert.deepEqual(await ctx.db.query("SELECT sets FROM weekly_exercise_sets WHERE user_id = $1 AND exercise_id = 'retirado'", [a.id]),
    [{ sets: 2 }]);
});

test("E0 · valida el lote de 50/51 y serializa la última plaza de 520 con el PUT normal", async () => {
  const a = await register("limites");
  const keys = Array.from({ length: 51 }, (_, i) => new Date(Date.UTC(2021, 0, 4 + i * 7)).toISOString().slice(0, 10));
  const weeks = Object.fromEntries(keys.map(key => [key, {}]));
  for (const bad of [weeks, {}, { [MON]: {}, [NEXT]: { volume: { abs: -1 } } }, { "2026-12-01": {} }]) {
    assert.equal((await importWeeks(a.headers, bad)).status, 400);
  }
  assert.equal((await call(api.weeksImport, a.headers, { weeks: { [MON]: {} }, userId: a.id })).status, 400);
  assert.deepEqual((await call(api.weeksList, a.headers)).body.weeks, {});
  const fifty = Object.fromEntries(Object.entries(weeks).slice(0, 50));
  assert.deepEqual(await importWeeks(a.headers, fifty), { status: 200, body: { createdMondays: keys.slice(0, 50), existingMondays: [] } });
  await ctx.db.query(`INSERT INTO training_weeks (user_id, week_monday, created_at, updated_at)
    SELECT $1::text, to_char(date '2000-01-03' + 7 * i, 'YYYY-MM-DD'), now(), now() FROM generate_series(0, 468) AS i`, [a.id]);
  const race = await Promise.all([
    importWeeks(a.headers, { [MON]: {} }), call(api.weeksSave, a.headers, { weeks: { [NEXT]: {} } }, "PUT"),
  ]);
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
  assert.equal(race.find(r => r.status === 409)?.body.code, "weeks_limit");
  assert.deepEqual((await importWeeks(a.headers, fifty)).body, { createdMondays: [], existingMondays: keys.slice(0, 50) });
  assert.equal((await importWeeks(a.headers, { [LATER]: {} })).body.code, "weeks_limit");
  assert.equal(Object.keys((await call(api.weeksList, a.headers)).body.weeks).length, 520);
});

test("E0 · dos importadores simultáneos coinciden o reciben conflicto sin mezclar semanas", async () => {
  const { headers } = await register("simultaneos");
  const send = () => importWeeks(headers, { [MON]: filledWeek() });
  const same = await Promise.all([send(), send()]);
  assert.deepEqual(same.map(r => r.status), [200, 200]);
  assert.deepEqual(same.flatMap(r => r.body.createdMondays), [MON]);
  assert.deepEqual(same.flatMap(r => r.body.existingMondays), [MON]);
  const variants = [filledWeek(), emptyWeek()];
  const race = await Promise.all(variants.map(week => importWeeks(headers, { [NEXT]: week })));
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
  assert.deepEqual(race.find(r => r.status === 409)?.body.conflictMondays, [NEXT]);
  assert.deepEqual((await call(api.weeksList, headers)).body.weeks[NEXT], variants[race.findIndex(r => r.status === 200)]);
});

test("E0 · la importación nunca pisa el PUT del mismo lunes y comparte su límite de peticiones", async () => {
  const { headers, id } = await register("escritores");
  const put = { [MON]: { volume: { biceps: 4 } } };
  const [saved, imported] = await Promise.all([
    call(api.weeksSave, headers, { weeks: put }, "PUT"),
    importWeeks(headers, { [MON]: filledWeek() }),
  ]);
  assert.equal(saved.status, 200);
  if (imported.status === 200) assert.deepEqual(imported.body, { createdMondays: [MON], existingMondays: [] });
  else assert.deepEqual([imported.status, imported.body.code, imported.body.conflictMondays], [409, "import_conflict", [MON]]);
  const week = emptyWeek();
  week.volume.biceps = 4;
  assert.deepEqual((await call(api.weeksList, headers)).body.weeks, { [MON]: week });
  const key = "openrep:rate:weeks-save:" + fingerprint(id);
  assert.equal(await ctx.cache.get(key), "2");
  await ctx.cache.set(key, "600", 300);
  assert.equal((await importWeeks(headers, { [NEXT]: {} })).status, 429);
  assert.deepEqual((await call(api.weeksList, headers)).body.weeks, { [MON]: week });
});

// Intercepta solo sentencias dentro de la transacción real. Un fallo obliga al motor a revertirla.
function observeTransaction(observe: (sql: string, values: readonly unknown[]) => void): AppContext {
  const db: SqlExecutor = {
    mode: ctx.db.mode,
    query: (sql, values) => ctx.db.query(sql, values),
    transaction: run => ctx.db.transaction(tx => run({
      ...tx,
      query: (sql, values = []) => { observe(sql, values); return tx.query(sql, values); },
    })),
  };
  return { ...ctx, db };
}

test("E0 · ambos escritores bloquean antes de leer. Fallos de lectura y de inserción revierten el lote", async t => {
  const a = await register("fallos");
  const weeks = { [MON]: filledWeek() };
  const statements: string[] = [];
  const observed = observeTransaction(sql => statements.push(sql));
  const send = (handler: api.Handler, context: AppContext, data: unknown) =>
    call(handler, a.headers, { weeks: data }, handler === api.weeksSave ? "PUT" : "POST", {}, context);
  for (const handler of [api.weeksSave, api.weeksImport]) {
    statements.length = 0;
    assert.equal((await send(handler, observed, weeks)).status, 200);
    assert.match(statements[0], /FROM users WHERE id = \$1 .*FOR NO KEY UPDATE/);
    assert.match(statements[1], /FROM training_weeks WHERE user_id = \$1/);
    if (handler === api.weeksImport) assert.ok(statements.every(sql => sql.startsWith("SELECT")));
  }
  t.mock.method(console, "error", () => undefined);
  const mixed = { ...weeks, [NEXT]: filledWeek(), [LATER]: filledWeek() };
  for (const failure of ["read", "write"]) {
    const faulty = observeTransaction((sql, values) => {
      if (failure === "read" && sql.includes("FROM health_pillars_weekly")) throw new Error("lectura simulada");
      if (failure === "write" && sql.startsWith("INSERT INTO weekly_exercise_sets") && values[1] === LATER) {
        throw new Error("escritura simulada");
      }
    });
    const result = await send(api.weeksImport, faulty, mixed);
    assert.deepEqual(result, { status: 500, body: { code: "internal", error: "No se pudo completar la operación. Inténtalo de nuevo." } });
    assert.deepEqual((await call(api.weeksList, a.headers)).body.weeks, weeks);
  }
  assert.deepEqual((await importWeeks(a.headers, mixed)).body, { createdMondays: [NEXT, LATER], existingMondays: [MON] });
});

test("E0 · A → B → A con los mismos lunes y UUID. La baja prevalece sobre existing y conserva el original y B", async () => {
  const a = await register("cambio-a"), b = await register("cambio-b");
  const original = session(), other = structuredClone(original);
  other.sets[0].weightKg = 80;
  const post = (headers: Headers, item: CompletedSession) => call(api.sessionsSave, headers, { sessions: [item] });
  const result = (outcome: string) => ({ results: [{ id: original.id, outcome }] });
  const aWeeks = { [MON]: filledWeek() }, bWeeks = { [MON]: emptyWeek() };
  assert.deepEqual((await importWeeks(a.headers, aWeeks)).body.createdMondays, [MON]);
  assert.deepEqual((await post(a.headers, original)).body, result("created"));
  const staleA = { ...a.headers, cookie: b.cookie };
  assert.equal((await importWeeks(staleA, { [NEXT]: {} })).body.code, "session_mismatch");
  assert.equal((await post(staleA, original)).body.code, "session_mismatch");
  assert.deepEqual((await importWeeks(b.headers, bWeeks)).body.createdMondays, [MON]);
  assert.deepEqual((await post(b.headers, other)).body, result("created"));
  const login = await api.dispatch(ctx, api.login, request("/api/auth/login", "POST", V2, credentials("cambio-a")));
  assert.equal((await reply(login)).body.user.id, a.id);
  const cookie = login.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  const back = { ...a.headers, cookie };
  assert.equal((await call(api.sessionsList, { ...b.headers, cookie })).body.code, "session_mismatch");
  assert.deepEqual((await call(api.sessionsList, back)).body.sessions, [original]);
  assert.deepEqual((await call(api.weeksList, back)).body.weeks, aWeeks);
  const rows = () => ctx.db.query(`SELECT s.id, s.content_hash, s.plan_json, w.* FROM workout_sessions s
    JOIN workout_sets w ON w.user_id = s.user_id AND w.session_id = s.id WHERE s.user_id = $1`, [a.id]);
  const before = await rows();
  assert.equal(before.length, 1);
  assert.equal((await call(api.sessionVoid, back, {}, "POST", { id: original.id })).body.outcome, "voided");
  assert.deepEqual((await post(back, original)).body, result("existing"));
  const conflict = await post(back, other);
  assert.deepEqual([conflict.status, conflict.body.code], [409, "session_conflict"]);
  assert.deepEqual(await rows(), before);
  assert.deepEqual((await call(api.sessionsList, back)).body.sessions, []);
  assert.deepEqual((await call(api.sessionsMarks, back)).body.marks, {});
  assert.deepEqual((await call(api.weeksList, b.headers)).body.weeks, bWeeks);
  assert.deepEqual((await call(api.sessionsList, b.headers)).body.sessions, [other]);
  assert.equal((await call(api.sessionsMarks, b.headers)).body.marks.press_banca.sets[0].weightKg, 80);
});

test("E0 · las sesiones antiguas conservan los límites de 15 ejercicios y 20 series por ejercicio", async () => {
  const { headers } = await register("limites-sesion");
  const submit = (item: CompletedSession) => call(api.sessionsSave, headers, { sessions: [item] });
  const withPlan = (count: number) => {
    const item = session();
    item.plan = EXERCISES.slice(0, count).map(({ id }) => ({ exerciseId: id, target: item.plan[0].target }));
    item.sets = item.plan.map(({ exerciseId }) => ({ ...item.sets[0], exerciseId }));
    return item;
  };
  const withSets = (count: number) => {
    const item = session();
    item.sets = Array.from({ length: count }, () => item.sets[0]);
    return item;
  };
  const plan = withPlan(15), sets = withSets(20);
  for (const item of [plan, sets]) assert.equal((await submit(item)).status, 200);
  for (const item of [withPlan(16), withSets(21)]) {
    const denied = await submit(item);
    assert.deepEqual([denied.status, denied.body.code], [400, "invalid_session"]);
  }
  assert.equal((await call(api.sessionsList, headers)).body.sessions.length, 2);
});
