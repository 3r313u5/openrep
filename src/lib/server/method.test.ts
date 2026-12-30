// Pruebas de transporte y persistencia. El proceso de prueba solo abre PGlite en memoria.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import test, { after, before, beforeEach } from "node:test";
import type { TestContext } from "node:test";
import type { CompletedSession } from "../live-session.ts";
import { sessionWeek } from "../live-session.ts";
import { CATALOG_VERSION, OCCURRENCE_STATUSES, OPERATION_KINDS, WEEKDAYS } from "../method/contracts.ts";
import type {
  CurrentPlanRead, MethodProfile, Occurrence, OperationCommand, PlanAcceptance, PlanDraft, PlanSlot, PlanVersion,
  SessionClosure, SessionRead, Weekday,
} from "../method/contracts.ts";
import { latestSessions, projectV1 } from "../method/history.ts";
import { exerciseHistory, habit, offerRirPractice, sessionTotals } from "../method/metrics.ts";
import { buildPlanReview } from "../method/review.ts";
import { acceptDraft, usefulMinutes } from "../method/plan.ts";
import { RULES_VERSION } from "../method/rules.ts";
import {
  addPosition, adjustPosition, answerRir, closeSession, proposePosition, registerSet, reviewClosure,
  setPositionState, startOccurrence, startSession, substitutePosition,
} from "../method/session.ts";
import { validateCurrentPlanRead } from "../method/validation.ts";
import { EXERCISES } from "../training-exercises.ts";
import { emptyWeek } from "../training-model.ts";
import * as api from "./api.ts";
import { getAppContext } from "./context.ts";
import type { AppContext } from "./context.ts";
import { createPgliteExecutor } from "./db.ts";
import type { SqlExecutor, SqlParams } from "./db.ts";
import { MAX_BODY_BYTES } from "./http.ts";
import { PAGE_SIZE } from "./method-access.ts";
import { sessionDetail } from "./method-reader.ts";
import { ensureSchema, MIGRATIONS } from "./migrations.ts";
import { contentHash, insertSets } from "./sessions.ts";

const host = "https://metodo.test";
const protocol = { "x-openrep-client": "2" };
const monday = "2026-11-30";
const start = "2026-12-01T10:00:00.000Z";
const done = "2026-12-01T10:01:00.000Z";
const closedAt = "2026-12-01T10:02:00.000Z";
const now = "2026-12-29T12:00:00.000Z";
const profile: MethodProfile = {
  level: "advanced", detail: "detailed", equipment: null, timeBudget: { declaredMinutes: 60, changingRoomMinutes: 15 },
};
const reference = {
  referenceId: "ref", kind: "tested_max", date: "2026-12-01", variant: "press_banca", loadMode: "total",
  figures: { weightKg: 80, reps: 1, seconds: null, rir: 0 },
};
const measure = { measureId: "m", type: "waist", value: 72, unit: "cm", measuredOn: "2026-12-01", origin: "manual" };
let ctx: AppContext;
type Account = { id: string; scope: string; headers: Record<string, string> };

before(async () => {
  for (const key of ["DATABASE_URL", "OPENREP_TEST_DATABASE_URL", "REDIS_URL", "OPENREP_OWNER_EMAIL", "OPENREP_OWNER_SECRET"]) {
    delete process.env[key];
  }
  process.env.AUTH_SECRET = randomUUID();
  process.env.OPENREP_PGLITE_DIR = "memory";
  const context = await getAppContext();
  assert.ok(context && context.db.mode === "pglite" && context.cache.mode === "memory");
  context.now = () => new Date(now);
  ctx = context;
});
after(async () => { await ctx?.db.close?.(); });
beforeEach(async () => { await ctx.db.query("UPDATE method_policy SET enabled = TRUE"); });

let sourceIndex = 0;
async function account(enabled = true, email = randomUUID() + "@example.test") {
  const request = new Request(host + "/api/auth/register", {
    method: "POST", headers: { ...protocol, "x-forwarded-for": "192.0.2." + (++sourceIndex) },
    body: JSON.stringify({ email, password: "solo-prueba-de-servidor" }),
  });
  const reply = await api.dispatch(ctx, api.register, request);
  assert.equal(reply.status, 201);
  const { user } = await reply.json();
  const id: string = user.id;
  const cookie = reply.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  const scope = randomUUID();
  if (enabled) {
    await ctx.db.query(`INSERT INTO method_accounts(user_id, enabled, dedup_scope) VALUES ($1,TRUE,$2)`, [id, scope]);
  }
  return { id, scope, headers: { ...protocol, cookie, "x-openrep-user": id } } as Account;
}

async function browsers() {
  const email = randomUUID() + "@example.test";
  const a = await account(true, email);
  const request = new Request(host + "/api/auth/login", {
    method: "POST", headers: protocol, body: JSON.stringify({ email, password: "solo-prueba-de-servidor" }),
  });
  const reply = await api.dispatch(ctx, api.login, request);
  assert.equal(reply.status, 200);
  assert.equal((await reply.json()).user.id, a.id);
  const cookie = reply.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie && cookie !== a.headers.cookie);
  return [a, { ...a, headers: { ...a.headers, cookie } }];
}

const templates = [
  ...OPERATION_KINDS.map(k => k.split(" ")[1]), "/operations/{opId}", "/closures/{opId}", "/plans/{planId}/versions/{v}",
  "/plans/{planId}/proposals/{proposalId}", "/plans/current", "/references", "/measures", "/history", "/habit",
  "/capabilities", "/imports/weeks",
];
type NextRoute = (request: Request, context: { params: Promise<api.Params> }) => Promise<Response>;

async function send(a: Account, path: string, method = "GET", bytes?: string, headers: Record<string, string> = {},
  status: number | "occurrence_conflict" | "revision_conflict" = 200) {
  const url = new URL("/api/v2" + path, host);
  const request = new Request(url, { method, headers: { ...a.headers, "content-type": "application/json", ...headers }, body: bytes });
  const route = path.split("?")[0].split("/");
  const template = templates.find(p => p.split("/").length === route.length &&
    p.split("/").every((s, i) => s.startsWith("{") || s === route[i]));
  assert.ok(template);
  const params: api.Params = {};
  template.split("/").forEach((part, i) => { if (part.startsWith("{")) params[part.slice(1, -1)] = route[i]; });
  const file = template.replaceAll("{", "[").replaceAll("}", "]");
  const mod: Record<string, NextRoute> = await import("../../app/api/v2" + file + "/route.ts");
  const reply = await mod[method](request, { params: Promise.resolve(params) });
  assert.equal(reply.headers.get("cache-control"), "no-store");
  const occurrence = method === "GET" && template === "/history" && reply.status === 200
    ? url.searchParams.get("occurrenceId") : null;
  assert.equal(reply.headers.get("x-openrep-occurrence"), occurrence === null ? null : encodeURIComponent(occurrence));
  const body = await reply.json();
  if (typeof status === "number") assert.equal(reply.status, status, method + " " + template + " " + (body.code ?? reply.status));
  else if (reply.status === 409) assert.equal(body.code, status);
  else {
    assert.equal(reply.status, 200);
    assert.equal(body.outcome, "created");
  }
  return body;
}

function command<T>(a: Account, data: T, baseRev = 0, opId = randomUUID(), source?: OperationCommand["source"]) {
  return { opId, baseRev, dedupScope: a.scope, nonce: randomBytes(16).toString("hex"), data, source };
}
const put = (a: Account, path: string, data: unknown, rev = 0, status = 200) =>
  send(a, path, "PUT", JSON.stringify(command(a, data, rev)), {}, status);
const post = (a: Account, path: string, data: unknown, rev = 0, status = 200) =>
  send(a, path, "POST", JSON.stringify(command(a, data, rev)), {}, status);
const detail = (a: Account, id: string): Promise<SessionRead> => send(a, "/history?sessionId=" + id);
const byOccurrence = (a: Account, id: string): Promise<SessionRead> => send(a, "/history?occurrenceId=" + encodeURIComponent(id));
const receipts = async (a: Account) => (await ctx.db.query<{ n: number }>(
  `SELECT count(*)::int AS n FROM method_receipts WHERE user_id = $1`, [a.id]))[0].n;

async function legacy(a: Account, handler: api.Handler, body?: unknown, id?: string, status = 200) {
  const request = new Request(host + "/api/sessions?week=" + monday, {
    method: body === undefined ? "GET" : handler === api.weeksSave ? "PUT" : "POST", headers: a.headers, body: JSON.stringify(body),
  });
  const reply = await api.dispatch(ctx, handler, request, { id });
  assert.equal(reply.status, status);
  return reply.json();
}

function slot(ordinal: number, variant: PlanSlot["variant"] = "press_banca", weightKg = 60): PlanSlot {
  return {
    slotId: "s" + ordinal, ordinal, kind: "work", variant, unit: "reps", loadMode: "total",
    target: { weightKg, reps: 10, rir: 2, seconds: null, restSec: 90 },
  };
}

function one(sessionId: string = randomUUID()) {
  const draft = addPosition(startSession({ sessionId, startedAt: start }), slot(1));
  return closeSession(registerSet(draft, "s1", done, false), { closedAt });
}
function empty(sessionId: string = randomUUID(), startedAt = start) {
  return closeSession(startSession({ sessionId, startedAt }), { closedAt: startedAt, confirmEmpty: true });
}
function correction(id: string, positionId = "s1") {
  return { sessionId: id, positionId, baseSetRev: 1, correctedAt: now, changes: { weightKg: 62.5 } };
}
function totals(read: SessionRead) {
  assert.ok(read.data);
  return sessionTotals(read.data);
}
function old(id: string = randomUUID()): CompletedSession {
  return {
    id, weekMonday: monday, startedAt: start, completedAt: closedAt,
    plan: [{ exerciseId: "press_banca", target: { sets: 1, reps: 10, weightKg: 60, rir: 0, restSec: 0 } }],
    sets: [{ exerciseId: "press_banca", reps: 10, weightKg: 60, rir: null, source: "tap", completedAt: done }],
  };
}

function priorDays(n: number) {
  return Array.from({ length: n }, (_, i) => {
    const session = old();
    const date = `2026-11-${String(i + 1).padStart(2, "0")}`;
    session.startedAt = date + start.slice(10);
    session.completedAt = date + closedAt.slice(10);
    session.weekMonday = sessionWeek(session.startedAt)!;
    session.sets[0].completedAt = date + done.slice(10);
    return session;
  });
}

function failing(db: SqlExecutor, pattern: RegExp, error = new Error("Fallo sintético inducido")): SqlExecutor {
  return {
    mode: db.mode, query: (sql, args) => db.query(sql, args),
    transaction: run => db.transaction(tx => run({
      ...tx, query: (sql, args) => {
        if (pattern.test(sql)) throw error;
        return tx.query(sql, args);
      },
    })),
  };
}

async function schemaThrough(db: SqlExecutor, n: number) {
  await db.query("CREATE TABLE schema_migrations (id TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL)");
  for (const migration of MIGRATIONS.slice(0, n)) {
    for (const sql of migration.statements) await db.query(sql);
    await db.query("INSERT INTO schema_migrations VALUES ($1,now())", [migration.id]);
  }
}

test("003 · actualización de 001/002 con original y baja, fallo tardío, dos arranques y lectura antes de escribir", async () => {
  const db = await createPgliteExecutor();
  try {
    await schemaThrough(db, 2);
    await db.query(`INSERT INTO users (id,email,password_hash,display_name,role,ai_quota_tier,weekly_ai_limit,
      weekly_voice_limit,created_at,updated_at) VALUES ('a','a@example.test','ficticio','A','user','demo',0,0,now(),now())`);
    const original = old(), removed = old();
    for (const s of [original, removed, ...priorDays(23)]) {
      await db.query(`INSERT INTO workout_sessions (user_id,id,week_monday,started_at,completed_at,status,plan_json,content_hash,created_at,updated_at)
        VALUES ('a',$1,$2,$3,$4,$5,$6::jsonb,$7,now(),now())`,
        [s.id, s.weekMonday, s.startedAt, s.completedAt, s === removed ? "voided" : "completed", JSON.stringify(s.plan), contentHash(s)]);
      await insertSets(db, "a", s);
    }
    const snapshot = () => db.query("SELECT id,status,content_hash,plan_json FROM workout_sessions ORDER BY id");
    const prior = await snapshot();
    await assert.rejects(ensureSchema(failing(db, /CREATE TABLE method_corrections/)), /inducido/);
    assert.deepEqual(await snapshot(), prior);
    assert.deepEqual(await db.query("SELECT to_regclass('method_sessions') AS name"), [{ name: null }]);
    assert.equal((await db.query("SELECT id FROM schema_migrations")).length, 2);
    for (let i = 0; i < 2; i++) {
      await ensureSchema(db);
      assert.deepEqual(await snapshot(), prior);
      assert.equal((await db.query("SELECT id FROM schema_migrations")).length, 4);
      assert.deepEqual(await db.query("SELECT enabled, readable FROM method_policy"), [{ enabled: false, readable: true }]);
      assert.deepEqual(await db.query("SELECT op_id FROM method_milestones WHERE user_id='a'"), [{ op_id: null }]);
      const read = await sessionDetail(db, "a", original.id);
      assert.equal(read.data?.provenance, "legacy");
      assert.equal(read.data?.closure.positions[0].positionId, "v1:0");
      assert.equal(read.data?.closure.positions[0].done?.rir, null);
      assert.deepEqual(await sessionDetail(db, "a", removed.id), { sessionId: removed.id, rev: 2, state: "voided", data: null });
    }
  } finally { await db.close?.(); }
});

test("P2 · capacidad privada, acceso en cada solicitud y trece validaciones reales sin persistir el rechazo", async () => {
  await ctx.db.query("UPDATE method_policy SET enabled = FALSE");
  const a = await account(), b = await account(false);
  const capabilities = (enabled: boolean, dedupScope: string | null) =>
    ({ minClient: 2, methodReadable: true, methodEnabled: enabled, dedupScope });
  assert.deepEqual(await send(a, "/capabilities"), capabilities(false, a.scope));
  assert.deepEqual(await send(b, "/capabilities"), capabilities(false, null));
  assert.deepEqual(await send(a, "/profile"), { rev: 0, data: null });
  assert.equal((await put(a, "/profile", profile, 0, 403)).code, "disabled");
  await ctx.db.query("UPDATE method_policy SET enabled = TRUE");
  assert.deepEqual(await send(a, "/capabilities"), capabilities(true, a.scope));
  assert.deepEqual(await send(b, "/capabilities"), capabilities(false, null));
  const body = JSON.stringify(command(a, profile));
  for (const [headers, status, code] of [
    [{ "x-openrep-client": "1" }, 409, "client_outdated"], [{ "x-openrep-user": "" }, 400, "invalid"],
    [{ "x-openrep-user": b.id }, 409, "session_mismatch"], [{ cookie: "" }, 401, "unauthenticated"],
    [{ origin: "https://otro.test" }, 403, "bad_origin"], [{ "content-type": "text/plain" }, 400, "invalid"],
  ] as const) {
    assert.equal((await send(a, "/profile", "PUT", body, headers, status)).code, code);
  }
  assert.equal((await send(a, "/capabilities", "GET", undefined, { "x-openrep-user": b.id }, 409)).code, "session_mismatch");
  assert.equal((await send(a, "/profile", "PUT", "á".repeat(MAX_BODY_BYTES / 2 + 1), {}, 413)).code, "too_large");
  for (const kind of OPERATION_KINDS) {
    const [method, path] = kind.split(" ");
    const rejected = await send(a, path.replace(/\{[^}]+\}/g, "id"), method, JSON.stringify(command(a, { role: "developer" })), {}, 400);
    assert.deepEqual(Object.keys(rejected).sort(), ["code", "error"]);
    assert.equal(rejected.code, "invalid");
  }
  for (const extra of [{ owner: "b" }, { nonce: "00" }, { source: { originId: "a", sourceId: "b" } }]) {
    await send(a, "/profile", "PUT", JSON.stringify({ ...command(a, profile), ...extra }), {}, 400);
  }
  assert.equal(await receipts(a), 0);
  assert.deepEqual(await send(a, "/profile"), { rev: 0, data: null });
  const result = await send(a, "/profile", "PUT", body);
  assert.equal(result.receipt.fingerprint, createHash("sha256").update("PUT\n/api/v2/profile\n" + body).digest("hex"));
  assert.equal(result.receipt.resourceId, "self");
  assert.deepEqual(await send(a, "/profile"), { rev: 1, data: profile });
  assert.equal((await send(a, "/closures/" + result.receipt.opId, "GET", undefined, {}, 409)).code, "operation_conflict");
  assert.equal((await send(a, "/profile", "PUT", body + " ", {}, 409)).code, "operation_conflict");
  assert.equal((await send(a, "/interview", "PUT", body, {}, 409)).code, "operation_conflict");
  assert.deepEqual(await send(b, "/profile"), { rev: 0, data: null });
  assert.equal((await send(b, "/operations/" + result.receipt.opId)).status, "unknown");
  assert.deepEqual(await send(a, "/profile"), { rev: 1, data: profile });
});

test("RC-06/13/17/18 · pérdida de acuse, corrección, baja y detalle anterior al puntero, retorno al mismo corte", async t => {
  const a = await account(), b = await account();
  const id = randomUUID(), data = one(id), order = command(a, data);
  const bytes = JSON.stringify(order), url = "/closures/" + order.opId;
  assert.deepEqual(await send(a, url), {
    opId: order.opId, dedupScope: a.scope, receipt: null, retryAllowed: true, status: "absent", current: null,
  });
  const result = await send(a, "/closures", "POST", bytes);
  assert.equal(result.outcome, "created");
  const original = await detail(a, id);
  assert.equal(totals(original).tonnageKg, 600);
  assert.equal(totals(original).workSets, 1);
  assert.equal(original.data?.closure.positions[0].done?.rir, null);
  const db = ctx.db;
  t.mock.method(console, "error", () => undefined);
  ctx.db = failing(db, /FROM method_receipts WHERE user_id = \$1 AND op_id/);
  try { assert.equal((await send(a, url, "GET", undefined, {}, 500)).code, "internal"); }
  finally { ctx.db = db; }
  assert.equal(await receipts(a), 1);
  assert.deepEqual(await send(a, "/closures", "POST", bytes), { ...result, outcome: "existing" });
  assert.equal((await post(a, "/closures", data, 0, 409)).code, "session_conflict");
  assert.equal((await legacy(a, api.sessionsSave, { sessions: [old(id)] }, undefined, 409)).code, "session_conflict");
  await send(b, "/history?sessionId=" + id, "GET", undefined, {}, 404);
  assert.equal((await send(b, url)).status, "absent");
  await send(b, "/closures", "POST", JSON.stringify({ ...order, data: empty(id), dedupScope: b.scope }));
  assert.equal(totals(await detail(b, id)).tonnageKg, 0);
  await send(b, "/history?sessionId=" + id, "GET", undefined, { "x-openrep-user": a.id }, 409);
  const corrections = "/sessions/" + id + "/corrections";
  const adjust = command(a, correction(id), 1);
  const corrected = await send(a, corrections, "POST", JSON.stringify(adjust));
  assert.equal(corrected.receipt.appliedRev, 2);
  assert.equal(corrected.receipt.fingerprint,
    createHash("sha256").update("POST\n/api/v2" + corrections + "\n" + JSON.stringify(adjust)).digest("hex"));
  assert.equal((await post(a, corrections, correction(id), 1, 409)).code, "revision_conflict");
  assert.equal((await post(a, corrections, correction(id), 2, 409)).code, "revision_conflict");
  const stale = await detail(a, id);
  assert.equal(totals(stale).tonnageKg, 625);
  assert.equal(totals(stale).workSets, 1);
  assert.equal(stale.data?.closure.positions[0].done?.completedAt, done);
  assert.deepEqual(await db.query("SELECT weight_kg::float AS w FROM workout_sets WHERE user_id=$1", [a.id]), [{ w: 60 }]);
  assert.deepEqual((await db.query("SELECT original FROM method_closures WHERE user_id=$1", [a.id]))[0].original, data);
  const other = empty();
  await post(a, "/closures", other);
  assert.equal((await send(a, "/history")).items.length, 2);
  assert.deepEqual(await send(a, "/habit"), { dates: ["2026-12-01"], count: 1, rirInvitationOpId: null });
  const voided = await post(a, "/sessions/" + id + "/void", null, 2);
  assert.equal(voided.receipt.appliedRev, 3);
  assert.equal((await legacy(a, api.sessionVoid, {}, id)).outcome, "already_voided");
  assert.equal((await post(a, corrections, correction(id), 3, 409)).code, "session_conflict");
  const atCut = async () => Promise.all([url, "/history", "/habit", "/operations/" + adjust.opId,
    "/operations/" + voided.receipt.opId, "/history?sessionId=" + id].map(path => send(a, path)));
  const before = await atCut();
  await db.query("UPDATE method_policy SET enabled = FALSE");
  try {
    assert.deepEqual(await send(a, "/capabilities"), { minClient: 2, methodReadable: true, methodEnabled: false, dedupScope: a.scope });
    const check = await send(a, url);
    assert.deepEqual(check.current, { sessionId: id, rev: 3, state: "voided" });
    assert.equal(check.receipt.appliedRev, 1);
    assert.deepEqual(latestSessions([original, stale], [check.current]), [{ ...check.current, data: null }]);
    assert.deepEqual(await detail(a, id), { ...check.current, data: null });
    assert.deepEqual(await send(a, "/closures", "POST", bytes), { ...result, outcome: "existing" });
    await post(a, "/closures", empty(), 0, 403);
    await legacy(a, api.sessionsSave, { sessions: [old()] }, undefined, 403);
    await legacy(a, api.sessionVoid, {}, other.start.sessionId, 403);
    await legacy(a, api.weeksSave, { weeks: { [monday]: emptyWeek() } }, undefined, 409);
    await legacy(a, api.sessionsList, undefined, undefined, 409);
    await legacy(a, api.sessionsMarks, undefined, undefined, 409);
    await send(a, "/imports/weeks", "POST", JSON.stringify({ weeks: { [monday]: emptyWeek() } }), {}, 403);
    assert.equal((await send(a, "/operations/missing")).retryAllowed, false);
    assert.deepEqual(await atCut(), before);
    assert.equal(totals(await detail(b, id)).workSets, 0);
  } finally { await db.query("UPDATE method_policy SET enabled = TRUE"); }
  assert.deepEqual(await atCut(), before);
  assert.equal((await legacy(a, api.sessionVoid, {}, other.start.sessionId)).outcome, "voided");
  assert.equal((await detail(a, other.start.sessionId)).rev, 2);
  assert.equal((await send(a, "/habit")).count, 0);
});

test("Cierre atómico · rollback tardío y proyección ausente, alterada o registro incompleto sin cifras", async t => {
  const a = await account(), data = one(), id = data.start.sessionId;
  const bytes = JSON.stringify(command(a, data));
  const db = ctx.db;
  t.mock.method(console, "error", () => undefined);
  ctx.db = failing(db, /UPDATE method_accounts SET receipt_count/);
  try { await send(a, "/closures", "POST", bytes, {}, 500); }
  finally { ctx.db = db; }
  for (const table of ["workout_sessions", "workout_sets", "method_sessions", "method_closures", "method_receipts"]) {
    assert.equal((await db.query("SELECT 1 FROM " + table + " WHERE user_id=$1", [a.id])).length, 0);
  }
  await send(a, "/closures", "POST", bytes);
  const incomplete = { sessionId: id, rev: 1, state: "incomplete", data: null };
  await db.query("UPDATE workout_sets SET weight_kg=10 WHERE user_id=$1", [a.id]);
  assert.deepEqual(await detail(a, id), incomplete);
  // Incluso una proyección internamente válida y con su propia huella correcta debe coincidir
  // con el cierre del método. No se puede reconstruir el contraste a partir del original.
  const different = projectV1(data)!;
  different.sets[0].weightKg = 10;
  await db.query("UPDATE workout_sessions SET content_hash=$2 WHERE user_id=$1", [a.id, contentHash(different)]);
  assert.deepEqual(await detail(a, id), incomplete);
  await db.query("DELETE FROM workout_sessions WHERE user_id=$1", [a.id]);
  assert.deepEqual(await detail(a, id), incomplete);
  const second = one();
  await post(a, "/closures", second);
  await db.query("DELETE FROM method_closures WHERE user_id=$1 AND session_id=$2", [a.id, second.start.sessionId]);
  assert.deepEqual(await detail(a, second.start.sessionId), { ...incomplete, sessionId: second.start.sessionId });
  assert.equal((await send(a, "/habit")).count, 0);
});

test("Legado · corregir la posición original sin rescribirla, misma baja y ningún reingreso por otra clave", async () => {
  const a = await account(), s = old();
  const first = await legacy(a, api.sessionsSave, { sessions: [s] });
  assert.equal(first.results[0].outcome, "created");
  assert.deepEqual((await legacy(a, api.sessionsList)).sessions, [s]);
  const read = await detail(a, s.id);
  assert.equal(read.data?.provenance, "legacy");
  assert.equal(read.data?.closure.positions[0].loadMode, "unknown");
  assert.equal((await post(a, "/closures", one(s.id), 0, 409)).code, "session_conflict");
  await post(a, "/sessions/" + s.id + "/corrections", correction(s.id, "v1:0"), 1);
  const updated = await detail(a, s.id);
  assert.equal(updated.data?.closure.positions[0].done?.weightKg, 62.5);
  assert.equal(updated.data?.closure.positions[0].done?.v1Index, 0);
  assert.equal((await legacy(a, api.sessionVoid, {}, s.id)).outcome, "voided");
  assert.equal((await legacy(a, api.sessionsSave, { sessions: [s] })).results[0].outcome, "existing");
  assert.deepEqual(await detail(a, s.id), { sessionId: s.id, rev: 3, state: "voided", data: null });
  assert.equal((await ctx.db.query("SELECT content_hash FROM workout_sessions WHERE user_id=$1", [a.id]))[0].content_hash, contentHash(s));
});

function draft(planId: string, version = 0): PlanDraft {
  return {
    planId, baseVersion: version, origin: "method", profileRev: 1, catalogVersion: CATALOG_VERSION,
    rulesVersion: RULES_VERSION, reasons: [], timeBudget: profile.timeBudget,
    days: [{ dayId: "a", name: "Día A", slots: [slot(1), slot(2, "remo_con_barra", 40), slot(3, "curl_barra", 10)] }],
  };
}

async function initialPlan(a: Account, id: string, pointerRev = 0): Promise<PlanVersion> {
  const path = "/plans/" + id;
  await put(a, path + "/draft", draft(id));
  await post(a, path + "/versions", { action: "accept", baseVersion: 0, draftRev: 1 }, pointerRev);
  const current = await send(a, "/plans/current");
  assert.equal(current.rev, pointerRev + 1);
  return current.data;
}

test("RC-20/T-06 · versiones, decisiones por destino, rechazo íntegro y edición concurrente", async () => {
  const a = await account();
  await put(a, "/profile", profile);
  for (const [mode, accept] of Object.entries<string[]>({
    both: ["s2", "s4"], all: ["s4", "time", "s2"], arms: ["s4"], row: ["s2"], none: [],
    changed: ["time", "s2", "s4"], absent: ["s2", "s4"], nulled: ["s2", "s4"],
  })) {
    const path = "/plans/" + mode;
    const base = await initialPlan(a, mode, (await send(a, "/plans/current")).rev);
    const proposed = draft(mode, 1);
    proposed.days = [{ ...proposed.days[0], slots: [
      slot(4, "curl_barra", 10), slot(3, "curl_barra", 10), slot(2, "remo_mancuerna", 40), slot(1),
    ] }];
    proposed.timeBudget = { declaredMinutes: 50, changingRoomMinutes: 15 };
    if (mode === "absent") delete proposed.timeBudget;
    if (mode === "nulled") proposed.timeBudget = null;
    for (const rev of [1, 2, 3]) await put(a, path + "/draft", proposed, rev);
    const review = buildPlanReview(base, proposed, 4, "p-" + mode);
    const proposal = { ...review.proposal, changes: [...review.proposal.changes].reverse() };
    assert.equal(proposal.changes.length, proposed.timeBudget ? 3 : 2);
    const proposalPath = path + "/proposals/" + proposal.proposalId;
    await post(a, path + "/proposals", { ...proposal, draftRev: undefined }, 0, 400);
    await post(a, path + "/proposals", { ...proposal, draftRev: 3 }, 0, 409);
    const tampered = structuredClone(proposal);
    tampered.changes[0].changeId = "inventado";
    await post(a, path + "/proposals", tampered, 0, 409);
    await post(a, path + "/proposals", proposal);
    assert.deepEqual((await send(a, proposalPath)).data, review.proposal);
    const decisions = proposal.changes.map(({ changeId }) => {
      const change = review.changes[changeId];
      const target = change.kind === "time" ? "time" : change.kind === "slots" ? change.after[0].slotId : "unexpected";
      assert.notEqual(target, "unexpected");
      return { changeId, decision: accept.includes(target) ? "accepted" : "rejected" };
    });
    const data = { proposalId: proposal.proposalId, base: base.plan, decisions };
    const prior = await send(a, "/plans/current");
    await post(a, path + "/decisions", { ...data, decisions: [{ changeId: "ajeno", decision: "accepted" }] }, 1, 409);
    if (mode === "changed") {
      const other = { ...proposed, timeBudget: { declaredMinutes: 90, changingRoomMinutes: 15 } };
      await put(a, path + "/draft", other, 4);
      const before = await planCut(a);
      const n = await receipts(a);
      assert.equal((await post(a, path + "/decisions", data, 1, 409)).code, "revision_conflict");
      assert.deepEqual(await send(a, proposalPath), { rev: 1, data: review.proposal });
      const latestDraft = await send(a, path + "/draft");
      const current = await send(a, "/plans/current");
      assert.deepEqual(latestDraft, { rev: 5, data: other });
      assert.deepEqual(current, prior);
      await send(a, path + "/versions/2", "GET", undefined, {}, 404);
      assert.equal(await receipts(a), n);
      assert.deepEqual(await planCut(a), before);
      // Decisión nueva sobre la revisión leída. La propuesta anterior permanece intacta.
      const fresh = buildPlanReview(current.data, latestDraft.data, latestDraft.rev, "nueva").proposal;
      await post(a, path + "/proposals", fresh);
      await post(a, path + "/decisions", {
        proposalId: fresh.proposalId, base: fresh.base,
        decisions: fresh.changes.map(({ changeId }) => ({ changeId, decision: "accepted" })),
      }, 1);
      const revised = await send(a, "/plans/current");
      assert.equal(revised.rev, current.rev + 1);
      assert.deepEqual(revised.data.timeBudget, other.timeBudget);
      assert.deepEqual(await send(a, proposalPath), { rev: 1, data: review.proposal });
      continue;
    }
    const result = await post(a, path + "/decisions", data, 1);
    assert.equal(result.receipt.appliedRev, 2);
    const current = await send(a, "/plans/current");
    const final = await send(a, proposalPath);
    assert.equal(final.rev, 2);
    assert.deepEqual(final.data.changes.map((c: { changeId: string; decision: string }) =>
      ({ changeId: c.changeId, decision: c.decision })).reverse(), decisions);
    if (!accept.length) {
      assert.deepEqual(current, prior);
      await send(a, path + "/versions/2", "GET", undefined, {}, 404);
    } else {
      assert.equal(current.rev, prior.rev + 1);
      const v: PlanVersion = current.data;
      assert.deepEqual(current.occurrences.map((o: Occurrence) => o.occurrenceId),
        prior.occurrences.map((o: Occurrence) => o.occurrenceId));
      assert.ok(current.occurrences.every((o: Occurrence) => o.plan.version === 2));
      assert.deepEqual(v.plan, { planId: mode, version: 2 });
      assert.equal(v.parentVersion, 1);
      assert.deepEqual(v.timeBudget, { declaredMinutes: mode === "all" ? 50 : 60, changingRoomMinutes: 15 });
      assert.equal(usefulMinutes(v.timeBudget!), mode === "all" ? 35 : 45);
      assert.deepEqual(v.days[0].slots, [
        slot(1), slot(2, accept.includes("s2") ? "remo_mancuerna" : "remo_con_barra", 40),
        slot(3, "curl_barra", 10), ...(accept.includes("s4") ? [slot(4, "curl_barra", 10)] : []),
      ]);
      assert.deepEqual((await send(a, path + "/versions/2")).data, v);
    }
    assert.deepEqual((await send(a, path + "/versions/1")).data, base);
    assert.deepEqual((await send(a, "/profile")).data, profile);
  }
  const pointer = await send(a, "/plans/current");
  const restore = { action: "restore", baseVersion: 2, restoreVersion: 1 };
  await post(a, "/plans/nulled/versions", restore, pointer.rev - 1, 409);
  await post(a, "/plans/nulled/versions", restore, pointer.rev);
  const restored = await send(a, "/plans/current");
  assert.equal(restored.data.plan.version, 3);
  assert.equal(restored.data.parentVersion, 1);
  assert.deepEqual(restored.data.days, draft("nulled").days);
});

test("RC-14 · cita estable, dos navegadores y dos cuentas, plan editado y cierre desde la instantánea inicial", async () => {
  const [a, otherBrowser] = await browsers(), b = await account();
  await put(a, "/profile", profile);
  const base = await initialPlan(a, "plan");
  const agenda: Occurrence[] = (await send(a, "/plans/current")).occurrences;
  assert.ok(agenda.length >= 2);
  assert.deepEqual((await send(otherBrowser, "/plans/current")).occurrences, agenda);
  const [firstDate, repeat] = agenda;
  assert.notEqual(firstDate.occurrenceId, repeat.occurrenceId);
  assert.notEqual(firstDate.date, repeat.date);
  assert.deepEqual(firstDate.plan, base.plan);
  const scheduled = (plan: PlanVersion, occurrenceId: string, sessionId: string = randomUUID()) => {
    const draft = startSession({ sessionId, startedAt: start, plan, dayId: "a", occurrenceId });
    return closeSession(registerSet(draft, "s1", done, false), { closedAt });
  };
  const first = scheduled(base, firstDate.occurrenceId), second = scheduled(base, firstDate.occurrenceId);
  await post(a, "/closures", scheduled(base, "sin-cita"), 0, 404);
  const order = command(a, first);
  const race = await Promise.all([order, command(otherBrowser, second)].map((cmd, i) =>
    send(i ? otherBrowser : a, "/closures", "POST", JSON.stringify(cmd), {}, "occurrence_conflict")));
  assert.deepEqual(race.map(r => r.outcome ?? r.code).sort(), ["created", "occurrence_conflict"]);
  const [winner] = (await send(a, "/history")).items;
  assert.equal(winner.data.closure.mode, "partial");
  await post(b, "/closures", first, 0, 404);
  await put(b, "/profile", profile);
  await initialPlan(b, "plan");
  await post(b, "/closures", first, 0, 404);
  // Colisión sintética del ID opaco para comprobar que la restricción SQL incluye al titular.
  await ctx.db.query("UPDATE method_agenda SET occurrence_id=$2 WHERE user_id=$1 AND cycle=0", [b.id, firstDate.occurrenceId]);
  await post(b, "/closures", scheduled(base, firstDate.occurrenceId, winner.sessionId));
  const begun = startOccurrence(repeat, base, { sessionId: randomUUID(), startedAt: start });
  const pending = closeSession(registerSet(begun, "s1", done, false), { closedAt });
  const other = draft("plan", 1);
  other.days = [{ ...other.days[0], slots: [slot(1)] }];
  await put(a, "/plans/plan/draft", other, 1);
  await post(a, "/plans/plan/versions", { action: "accept", baseVersion: 1, draftRev: 2 }, 1);
  const { data: current, occurrences } = await send(a, "/plans/current");
  assert.deepEqual(occurrences.map((o: Occurrence) => o.occurrenceId), agenda.map(o => o.occurrenceId));
  assert.ok(occurrences.every((o: Occurrence) => o.plan.version === 2));
  assert.equal((await post(a, "/closures", scheduled(current, firstDate.occurrenceId), 0, 409)).code, "occurrence_conflict");
  assert.deepEqual(await byOccurrence(otherBrowser, firstDate.occurrenceId), winner);
  await post(a, "/closures", pending);
  const resumed = await detail(a, pending.start.sessionId);
  assert.deepEqual(resumed.data?.closure.start.origin, pending.start.origin);
  assert.equal((await post(a, "/closures", scheduled(current, repeat.occurrenceId), 0, 409)).code, "occurrence_conflict");
  await post(a, "/sessions/" + winner.sessionId + "/void", null, 1);
  const cut = await planCut(a);
  assert.equal((await post(a, "/closures", scheduled(current, firstDate.occurrenceId), 0, 409)).code, "occurrence_conflict");
  assert.deepEqual(await planCut(a), cut);
  assert.equal((await detail(b, winner.sessionId)).state, "completed");
  assert.equal((await detail(a, winner.sessionId)).state, "voided");
});

test("RC-16 · dos cierres pendientes, B antes que A y sesión C con descanso y edición intacta", async () => {
  const a = await account();
  const first = command(a, one()), second = command(a, empty());
  const receiptsById = new Map<string, number>();
  const pending = new Map([first, second].map(order => [order.opId, "uncertain"]));
  for (const order of [first, second]) {
    const reply = await send(a, "/closures", "POST", JSON.stringify(order));
    receiptsById.set(order.opId, reply.receipt.appliedRev);
  }
  let active = addPosition(addPosition(startSession({ sessionId: randomUUID(), startedAt: start }), slot(1)), slot(2));
  active = adjustPosition(registerSet(active, "s1", done, false), "s2", { weightKg: "62," });
  const held = structuredClone(active);
  assert.ok(active.rest);
  assert.equal(active.positions[1].adjustment?.weightKg, "62,");
  const count = await receipts(a);
  for (const order of [second, first]) {
    const answer = await send(a, "/closures/" + order.opId);
    assert.equal(answer.receipt.appliedRev, receiptsById.get(order.opId));
    assert.equal(answer.retryAllowed, false);
    pending.set(order.opId, "acknowledged");
    const read = await detail(a, answer.current.sessionId);
    assert.ok(read.rev >= Math.max(answer.receipt.appliedRev, answer.current.rev));
    assert.equal(read.state, "completed");
    pending.set(order.opId, "confirmed");
    if (order === second) assert.equal(pending.get(first.opId), "uncertain");
    assert.deepEqual(active, held);
  }
  assert.equal(await receipts(a), count);
  assert.equal(count, 2);
  assert.equal((await send(a, "/habit")).count, 1);
  assert.equal((await send(a, "/history")).items.length, 2);
  assert.throws(() => closeSession(active, { closedAt }), RangeError);
  assert.throws(() => closeSession(active, { closedAt, excludeEdits: ["s2"], confirm: ["s2"] }), RangeError);
  const partial = closeSession(active, { closedAt, excludeEdits: ["s2"] });
  assert.equal(partial.mode, "partial");
  assert.equal(partial.positions[1].done, null);
  assert.equal(partial.positions[0].done?.v1Index, 0);
  assert.deepEqual(active, held);
});

test("Registro por identificador, propuesta final, percepción diferenciada, omitidas, retiradas y segundos sin v1", async () => {
  const a = await account();
  let draft = startSession({ sessionId: randomUUID(), startedAt: start });
  for (const i of [1, 2, 3, 4]) draft = addPosition(draft, slot(i));
  draft = registerSet(draft, "s1", done, true);
  assert.equal(draft.positions[0].done?.rir, null);
  assert.equal(draft.positions[0].done?.v1Index, null);
  draft = answerRir(draft, "s1", { answer: "at_least", rir: 4, answeredAt: done });
  draft = proposePosition(draft, "s2", { weightKg: 0, reps: 8, rir: 0, seconds: null });
  draft = setPositionState(setPositionState(draft, "s3", "skipped"), "s4", "removed");
  const confirm = reviewClosure(draft).pending.map(p => p.positionId);
  assert.deepEqual(confirm, ["s2"]);
  const closure = closeSession(draft, { closedAt, confirm });
  await post(a, "/closures", closure);
  const read = await detail(a, draft.start.sessionId);
  const rows = read.data!.closure.positions;
  assert.equal(rows[0].perceived?.answer, "at_least");
  assert.equal(rows[0].done?.rir, null);
  assert.equal(rows[1].done?.rirSource, "bulk_target");
  assert.equal(rows[1].perceived, null);
  assert.equal(rows[1].done?.weightKg, 0);
  assert.equal(rows[1].done?.rir, 0);
  assert.equal(rows[1].done?.v1Index, 1);
  assert.deepEqual(rows.slice(2).map(p => p.state), ["skipped", "removed"]);
  assert.equal(exerciseHistory([read])[0].bestEstimate, null);
  const id = randomUUID();
  let timed = startSession({ sessionId: id, startedAt: start });
  for (const i of [1, 2]) {
    timed = addPosition(timed, {
      ...slot(i, "plancha"), unit: "seconds", loadMode: "bodyweight",
      target: { weightKg: null, reps: null, seconds: 30, rir: null, restSec: null },
    });
    timed = registerSet(timed, "s" + i, done, false);
  }
  await post(a, "/closures", closeSession(timed, { closedAt }));
  const time = totals(await detail(a, id));
  assert.deepEqual([time.workSets, time.workSeconds, time.tonnageKg], [2, 60, null]);
  for (const sql of ["SELECT 1 FROM workout_sessions WHERE user_id=$1 AND id=$2",
    "SELECT 1 FROM workout_sets WHERE user_id=$1 AND session_id=$2"]) {
    assert.equal((await ctx.db.query(sql, [a.id, id])).length, 0);
  }
  assert.equal((await send(a, "/history?variantId=plancha")).items.length, 1);
  assert.equal((await send(a, "/history?variantId=press_banca")).items.length, 1);
  await post(a, "/sessions/" + id + "/corrections", { ...correction(id), changes: { reps: 5 } }, 1, 409);
  await post(a, "/sessions/" + id + "/corrections", { ...correction(id), changes: { seconds: 40 } }, 1);
  assert.equal(totals(await detail(a, id)).workSeconds, 70);
});

test("Hábito · día 24 solo confirmado, zona de inicio, una oferta, páginas y corte por titular y filtros", async () => {
  const a = await account(), b = await account();
  await put(a, "/profile", { ...profile, level: "beginner" });
  for (let d = 1; d <= 23; d++) {
    await post(a, "/closures", empty(randomUUID(), `2026-11-${String(d).padStart(2, "0")}T10:00:00Z`));
  }
  const before: SessionRead[] = (await send(a, "/history")).items;
  assert.equal(habit(before).count, 23);
  const item = command(a, one());
  const bytes = JSON.stringify(item);
  assert.equal((await send(a, "/operations/" + item.opId)).status, "absent");
  assert.equal((await send(a, "/habit")).count, 23);
  const ack = await send(a, "/closures", "POST", bytes);
  assert.equal("data" in ack, false);
  const confirmed = await detail(a, ack.receipt.resourceId);
  const preferences = (await send(a, "/profile")).data;
  const marker = (await send(a, "/habit")).rirInvitationOpId;
  assert.equal(marker, item.opId);
  // Condiciones de consumo, sin emitir avisos ni atribuir al servidor la preferencia del dispositivo.
  const eligible = (opId: string, enabled: boolean, alreadyOffered: boolean) =>
    opId === marker && enabled && preferences.level === "beginner" && offerRirPractice(before, confirmed, alreadyOffered);
  assert.equal(eligible(item.opId, false, false), false);
  assert.equal(eligible("otra", true, false), false);
  assert.equal(eligible(item.opId, true, false), true);
  assert.equal(eligible(item.opId, true, true), false);
  assert.equal((await send(a, "/closures", "POST", bytes)).outcome, "existing");
  const id = confirmed.sessionId;
  await post(a, "/sessions/" + id + "/corrections", correction(id), 1);
  assert.equal(offerRirPractice([...before, confirmed], await detail(a, id), false), false);
  const other = empty();
  await post(a, "/closures", other);
  assert.equal(offerRirPractice([...before, confirmed], await detail(a, other.start.sessionId), false), false);
  const late = startSession({ sessionId: randomUUID(), startedAt: "2026-12-01T23:30:00Z", startZone: "America/Lima" });
  await post(a, "/closures", closeSession(late, { closedAt: "2026-12-02T00:01:00Z", confirmEmpty: true }));
  assert.equal((await send(a, "/habit")).count, 24);
  assert.deepEqual(await send(a, "/habit?from=2026-12-01&to=2026-12-02"),
    { dates: ["2026-12-01"], count: 1, rirInvitationOpId: item.opId });
  const page = await send(a, "/history");
  assert.equal(page.items.length, PAGE_SIZE);
  assert.equal(page.items[0].sessionId, late.start.sessionId);
  const path = "/history?cursor=" + page.nextCursor;
  const last = await send(a, path);
  assert.equal(last.items.length, 1);
  assert.equal(last.nextCursor, null);
  assert.equal(new Set([...page.items, ...last.items].map(r => r.sessionId)).size, 26);
  assert.equal((await send(b, path, "GET", undefined, {}, 409)).code, "cursor_stale");
  assert.equal((await send(a, path + "&from=2026-11-01", "GET", undefined, {}, 409)).code, "cursor_stale");
  await legacy(a, api.sessionVoid, {}, id);
  assert.equal((await send(a, path, "GET", undefined, {}, 409)).code, "cursor_stale");
  await send(a, "/history?from=2026-12-02&to=2026-12-01", "GET", undefined, {}, 400);
  await send(a, "/history?sessionId=" + id + "&cursor=bad", "GET", undefined, {}, 400);
});

test("Perfil · releer tras conflicto y guardar una decisión nueva desde la sesión que perdió", async () => {
  const [a, b] = await browsers();
  await put(a, "/profile", profile);
  const prior = await send(b, "/profile");
  assert.equal(prior.rev, 1);
  const winner = { ...profile, level: "beginner" };
  await put(a, "/profile", winner, prior.rev);
  const stale = command(b, { ...prior.data, detail: "simple" }, prior.rev);
  const before = await planCut(a);
  const conflict = await send(b, "/profile", "PUT", JSON.stringify(stale), {}, 409);
  assert.equal(conflict.code, "revision_conflict");
  assert.equal(conflict.currentRev, 2);
  assert.equal((await send(b, "/operations/" + stale.opId)).status, "absent");
  const current = await send(b, "/profile");
  assert.deepEqual(current, { rev: 2, data: winner });
  assert.deepEqual(await planCut(a), before);
  const reviewed = command(b, { ...current.data, detail: "simple" }, current.rev);
  const saved = await send(b, "/profile", "PUT", JSON.stringify(reviewed));
  assert.notEqual(saved.receipt.opId, stale.opId);
  assert.equal(saved.receipt.appliedRev, 3);
  assert.deepEqual(await send(a, "/profile"), { rev: 3, data: { ...winner, detail: "simple" } });
  assert.equal(await receipts(a), 3);
});

test("Perfil, saltos de entrevista y referencias por variante con rev y vínculos privados", async () => {
  const a = await account(), b = await account();
  const answers = {
    level: { state: "answered", value: "beginner" }, goals: { state: "skipped" },
    time: { state: "answered", value: { declaredMinutes: 45, changingRoomMinutes: 0 } },
    schedule: { state: "unknown" }, references: { state: "answered", value: ["ref"] },
  };
  await put(a, "/references/ref", reference);
  await put(a, "/references/another", reference, 0, 400);
  await put(b, "/interview", { step: "done", answers }, 0, 404);
  await put(b, "/interview", { step: "references", answers: { references: { state: "invalidated", value: ["ref"] } } }, 0, 404);
  await send(b, "/references/ref", "GET", undefined, {}, 404);
  await put(a, "/interview", { step: "done", answers });
  await put(a, "/interview", { step: "level", answers }, 1);
  assert.deepEqual(await send(a, "/interview"), { rev: 2, data: { step: "level", answers } });
  await put(a, "/interview", { step: "level", answers: {} }, 1, 409);
  await put(a, "/references/other", { ...reference, referenceId: "other", variant: "remo_con_barra" });
  const result = await send(a, "/references");
  assert.equal(result.items.length, 2);
  assert.equal(result.nextCursor, null);
  const groups = exerciseHistory([], result.items);
  assert.equal(groups.length, 2);
  assert.ok(groups.every(g => g.testedMax?.variant === g.variant && g.series.length === 0));
  assert.equal((await send(a, "/habit")).count, 0);
  await send(a, "/references/ref", "DELETE", JSON.stringify(command(a, null, 1)));
  assert.deepEqual(await send(a, "/references/ref"), { rev: 2, data: null, deleted: true });
  assert.equal((await send(a, "/interview")).data.answers.references.state, "invalidated");
  assert.equal((await send(a, "/references")).items.length, 1);
});

test("Copia explícita · borrador sin activación, origen estable por clase, bajas sin valor ni resurrección", async () => {
  const a = await account(), b = await account();
  const source = { originId: randomUUID(), sourceId: randomUUID() };
  const upload = (owner: Account, data: unknown) => JSON.stringify(command(owner, data, 0, randomUUID(), source));
  const plan = { ...draft("copia"), origin: "manual", profileRev: null };
  await send(a, "/plans/copia/draft", "PUT", upload(a, plan));
  assert.deepEqual(await send(a, "/plans/current"), { rev: 0, data: null, occurrences: [], agenda: null });
  assert.deepEqual((await send(a, "/plans/copia/draft")).data, plan);
  await send(a, "/plans/otra/draft", "PUT", upload(a, { ...plan, planId: "otra" }), {}, 409);
  await send(a, "/references/ref", "PUT", upload(a, reference));
  const session = one();
  await send(a, "/closures", "POST", upload(a, session));
  await post(a, "/sessions/" + session.start.sessionId + "/void", null, 1);
  assert.equal((await send(a, "/closures", "POST", upload(a, one()), {}, 409)).code, "import_conflict");
  const imported = { ...measure, origin: "import" };
  const body = upload(a, imported);
  const result = await send(a, "/measures/m", "PUT", body);
  assert.deepEqual(Object.keys(result.receipt).sort(), ["appliedRev", "fingerprint", "kind", "opId", "resourceId"]);
  await send(b, "/measures/m", "PUT", upload(b, imported));
  await put(a, "/measures/m", { ...measure, value: 73 }, 1);
  const bytes = JSON.stringify(command(a, null, 2));
  await send(a, "/measures/m", "DELETE", bytes);
  assert.equal((await send(a, "/measures/m", "DELETE", bytes)).outcome, "existing");
  assert.equal((await send(a, "/measures/m", "PUT", body)).outcome, "existing");
  for (const id of ["m", "other"]) {
    const reply = await send(a, "/measures/" + id, "PUT", upload(a, { ...imported, measureId: id }), {}, 409);
    assert.equal(reply.code, "resource_deleted");
  }
  assert.equal((await put(a, "/measures/m", measure, 3, 409)).code, "resource_deleted");
  assert.deepEqual(await send(a, "/measures/m"), { rev: 3, data: null, deleted: true });
  assert.deepEqual(await send(a, "/measures"), { items: [], nextCursor: null });
  assert.equal((await send(b, "/measures/m")).rev, 1);
  assert.deepEqual(await ctx.db.query("SELECT rev,data IS NULL AS gone FROM method_documents WHERE user_id=$1 AND kind='measures'",
    [a.id]), [{ rev: 3, gone: true }]);
  assert.equal((await ctx.db.query("SELECT 1 FROM method_sources WHERE user_id=$1", [a.id])).length, 4);
  const reimport = await send(a, "/references/ref", "PUT", upload(a, reference), {}, 409);
  assert.equal(reimport.code, "import_conflict");
});

test("Medidas y referencias paginadas · fin, cursor por colección y corte tras baja", async () => {
  const a = await account();
  for (let i = 0; i <= PAGE_SIZE + 2; i++) {
    await put(a, "/measures/m" + i, { ...measure, measureId: "m" + i });
    await put(a, "/references/r" + i, { ...reference, referenceId: "r" + i });
  }
  for (const collection of ["measures", "references"]) {
    const key = collection === "measures" ? "measureId" : "referenceId";
    const removed = [1, 21].map(i => collection[0] + i);
    for (const id of removed) {
      const path = "/" + collection + "/" + id;
      const { rev } = await send(a, path);
      await send(a, path, "DELETE", JSON.stringify(command(a, null, rev)));
      assert.deepEqual(await send(a, path), { rev: rev + 1, data: null, deleted: true });
    }
    await send(a, "/" + collection + "/unknown", "GET", undefined, {}, 404);
    const page = await send(a, "/" + collection);
    const url = "/" + collection + "?cursor=" + page.nextCursor;
    assert.equal(page.items.length, PAGE_SIZE);
    const last = await send(a, url);
    assert.equal(last.items.length, 1);
    assert.equal(last.nextCursor, null);
    const ids = new Set([...page.items, ...last.items].map(item => item[key]));
    assert.equal(ids.size, PAGE_SIZE + 1);
    assert.ok(!ids.has(undefined) && removed.every(id => !ids.has(id)));
    assert.ok([...page.items, ...last.items].every(item => !("rev" in item) && !("data" in item)));
    await send(a, "/history?cursor=" + page.nextCursor, "GET", undefined, {}, 409);
    await send(a, "/" + collection + "/" + collection[0] + "0", "DELETE", JSON.stringify(command(a, null, 1)));
    assert.equal((await send(a, url, "GET", undefined, {}, 409)).code, "cursor_stale");
  }
});

test("Ámbito opaco · continuidad cambiada, hueco en recibos e incertidumbre bloquean una orden nueva", async () => {
  const a = await account();
  const original = command(a, profile), profileBytes = JSON.stringify(original);
  const later = command(a, one());
  await send(a, "/profile", "PUT", profileBytes);
  const path = "/operations/" + later.opId;
  assert.equal((await send(a, path)).retryAllowed, true);
  await ctx.db.query("UPDATE method_accounts SET dedup_scope=$2 WHERE user_id=$1", [a.id, randomUUID()]);
  assert.equal((await send(a, "/closures", "POST", JSON.stringify(later), {}, 409)).code, "dedup_unavailable");
  assert.equal((await send(a, "/profile", "PUT", profileBytes)).outcome, "existing");
  await ctx.db.query("UPDATE method_accounts SET dedup_scope=NULL WHERE user_id=$1", [a.id]);
  assert.equal((await send(a, path)).status, "unknown");
  assert.equal((await send(a, "/operations/" + original.opId)).status, "recorded");
  await ctx.db.query("UPDATE method_accounts SET dedup_scope=$2 WHERE user_id=$1", [a.id, a.scope]);
  await ctx.db.query("DELETE FROM method_receipts WHERE user_id=$1", [a.id]);
  assert.deepEqual(await send(a, path), {
    opId: later.opId, dedupScope: null, receipt: null, status: "unknown", retryAllowed: false,
  });
  assert.equal((await send(a, "/profile", "PUT", profileBytes, {}, 409)).code, "dedup_unavailable");
  assert.equal((await send(a, "/closures", "POST", JSON.stringify(later), {}, 409)).code, "dedup_unavailable");
  assert.equal((await send(a, "/history")).items.length, 0);
  assert.equal((await send(a, "/profile")).rev, 1);
});

function full(slots: PlanSlot[]): SessionClosure {
  let d = startSession({ sessionId: randomUUID(), startedAt: start });
  for (const s of slots) d = addPosition(d, s);
  return closeSession(d, { closedAt, confirm: reviewClosure(d).pending.map(p => p.positionId) });
}

test("Topes de la sesión · 15/16 ejercicios y 20/21 series por variante en legado, cierre y borrador", async () => {
  const a = await account();
  const exercises = EXERCISES.slice(0, 15).map((e, i) => slot(i + 1, e.id));
  const sets = Array.from({ length: 20 }, (_, i) => slot(i + 1));
  for (const [label, slots, next] of [
    ["exercises", exercises, slot(16, EXERCISES[15].id)], ["sets", sets, slot(21)],
  ] as const) {
    const valid = full(slots);
    const id = valid.start.sessionId;
    await post(a, "/closures", valid);
    assert.equal(totals(await detail(a, id)).workSets, slots.length);
    const overflow = structuredClone(valid);
    overflow.start.sessionId = randomUUID();
    const extra = structuredClone(valid.positions[0]);
    extra.variant = next.variant;
    extra.ordinal = next.ordinal;
    extra.positionId = next.slotId;
    extra.done!.v1Index = slots.length;
    overflow.positions = [...overflow.positions, extra];
    await post(a, "/closures", overflow, 0, 400);
    const plan = { ...draft(label), origin: "manual", profileRev: null, days: [{ dayId: "a", name: "Día", slots }] };
    await put(a, "/plans/" + label + "/draft", plan);
    await put(a, "/plans/" + label + "/draft", { ...plan, days: [{ ...plan.days[0], slots: [...slots, next] }] }, 1, 400);
    const prior = old();
    prior.plan = [...new Set(slots.map(s => s.variant))].map(exerciseId =>
      ({ ...prior.plan[0], exerciseId, target: { ...prior.plan[0].target, sets: label === "sets" ? 20 : 1 } }));
    prior.sets = slots.map(s => ({ ...prior.sets[0], exerciseId: s.variant }));
    await legacy(a, api.sessionsSave, { sessions: [prior] });
    const beyond = { ...prior, id: randomUUID(), sets: [...prior.sets, { ...prior.sets[0], exerciseId: next.variant }] };
    if (label === "exercises") beyond.plan = [...prior.plan, { ...prior.plan[0], exerciseId: next.variant }];
    await legacy(a, api.sessionsSave, { sessions: [beyond] }, undefined, 400);
  }
  assert.equal((await send(a, "/history")).items.length, 4);
});

test("Una cabecera por origen · 20/21 por lote, 50/51 semanales y 5000/5001 por cuenta contando bajas", async () => {
  const a = await account();
  const sessions = Array.from({ length: 48 }, () => old());
  await legacy(a, api.sessionsSave, { sessions: sessions.slice(0, 21) }, undefined, 400);
  for (const batch of [sessions.slice(0, 20), sessions.slice(20, 40), sessions.slice(40)]) {
    await legacy(a, api.sessionsSave, { sessions: batch });
  }
  await legacy(a, api.sessionVoid, {}, sessions[0].id);
  const c = one(), bytes = JSON.stringify(command(a, c));
  const results = await Promise.all([send(a, "/closures", "POST", bytes), send(a, "/closures", "POST", bytes)]);
  assert.deepEqual(results.map(r => r.outcome).sort(), ["created", "existing"]);
  await post(a, "/closures", empty());
  assert.equal((await post(a, "/closures", empty(), 0, 409)).code, "sessions_limit");
  assert.equal((await legacy(a, api.sessionsSave, { sessions: [old()] }, undefined, 409)).code, "sessions_limit");
  const count = async () => (await ctx.db.query("SELECT count(*)::int AS n FROM method_sessions WHERE user_id=$1", [a.id]))[0].n;
  assert.equal(await count(), 50);
  await ctx.db.query(`INSERT INTO workout_sessions (user_id,id,week_monday,started_at,completed_at,status,plan_json,content_hash,created_at,updated_at)
    SELECT $1,gen_random_uuid()::text,to_char(t,'YYYY-MM-DD'),t,t,'voided','[]'::jsonb,'sintético',now(),now()
    FROM (SELECT timestamptz '2000-01-03 10:00:00+00' + ((n-1)/50)*interval '7 days' AS t
      FROM generate_series(1,4949) n) seed`, [a.id]);
  assert.equal(await count(), 4999);
  await post(a, "/closures", empty(randomUUID(), "2026-11-24T10:00:00Z"));
  assert.equal(await count(), 5000);
  assert.equal((await post(a, "/closures", empty(randomUUID(), "2026-11-24T10:00:00Z"), 0, 409)).code, "sessions_limit");
  const elsewhere = old();
  elsewhere.weekMonday = "2026-11-23";
  elsewhere.startedAt = "2026-11-24T10:00:00Z";
  elsewhere.completedAt = "2026-11-24T10:02:00Z";
  elsewhere.sets[0].completedAt = "2026-11-24T10:01:00Z";
  assert.equal((await legacy(a, api.sessionsSave, { sessions: [elsewhere] }, undefined, 409)).code, "sessions_limit");
  await post(a, "/sessions/" + c.start.sessionId + "/corrections", correction(c.start.sessionId), 1);
  assert.equal((await send(a, "/closures", "POST", bytes)).outcome, "existing");
  assert.equal((await legacy(a, api.sessionsSave, { sessions: [sessions[0]] })).results[0].outcome, "existing");
  assert.equal(await count(), 5000);
  assert.equal(totals(await detail(a, c.start.sessionId)).tonnageKg, 625);
});

test("Revalidar la sesión tras leer el cuerpo y esperar el bloqueo de la cuenta", async () => {
  const a = await account();
  const prior = ctx.db;
  const statements: string[] = [];
  ctx.db = {
    mode: prior.mode, query: (sql, args) => prior.query(sql, args),
    transaction: async run => {
      // La baja se confirma entre la autenticación inicial y el comienzo de esta orden.
      await prior.query("DELETE FROM user_sessions WHERE user_id = $1", [a.id]);
      return prior.transaction(tx => run({
        ...tx, query: (sql, args) => { statements.push(sql); return tx.query(sql, args); },
      }));
    },
  };
  try { await post(a, "/closures", one(), 0, 401); }
  finally { ctx.db = prior; }
  assert.match(statements[0], /FROM users WHERE id = \$1 .*FOR NO KEY UPDATE/);
  assert.match(statements[1], /FROM user_sessions WHERE user_id = \$1 .*FOR SHARE/);
  assert.equal(await receipts(a), 0);
});

test("Comparar primero el recibo y no confundir destino, revisión o cuerpo con una repetición", async () => {
  const a = await account();
  const op = command(a, measure);
  const bytes = JSON.stringify(op);
  const result = await send(a, "/measures/m", "PUT", bytes);
  await put(a, "/measures/m", { ...measure, value: 74 }, 1);
  assert.deepEqual(await send(a, "/measures/m", "PUT", bytes), { ...result, outcome: "existing" });
  for (const [path, body] of [
    ["/measures/other", bytes], ["/measures/m", JSON.stringify({ ...op, baseRev: 2 })],
    ["/measures/m", JSON.stringify({ ...op, data: { ...measure, value: 75 } })],
  ]) {
    assert.equal((await send(a, path, "PUT", body, {}, 409)).code, "operation_conflict");
  }
  assert.equal((await put(a, "/measures/m", measure, 1, 409)).code, "revision_conflict");
  assert.equal(await receipts(a), 2);
  assert.equal((await send(a, "/measures/m")).rev, 2);
});

test("Dependencias de cambio y base desplazada entre propuesta y decisión sin efectos parciales", async () => {
  const a = await account();
  await put(a, "/profile", profile);
  const base = await initialPlan(a, "p");
  const proposed = draft("p", 1);
  proposed.days = [{ ...proposed.days[0], slots: [
    { ...slot(2, "remo_con_barra", 40), ordinal: 1 }, { ...slot(1), ordinal: 2 },
    slot(3, "curl_barra", 10), slot(4, "curl_barra", 10),
  ] }];
  await put(a, "/plans/p/draft", proposed, 1);
  const review = buildPlanReview(base, proposed, 2, "change");
  const order = Object.values(review.changes).find(c => c.kind === "order");
  assert.ok(order?.dependsOn.length);
  await post(a, "/plans/p/proposals", review.proposal);
  const choices = { proposalId: "change", base: base.plan, decisions: [{ changeId: order.changeId, decision: "accepted" }] };
  const n = await receipts(a);
  assert.equal((await post(a, "/plans/p/decisions", choices, 1, 409)).code, "revision_conflict");
  assert.equal(await receipts(a), n);
  assert.deepEqual((await send(a, "/plans/current")).data, base);
  await post(a, "/plans/p/versions", { action: "accept", baseVersion: 1, draftRev: 2 }, 1);
  const current = await send(a, "/plans/current");
  assert.equal((await post(a, "/plans/p/decisions", {
    ...choices, decisions: review.proposal.changes.map(c => ({ changeId: c.changeId, decision: "accepted" })),
  }, 1, 409)).code, "revision_conflict");
  assert.deepEqual(await send(a, "/plans/current"), current);
  assert.equal((await send(a, "/plans/p/proposals/change")).rev, 1);
  assert.equal(await receipts(a), n + 1);
});

test("Sustitución · la variante prevista y las 14 restantes ocupan 15 plazas. La siguiente se rechaza", async () => {
  const a = await account();
  const slots = EXERCISES.slice(0, 14).map((e, i) => slot(i + 1, e.id));
  const plan: PlanDraft = { ...draft("limit"), origin: "manual", profileRev: null, days: [{ dayId: "a", name: "Día", slots }] };
  await put(a, "/plans/limit/draft", plan);
  await post(a, "/plans/limit/versions", { action: "accept", baseVersion: 0, draftRev: 1 });
  const { data: current, occurrences } = await send(a, "/plans/current");
  let d = startSession({ sessionId: randomUUID(), startedAt: start, plan: current, dayId: "a", occurrenceId: occurrences[0].occurrenceId });
  const { variant, target, unit, loadMode } = slot(1, EXERCISES[14].id);
  d = substitutePosition(d, "s1", { variant, target, unit, loadMode });
  const closure = closeSession(registerSet(d, "s1", done, false), { closedAt });
  await post(a, "/closures", closure);
  assert.equal(totals(await detail(a, closure.start.sessionId)).compliance?.planned, 14);
  assert.throws(() => addPosition(d, slot(15, EXERCISES[15].id)), RangeError);
  const extra = structuredClone(closure.positions[1]);
  Object.assign(extra, { origin: "extra", positionId: "extra", slotId: null, plannedVariant: null, ordinal: 15, variant: EXERCISES[15].id });
  await post(a, "/closures", { ...closure, start: { ...closure.start, sessionId: randomUUID() }, positions: [...closure.positions, extra] }, 0, 400);
});

test("Día 24 · dos cierres concurrentes y un único opId incluso tras perder el acuse, anular y volver a cruzar", async t => {
  const a = await account();
  const prior = priorDays(23);
  await legacy(a, api.sessionsSave, { sessions: prior.slice(0, 20) });
  await legacy(a, api.sessionsSave, { sessions: prior.slice(20) });
  const db = ctx.db;
  const markers = () => db.query("SELECT op_id FROM method_milestones WHERE user_id=$1", [a.id]);
  assert.equal((await send(a, "/habit")).count, 23);
  assert.deepEqual(await markers(), []);
  const orders = [command(a, one()), command(a, one())];
  t.mock.method(console, "error", () => undefined);
  ctx.db = failing(db, /UPDATE method_accounts SET receipt_count/);
  try { await send(a, "/closures", "POST", JSON.stringify(orders[0]), {}, 500); }
  finally { ctx.db = db; }
  assert.deepEqual(await markers(), []);
  assert.equal(await receipts(a), 0);
  assert.equal((await send(a, "/habit")).count, 23);
  await Promise.all(orders.map(order => send(a, "/closures", "POST", JSON.stringify(order))));
  const initial = await send(a, "/habit");
  assert.equal(initial.count, 24);
  const winner = orders.find(item => item.opId === initial.rirInvitationOpId);
  assert.ok(winner);
  const marker = [{ op_id: winner.opId }];
  assert.deepEqual(await markers(), marker);
  assert.equal((await send(a, "/closures/" + winner.opId)).current.sessionId, winner.data.start.sessionId);
  assert.equal((await send(a, "/closures", "POST", JSON.stringify(winner))).outcome, "existing");
  assert.equal((await send(a, "/habit?to=2026-11-10")).rirInvitationOpId, winner.opId);
  await put(a, "/profile", { ...profile, level: "beginner" });
  await post(a, "/sessions/" + winner.data.start.sessionId + "/corrections", correction(winner.data.start.sessionId), 1);
  for (const order of orders) {
    await post(a, "/sessions/" + order.data.start.sessionId + "/void", null, order === winner ? 2 : 1);
  }
  const after = await send(a, "/habit");
  assert.equal(after.count, 23);
  assert.equal(after.rirInvitationOpId, winner.opId);
  await post(a, "/closures", empty());
  assert.deepEqual(await send(a, "/habit"), initial);
  await db.query("UPDATE method_policy SET enabled=FALSE");
  try {
    assert.deepEqual(await send(a, "/habit"), initial);
    assert.deepEqual(await markers(), marker);
    assert.equal((await send(a, "/closures/" + winner.opId)).current.state, "voided");
  } finally { await db.query("UPDATE method_policy SET enabled=TRUE"); }
});

test("Día 24 por importación de método o de legado · resuelto sin invitación retrospectiva", async () => {
  for (const method of [true, false]) {
    const a = await account();
    const rows = priorDays(method ? 23 : 24);
    await legacy(a, api.sessionsSave, { sessions: rows.slice(0, 20) });
    await legacy(a, api.sessionsSave, { sessions: rows.slice(20) });
    if (method) {
      const imported = command(a, one(), 0, randomUUID(), { originId: randomUUID(), sourceId: randomUUID() });
      await send(a, "/closures", "POST", JSON.stringify(imported));
    }
    const before = await send(a, "/habit");
    assert.equal(before.count, 24);
    assert.equal(before.rirInvitationOpId, null);
    assert.deepEqual(await ctx.db.query("SELECT op_id FROM method_milestones WHERE user_id=$1", [a.id]), [{ op_id: null }]);
    await legacy(a, api.sessionVoid, {}, rows[0].id);
    assert.equal((await send(a, "/habit")).count, 23);
    await post(a, "/closures", empty(randomUUID(), "2026-12-10T09:00:00Z"));
    const after = await send(a, "/habit");
    assert.equal(after.count, 24);
    assert.equal(after.rirInvitationOpId, null);
  }
});

test("Agenda · reordenar, cambiar fecha, sustituir un día, restaurar y copiar en otra rutina", async t => {
  const a = await account();
  const base = draft("agenda");
  const days = [base.days[0], { dayId: "b", name: "Día B", slots: [slot(5, "curl_barra", 10)] }];
  base.days = days;
  const schedules = (weekdays: number[]) =>
    ({ step: "done", answers: { schedule: { state: "answered", value: { kind: "fixed_days", weekdays } } } });
  await put(a, "/interview", schedules([1, 4]));
  await put(a, "/profile", profile);
  await put(a, "/plans/agenda/draft", base);
  const versions = "/plans/agenda/versions";
  const accept = (draftRev: number) => ({ action: "accept", baseVersion: draftRev - 1, draftRev });
  const db = ctx.db;
  t.mock.method(console, "error", () => undefined);
  ctx.db = failing(db, /INSERT INTO method_current/, new RangeError("Fallo de persistencia inducido"));
  try { assert.equal((await post(a, versions, accept(1), 0, 500)).code, "internal"); }
  finally { ctx.db = db; }
  for (const table of ["method_versions", "method_blocks", "method_agenda", "method_occurrences", "method_current"]) {
    assert.equal((await db.query("SELECT 1 FROM " + table + " WHERE user_id=$1", [a.id])).length, 0);
  }
  await post(a, versions, accept(1));
  const read = async (): Promise<Occurrence[]> => (await send(a, "/plans/current")).occurrences;
  const prior = await read();
  const ids = (list: Occurrence[], dayId: string) => list.filter(o => o.dayId === dayId).map(o => o.occurrenceId);
  assert.ok(ids(prior, "a").length >= 2 && ids(prior, "b").length >= 2);
  assert.equal(new Set(prior.map(o => o.occurrenceId)).size, prior.length);
  const reordered = { ...base, baseVersion: 1, days: [...days].reverse() };
  await put(a, "/interview", schedules([2, 5]), 1);
  await put(a, "/plans/agenda/draft", reordered, 1);
  await post(a, versions, accept(2), 1);
  const next = await read();
  for (const dayId of ["a", "b"]) {
    assert.deepEqual(ids(next, dayId), ids(prior, dayId));
    assert.notEqual(next.find(o => o.dayId === dayId)?.date, prior.find(o => o.dayId === dayId)?.date);
  }
  const replaced = { ...base, baseVersion: 2, days: [days[0], { ...days[1], dayId: "c" }] };
  await put(a, "/plans/agenda/draft", replaced, 2);
  await post(a, versions, accept(3), 2);
  const changed = await read();
  assert.deepEqual(ids(changed, "a"), ids(prior, "a"));
  assert.equal(ids(changed, "b").length, 0);
  assert.ok(ids(changed, "c").every(id => !ids(prior, "b").includes(id)));
  await post(a, versions, { action: "restore", baseVersion: 3, restoreVersion: 1 }, 3);
  const restored = await read();
  assert.deepEqual(ids(restored, "b"), ids(prior, "b"));
  assert.ok(restored.every(o => o.plan.version === 4));
  await put(a, "/plans/independent/draft", { ...base, planId: "independent" });
  await post(a, "/plans/independent/versions", accept(1), 4);
  const copy = await read();
  assert.ok(copy.every(o => !prior.some(p => p.occurrenceId === o.occurrenceId)));
});

test("Agenda · editar en la segunda semana o al cabo de 28 días mantiene las citas del bloque", async () => {
  const a = await account();
  await put(a, "/profile", profile);
  await initialPlan(a, "period");
  const read = async (): Promise<Occurrence[]> => (await send(a, "/plans/current")).occurrences;
  const prior = await read();
  const clock = ctx.now;
  const accept = async (version: number, when: string) => {
    ctx.now = () => new Date(when);
    await put(a, "/plans/period/draft", draft("period", version), version);
    await post(a, "/plans/period/versions", { action: "accept", baseVersion: version, draftRev: version + 1 }, version);
    return read();
  };
  try {
    const next = await accept(1, "2027-01-05T12:00:00Z");
    assert.deepEqual(next.map(o => [o.date, o.occurrenceId]), prior.map(o => [o.date, o.occurrenceId]));
    const other = await accept(2, "2027-01-26T12:00:00Z");
    assert.deepEqual(other.map(o => [o.date, o.occurrenceId]), prior.map(o => [o.date, o.occurrenceId]));
  } finally { ctx.now = clock; }
});

async function planCut(a: Account) {
  const sums: Record<string, string> = {};
  for (const table of ["method_versions", "method_current", "method_blocks", "method_agenda", "method_occurrences", "method_proposals",
    "method_receipts", "method_documents", "method_accounts", "method_milestones", "method_sessions"]) {
    const rows = await ctx.db.query(`SELECT to_jsonb(t) AS row FROM ${table} t WHERE user_id = $1 ORDER BY to_jsonb(t)`, [a.id]);
    sums[table] = createHash("sha256").update(JSON.stringify(rows)).digest("hex");
  }
  return sums;
}

test("Aceptación · exclusiones, tiempo insuficiente y borrador ajeno al plan nunca crean versión o agenda", async () => {
  const a = await account();
  await put(a, "/profile", profile);
  const plan = draft("verified");
  const path = "/plans/verified";
  const accept = (draftRev: number) => ({ action: "accept", baseVersion: 0, draftRev });
  await put(a, path + "/draft", plan);
  await put(a, "/interview", { step: "done", answers: { avoid: { state: "answered", value: ["press_banca"] } } });
  let before = await planCut(a);
  await post(a, path + "/versions", accept(1), 0, 400);
  assert.deepEqual(await planCut(a), before);
  await put(a, "/interview", { step: "done", answers: { avoid: { state: "skipped" } } }, 1);
  await put(a, path + "/draft", { ...plan, timeBudget: { declaredMinutes: 15, changingRoomMinutes: 15 } }, 1);
  before = await planCut(a);
  await post(a, path + "/versions", accept(2), 0, 400);
  await put(a, "/plans/another/draft", plan, 0, 400);
  assert.equal((await post(a, "/plans/another/versions", accept(2), 0, 409)).code, "revision_conflict");
  assert.deepEqual(await planCut(a), before);
  await put(a, path + "/draft", plan, 2);
  await post(a, path + "/versions", accept(3));
  const inherited = { ...draft("verified", 1), timeBudget: null };
  await put(a, path + "/draft", inherited, 3);
  await post(a, path + "/versions", { action: "accept", draftRev: 4, baseVersion: 1 }, 1);
  const current = await send(a, "/plans/current");
  assert.deepEqual(current.data.timeBudget, profile.timeBudget);
  assert.equal(usefulMinutes(current.data.timeBudget), 45);
});

test("Puntero compartido · solo una aceptación gana la carrera y su acuse no vuelve a materializar la agenda", async () => {
  const a = await account();
  await put(a, "/profile", profile);
  const plans = ["alpha", "beta"];
  const bytes = plans.map(() => JSON.stringify(command(a, { action: "accept", baseVersion: 0, draftRev: 1 })));
  for (const id of plans) await put(a, "/plans/" + id + "/draft", draft(id));
  const priorReceipts = await receipts(a);
  assert.equal(priorReceipts, 3);
  const create = (i: number, status: number) => send(a, "/plans/" + plans[i] + "/versions", "POST", bytes[i], {}, status);
  const attempts = await Promise.allSettled([create(0, 200), create(1, 200)]);
  const winner = attempts.findIndex(r => r.status === "fulfilled");
  assert.equal(attempts.filter(r => r.status === "fulfilled").length, 1);
  const failure = attempts[1 - winner];
  assert.ok(failure.status === "rejected" && String(failure.reason).includes("revision_conflict"));
  const current = await send(a, "/plans/current");
  assert.equal(current.rev, 1);
  assert.equal(current.data.plan.planId, plans[winner]);
  assert.ok(current.occurrences.every((o: Occurrence) => o.plan.planId === plans[winner]));
  assert.equal(await receipts(a), priorReceipts + 1);
  const cut = await planCut(a);
  assert.equal((await create(winner, 200)).outcome, "existing");
  assert.equal((await create(1 - winner, 409)).code, "revision_conflict");
  assert.deepEqual(await planCut(a), cut);
  await send(a, "/plans/" + plans[1 - winner] + "/versions/1", "GET", undefined, {}, 404);
});

test("Propuesta alterada, decisión cruzada y fallo tardío conservan versiones, agenda, puntero y recibos", async t => {
  const a = await account();
  await put(a, "/profile", profile);
  const base = await initialPlan(a, "checks");
  const draft2 = { ...draft("checks", 1), timeBudget: { declaredMinutes: 50, changingRoomMinutes: 15 } };
  await put(a, "/plans/checks/draft", draft2, 1);
  const { proposal } = buildPlanReview(base, draft2, 2, "p");
  const tampered = structuredClone(proposal);
  tampered.changes[0].summary = "Descripción sustituida";
  const before = await planCut(a);
  assert.equal((await post(a, "/plans/checks/proposals", tampered, 0, 409)).code, "revision_conflict");
  await post(a, "/plans/other/proposals", proposal, 0, 400);
  assert.deepEqual(await planCut(a), before);
  await post(a, "/plans/checks/proposals", proposal);
  const decisions = {
    proposalId: proposal.proposalId, base: base.plan,
    decisions: proposal.changes.map(c => ({ changeId: c.changeId, decision: "accepted" })),
  };
  const path = "/plans/checks/decisions";
  const confirmed = await planCut(a);
  await post(a, "/plans/other/decisions", decisions, 1, 404);
  await post(a, path, decisions, 2, 409);
  const db = ctx.db;
  const bytes = JSON.stringify(command(a, decisions, 1));
  t.mock.method(console, "error", () => undefined);
  ctx.db = failing(db, /INSERT INTO method_receipts/);
  try { await send(a, path, "POST", bytes, {}, 500); }
  finally { ctx.db = db; }
  assert.deepEqual(await planCut(a), confirmed);
  const result = await send(a, path, "POST", bytes);
  const after = await planCut(a);
  assert.deepEqual(await send(a, path, "POST", bytes), { ...result, outcome: "existing" });
  assert.deepEqual(await planCut(a), after);
  assert.equal((await send(a, "/plans/current")).data.plan.version, 2);
});

test("Una cuenta activada no recibe un historial antiguo parcial o alterado", async () => {
  const a = await account();
  const first = old(), other = old();
  await legacy(a, api.sessionsSave, { sessions: [first, other] });
  await ctx.db.query("UPDATE workout_sets SET weight_kg=10 WHERE user_id=$1 AND session_id=$2", [a.id, first.id]);
  assert.equal((await legacy(a, api.sessionsList, undefined, undefined, 409)).code, "client_outdated");
  assert.equal((await legacy(a, api.sessionsMarks, undefined, undefined, 409)).code, "client_outdated");
  assert.equal((await detail(a, first.id)).state, "incomplete");
  assert.equal((await detail(a, other.id)).state, "completed");
});

// Corte real de 003 en memoria. Sus versiones no acreditaban ni día fijo ni frecuencia.
async function previousAgenda(db: SqlExecutor) {
  await schemaThrough(db, 3);
  await db.query("UPDATE method_policy SET enabled = TRUE");
  const [a, b] = await browsers();
  await put(a, "/profile", profile);
  for (const n of [0, 1]) {
    const version = acceptDraft(draft("old", n), n, n ? now : start);
    assert.ok(version);
    await db.query("INSERT INTO method_versions VALUES ($1,'old',$2,$3::jsonb)", [a.id, n + 1, JSON.stringify(version)]);
    await db.query(`INSERT INTO method_agenda(user_id,plan_id,day_id,cycle)
      SELECT $1,'old','a',i FROM generate_series($2::int,$2::int+3) i`, [a.id, n * 4]);
    await db.query(`INSERT INTO method_occurrences SELECT $1,'old',$2,'a',i,'2026-12-02'::date + i * 7
      FROM generate_series($3::int,$3::int+3) i`, [a.id, n + 1, n * 4]);
  }
  await db.query("INSERT INTO method_current VALUES ($1,2,'old',2)", [a.id]);
  return [a, b];
}

test("004 · dos bloques previos intactos al migrar, releer dos veces y editar el segundo", async () => {
  const priorDb = ctx.db;
  const db = await createPgliteExecutor();
  ctx.db = db;
  try {
    const [a] = await previousAgenda(db);
    const prior = () => db.query<{ version: number; occurrence_id: string; date: string }>(
      `SELECT version,occurrence_id,scheduled_on::text AS date FROM method_occurrences JOIN method_agenda
       USING(user_id,plan_id,day_id,cycle) WHERE version <= 2 ORDER BY cycle`);
    const snapshot = await prior();
    await assert.rejects(ensureSchema(failing(db, /INSERT INTO method_blocks/)), /inducido/);
    assert.deepEqual(await prior(), snapshot);
    assert.deepEqual(await db.query("SELECT to_regclass('method_blocks') AS blocks, to_regclass('method_occupied_idx') AS occupied"),
      [{ blocks: null, occupied: null }]);
    for (let i = 0; i < 2; i++) {
      await ensureSchema(db);
      assert.deepEqual(await prior(), snapshot);
      assert.deepEqual(await db.query("SELECT first_cycle,anchor_date::text AS anchor FROM method_blocks ORDER BY first_cycle"),
        [{ first_cycle: 0, anchor: "2026-11-30" }, { first_cycle: 4, anchor: "2026-12-28" }]);
      const current = await send(a, "/plans/current");
      assert.deepEqual(current.occurrences.map((o: Occurrence) => [o.occurrenceId, o.date]),
        snapshot.slice(4).map(row => [row.occurrence_id, row.date]));
      assert.equal(current.agenda.anchorDate, "2026-12-28");
    }
    await put(a, "/plans/old/draft", draft("old", 2));
    await post(a, "/plans/old/versions", { action: "accept", baseVersion: 2, draftRev: 1 }, 2);
    const edited = await send(a, "/plans/current");
    assert.equal(edited.agenda.anchorDate, "2026-12-28");
    assert.deepEqual(edited.occurrences.map((o: Occurrence) => o.occurrenceId), snapshot.slice(4).map(r => r.occurrence_id));
    assert.deepEqual(await prior(), snapshot);
  } finally { ctx.db = priorDb; await db.close?.(); }
});

test("004 · dos ocupaciones previas de una cita detienen la actualización sin perder hechos", async () => {
  const priorDb = ctx.db;
  const db = await createPgliteExecutor();
  ctx.db = db;
  try {
    const [a] = await previousAgenda(db);
    for (const status of ["voided", "completed"]) {
      await db.query(`INSERT INTO method_sessions
        (user_id,id,week_monday,started_at,completed_at,method_origin,occurrence_id,habit_date,status)
        SELECT user_id,$2,'2026-11-30',$3,$4,true,occurrence_id,'2026-12-01',$5 FROM method_agenda
        WHERE user_id=$1 AND cycle=0`, [a.id, randomUUID(), start, closedAt, status]);
    }
    const facts = () => db.query("SELECT id,occurrence_id,status FROM method_sessions ORDER BY id");
    const prior = await facts();
    assert.equal(prior.length, 2);
    await assert.rejects(ensureSchema(db), { code: "23505" });
    assert.deepEqual(await facts(), prior);
    assert.deepEqual(await db.query("SELECT to_regclass('method_blocks') AS blocks"), [{ blocks: null }]);
    assert.equal((await db.query("SELECT id FROM schema_migrations")).length, 3);
  } finally { ctx.db = priorDb; await db.close?.(); }
});

const friday = "2027-01-01T10:00:00.000Z";
const saturday = "2027-01-02T10:00:00.000Z";
const versions = "/plans/cycle/versions";
const draftPath = "/plans/cycle/draft";
const activate = { action: "accept", baseVersion: 0, draftRev: 1 } satisfies PlanAcceptance;
const edit = { action: "accept", baseVersion: 1, draftRev: 2 } satisfies PlanAcceptance;
const renew = { ...edit, renewBlock: true } satisfies PlanAcceptance;

function clockAt(t: TestContext, instant = friday) {
  const prior = ctx.now;
  t.after(() => { ctx.now = prior; });
  const move = (when: string) => { ctx.now = () => new Date(when); };
  move(instant);
  return move;
}

function calendar(weekdays: readonly (Weekday | null | undefined)[], weeklyFrequency: PlanDraft["weeklyFrequency"] = null): PlanDraft {
  return {
    ...draft("cycle"), weeklyFrequency,
    days: weekdays.map((weekday, i) => ({
      dayId: "d" + i, name: "Día " + i, slots: [slot(i + 1)], ...(weekday !== undefined ? { weekday } : {}),
    })),
  };
}

async function activatePlan(a: Account, input = calendar([null])) {
  await put(a, "/profile", profile);
  await put(a, draftPath, input);
  await post(a, versions, activate);
}

async function sameCut(a: Account, b: Account): Promise<CurrentPlanRead> {
  const before = await planCut(a);
  const [left, right] = await Promise.all([send(a, "/plans/current"), send(b, "/plans/current")]);
  assert.deepEqual(await planCut(a), before);
  assert.deepEqual(left, right);
  assert.ok(validateCurrentPlanRead(left));
  assert.deepEqual(Object.keys(left).sort(), ["agenda", "data", "occurrences", "rev"]);
  return left;
}

test("Agenda · dos sesiones sin plan leen la misma forma vacía sin crear filas", async () => {
  const [a, b] = await browsers();
  assert.deepEqual(await sameCut(a, b), { rev: 0, data: null, occurrences: [], agenda: null });
});

test("Agenda · las mismas cuatro identidades de dos cuentas conservan estados independientes y completos", async t => {
  clockAt(t);
  const [a, other] = await browsers(), b = await account();
  for (const owner of [a, b]) {
    await activatePlan(owner);
    // Fuerza un orden de IDs inverso al cronológico y una colisión entre titulares.
    await ctx.db.query("UPDATE method_agenda SET occurrence_id='id-' || (4-cycle) WHERE user_id=$1", [owner.id]);
  }
  const initial = await readPair(a, other);
  const [first, second, third, fourth] = initial.occurrences;
  const removed = scheduled(initial.data, first, friday);
  await post(a, "/closures", removed);
  await post(a, "/sessions/" + removed.start.sessionId + "/void", null, 1);
  const zero = scheduled(initial.data, second, friday, true);
  await post(other, "/closures", zero);
  const damaged = scheduled(initial.data, third, friday);
  await post(a, "/closures", damaged);
  await ctx.db.query("UPDATE workout_sets SET weight_kg=10 WHERE user_id=$1 AND session_id=$2", [a.id, damaged.start.sessionId]);
  await post(b, "/closures", removed);
  // Coinciden incluso los identificadores de sesión y cita de ambos titulares.
  const deleted = await byOccurrence(other, first.occurrenceId);
  assert.deepEqual(deleted, { sessionId: removed.start.sessionId, rev: 2, state: "voided", data: null });
  assert.deepEqual(deleted, await detail(a, removed.start.sessionId));
  const independent = await byOccurrence(b, first.occurrenceId);
  assert.deepEqual(independent, await detail(b, removed.start.sessionId));
  assert.equal(totals(independent).tonnageKg, 600);
  const noWork = await byOccurrence(a, second.occurrenceId);
  assert.deepEqual(noWork, await detail(other, zero.start.sessionId));
  assert.equal(totals(noWork).workSets, 0);
  const incomplete = await byOccurrence(other, third.occurrenceId);
  assert.deepEqual(incomplete, { sessionId: damaged.start.sessionId, rev: 1, state: "incomplete", data: null });
  assert.deepEqual(incomplete, await detail(a, damaged.start.sessionId));
  const left = await readPair(a, other);
  assert.deepEqual(left.states, new Map([
    [first.occurrenceId, "voided"], [second.occurrenceId, "completed"],
    [third.occurrenceId, "incomplete"], [fourth.occurrenceId, "available"],
  ]));
  const right: CurrentPlanRead = await send(b, "/plans/current");
  assert.ok(right.agenda);
  assert.deepEqual(new Map(right.agenda.states.map(s => [s.occurrenceId, s.status])), new Map([
    [first.occurrenceId, "completed"], [second.occurrenceId, "available"],
    [third.occurrenceId, "available"], [fourth.occurrenceId, "available"],
  ]));
  const db = ctx.db;
  const cut = await planCut(a);
  let observed = false;
  t.mock.method(console, "error", () => undefined);
  // Inducir una lectura parcial solo en los estados. La baja no trae cuerpo ni proyección.
  ctx.db = {
    mode: db.mode, query: (sql, args) => db.query(sql, args),
    transaction: run => db.transaction(tx => run({
      ...tx, async query<T>(sql: string, args?: SqlParams) {
        const rows = await tx.query<T>(sql, args);
        if (!sql.includes("a.occurrence_id AS requested")) return rows;
        const row = rows.find(r => (r as { requested: string }).requested === first.occurrenceId);
        assert.ok(row);
        for (const key of ["original", "projection", "sets", "changes"]) assert.equal(Reflect.get(row, key), null);
        observed = true;
        return rows.filter(r => r !== row);
      },
    })),
  };
  try { assert.equal((await send(a, "/plans/current", "GET", undefined, {}, 500)).code, "internal"); }
  finally { ctx.db = db; }
  assert.ok(observed);
  assert.deepEqual(await planCut(a), cut);
  assert.deepEqual(await readPair(a, other), left);
});

async function readPair(a: Account, b: Account) {
  const left = await sameCut(a, b);
  assert.ok(left.data);
  const { data, occurrences, agenda } = left;
  assert.equal(occurrences.length, data.days.length * 4);
  const ids = new Set(occurrences.map(o => o.occurrenceId));
  assert.equal(ids.size, occurrences.length);
  assert.deepEqual(Object.keys(agenda).sort(), ["anchorDate", "states"]);
  assert.equal(agenda.states.length, ids.size);
  assert.deepEqual(new Set(agenda.states.map(s => s.occurrenceId)), ids);
  for (const state of agenda.states) {
    assert.deepEqual(Object.keys(state).sort(), ["occurrenceId", "status"]);
    assert.ok(OCCURRENCE_STATUSES.includes(state.status));
  }
  const states = new Map(agenda.states.map(s => [s.occurrenceId, s.status]));
  return { rev: left.rev, data, occurrences, agenda, states };
}

function scheduled(plan: PlanVersion, o: Occurrence, at: string, noWork = false) {
  const begun = startOccurrence(o, plan, { sessionId: randomUUID(), startedAt: at });
  return noWork ? closeSession(begun, { closedAt: at, confirmEmpty: true }) :
    closeSession(registerSet(begun, begun.positions[0].positionId, at, false), { closedAt: at });
}

test("Historial por cita · selector exclusivo, acceso, ausencia indistinguible y lectura en pausa", async t => {
  clockAt(t);
  const [a, other] = await browsers(), b = await account();
  await activatePlan(a);
  const { data, occurrences: [first, unused] } = await readPair(a, other);
  const winner = scheduled(data, first, friday);
  const id = winner.start.sessionId;
  await post(a, "/closures", winner);
  const path = "/history?occurrenceId=" + first.occurrenceId;
  const cut = await planCut(a);
  for (const suffix of ["sessionId=" + id, "cursor=", "from=2027-01-01", "to=2027-01-01", "variantId=press_banca",
    "occurrenceId=" + first.occurrenceId, "occurrenceId=" + unused.occurrenceId, "limit=1"]) {
    assert.equal((await send(a, path + "&" + suffix, "GET", undefined, {}, 400)).code, "invalid");
  }
  for (const bad of ["", ".", "..", "%20", "a%2Fb", "x".repeat(121)]) {
    assert.equal((await send(a, "/history?occurrenceId=" + bad, "GET", undefined, {}, 400)).code, "invalid");
  }
  for (const [headers, status, code] of [
    [{ "x-openrep-client": "1" }, 409, "client_outdated"], [{ "x-openrep-user": "" }, 400, "invalid"],
    [{ "x-openrep-user": b.id }, 409, "session_mismatch"], [{ cookie: "" }, 401, "unauthenticated"],
  ] as const) {
    assert.equal((await send(other, path, "GET", undefined, headers, status)).code, code);
  }
  const absent = await send(b, path, "GET", undefined, {}, 404);
  assert.equal(absent.code, "not_found");
  for (const key of [unused.occurrenceId, randomUUID(), id]) {
    assert.deepEqual(await send(a, "/history?occurrenceId=" + key, "GET", undefined, {}, 404), absent);
  }
  const db = ctx.db;
  t.mock.method(console, "error", () => undefined);
  ctx.db = failing(db, /AND h\.occurrence_id = \$2/);
  try { assert.equal((await send(a, path, "GET", undefined, {}, 500)).code, "internal"); }
  finally { ctx.db = db; }
  await db.query("UPDATE method_policy SET enabled=FALSE");
  try {
    const read = await byOccurrence(other, first.occurrenceId);
    assert.deepEqual(read, await detail(a, id));
    assert.equal(totals(read).workSets, 1);
    assert.deepEqual(await send(a, "/history?from=2027-01-01"), { items: [read], nextCursor: null });
    assert.equal((await post(a, "/closures", scheduled(data, unused, friday), 0, 403)).code, "disabled");
  } finally { await db.query("UPDATE method_policy SET enabled=TRUE"); }
  assert.deepEqual(await planCut(a), cut);
});

test("Historial por cita · herencia01 recupera ganadora y baja sin sessionId guardado ni reenvío", async t => {
  clockAt(t);
  const [a, b] = await browsers();
  await activatePlan(a);
  // El carácter reservado permite detectar la falta de codificación y la codificación doble.
  await ctx.db.query("UPDATE method_agenda SET occurrence_id='cita:' || cycle WHERE user_id=$1", [a.id]);
  const { data, occurrences: [first, second] } = await readPair(a, b);
  const winner = scheduled(data, first, friday);
  const another = scheduled(data, second, friday, true);
  await post(a, "/closures", winner);
  await post(a, "/closures", another);
  const begun = startOccurrence(first, data, { sessionId: randomUUID(), startedAt: friday });
  const edited = adjustPosition(begun, "s1", { weightKg: "55" });
  const order = command(b, closeSession(registerSet(edited, "s1", friday, false), { closedAt: friday }));
  const rejection = await send(b, "/closures", "POST", JSON.stringify(order), {}, 409);
  assert.equal(rejection.code, "occurrence_conflict");
  assert.equal(rejection.sessionId, winner.start.sessionId);
  await initialPlan(a, "sustituta", 1);

  // La operación conservada por la versión anterior carece del identificador de la ganadora.
  const { opId, data: { start: { occurrenceId } } } = order;
  assert.ok(occurrenceId);
  const check = async () => {
    const before = await planCut(a);
    const lookup = await send(b, "/closures/" + opId);
    assert.deepEqual(lookup, {
      opId, dedupScope: b.scope, status: "absent", retryAllowed: true, receipt: null, current: null,
    });
    const read = await byOccurrence(b, occurrenceId);
    assert.deepEqual(await planCut(a), before);
    return read;
  };
  const found = await check();
  assert.equal(found.sessionId, winner.start.sessionId);
  assert.equal(totals(found).tonnageKg, 600);
  assert.equal(order.data.positions[0].done?.weightKg, 55);
  assert.equal((await byOccurrence(b, second.occurrenceId)).sessionId, another.start.sessionId);
  await post(a, "/sessions/" + found.sessionId + "/void", null, found.rev);
  assert.deepEqual(await check(), { sessionId: found.sessionId, rev: 2, state: "voided", data: null });
  assert.equal((await send(a, "/history")).items.length, 2);
  assert.equal((await byOccurrence(b, second.occurrenceId)).state, "completed");
});

test("Historial por cita · una relación contradictoria no acredita la cabecera de otra sesión o cita", async t => {
  clockAt(t);
  const a = await account();
  await activatePlan(a);
  const { data, occurrences: [first, second] }: CurrentPlanRead = await send(a, "/plans/current");
  assert.ok(data);
  const winner = scheduled(data, first, friday);
  const another = scheduled(data, second, friday);
  await post(a, "/closures", winner);
  await post(a, "/closures", another);
  t.mock.method(console, "error", () => undefined);
  for (const [o, closure, field, wrong] of [
    [first, winner, "occurrenceId", second.occurrenceId],
    [second, another, "sessionId", winner.start.sessionId],
  ] as const) {
    await ctx.db.query(`UPDATE method_closures SET original=jsonb_set(original, ARRAY['start',$3::text], to_jsonb($4::text))
      WHERE user_id=$1 AND session_id=$2`, [a.id, closure.start.sessionId, field, wrong]);
    const response = await send(a, "/history?occurrenceId=" + o.occurrenceId, "GET", undefined, {}, 500);
    assert.equal(response.code, "internal");
    assert.deepEqual(Object.keys(response).sort(), ["code", "error"]);
  }
});

test("Historial por cita · resolver tras sustituir el plan, corregir y anular sin repetir el cierre perdedor", async t => {
  const at = "2027-01-01T23:30:00.000Z";
  const move = clockAt(t, at);
  const [a, other] = await browsers();
  await activatePlan(a);
  const { data, occurrences: [o] } = await readPair(a, other);
  const first = command(a, scheduled(data, o, friday));
  const id = first.data.start.sessionId;
  const begun = startOccurrence(o, data, { sessionId: randomUUID(), startedAt: at, startZone: "America/Mexico_City" });
  const attempt = command(other, closeSession(registerSet(begun, "s1", at, false), { closedAt: at }));
  const result = await send(a, "/closures", "POST", JSON.stringify(first));
  const cut = await planCut(a);
  const rejection = await send(other, "/closures", "POST", JSON.stringify(attempt), {}, 409);
  assert.deepEqual(rejection, { code: "occurrence_conflict", error: "Comprueba el estado vigente.", sessionId: id });
  assert.deepEqual(await post(other, "/closures", first.data, 0, 409), { ...rejection, code: "session_conflict" });
  const collision = { ...attempt, opId: first.opId };
  assert.deepEqual(await send(other, "/closures", "POST", JSON.stringify(collision), {}, 409),
    { code: "operation_conflict", error: rejection.error });
  assert.deepEqual((await send(other, "/operations/" + first.opId)).receipt, result.receipt);
  const lost = "/closures/" + attempt.opId;
  const missingReceipt = { opId: attempt.opId, dedupScope: a.scope, status: "absent", receipt: null, retryAllowed: true, current: null };
  assert.deepEqual(await send(other, lost), missingReceipt);
  await send(other, "/history?sessionId=" + attempt.data.start.sessionId, "GET", undefined, {}, 404);
  const original = await byOccurrence(other, o.occurrenceId);
  assert.deepEqual(original, await detail(a, id));
  assert.equal(totals(original).tonnageKg, 600);
  assert.deepEqual(await planCut(a), cut);

  await initialPlan(a, "replacement", 1);
  assert.ok(!(await readPair(a, other)).states.has(o.occurrenceId));
  assert.deepEqual(await byOccurrence(other, o.occurrenceId), original);
  const changes = { ...correction(id), correctedAt: at };
  const url = "/sessions/" + id;
  await post(a, url + "/corrections", changes, 1);
  assert.deepEqual(await post(other, url + "/corrections", changes, 1, 409),
    { code: "revision_conflict", currentRev: 2, error: rejection.error });
  const updated = await byOccurrence(other, o.occurrenceId);
  assert.deepEqual(updated, await detail(a, id));
  assert.equal(updated.rev, 2);
  assert.equal(totals(updated).tonnageKg, 625);
  await post(a, url + "/void", null, updated.rev);
  const removed = { sessionId: id, rev: 3, state: "voided", data: null };
  assert.deepEqual(await byOccurrence(other, o.occurrenceId), removed);
  assert.deepEqual(await detail(a, id), removed);
  assert.equal((await send(a, "/habit")).count, 0);
  assert.deepEqual(await post(other, "/closures", scheduled(data, o, at), 0, 409), rejection);

  // Decisión posterior simulada. Solo la orden nueva de una libre puede añadir trabajo.
  move(saturday);
  const count = await receipts(a);
  const { startedAt, startZone } = attempt.data.start;
  const free = addPosition(startSession({ sessionId: randomUUID(), startedAt, startZone }), slot(1));
  const save = command(other, closeSession(registerSet(free, "s1", at, false), { closedAt: saturday }));
  assert.notEqual(save.opId, attempt.opId);
  assert.notEqual(free.start.sessionId, attempt.data.start.sessionId);
  const created = await send(other, "/closures", "POST", JSON.stringify(save));
  assert.equal(created.outcome, "created");
  const recovered = await detail(a, free.start.sessionId);
  assert.deepEqual(recovered.data?.closure.start, free.start);
  assert.equal(free.start.occurrenceId, null);
  assert.equal(free.start.origin.kind, "free");
  assert.equal(free.start.habitDate, "2027-01-01");
  assert.deepEqual(recovered.data?.closure.positions[0].done, attempt.data.positions[0].done);
  assert.deepEqual(await byOccurrence(a, o.occurrenceId), removed);
  assert.deepEqual(await send(a, lost), missingReceipt);
  assert.equal(await receipts(a), count + 1);
  const rows: SessionRead[] = (await send(a, "/history")).items;
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.filter(r => r.data), [recovered]);
  assert.deepEqual((await send(a, "/habit")).dates, ["2027-01-01"]);
});

test("Agenda · viernes flexible, repetición adelantada el sábado, ocupación vacía, baja y acuse recuperado", async t => {
  const move = clockAt(t);
  const [a, b] = await browsers();
  await activatePlan(a);
  const prior = await readPair(a, b);
  assert.equal(prior.rev, 1);
  assert.equal(prior.data.weeklyFrequency, null);
  assert.equal(prior.data.days[0].weekday, null);
  assert.equal(prior.agenda.anchorDate, "2027-01-01");
  assert.deepEqual(prior.occurrences.map(o => o.date), ["2027-01-01", "2027-01-08", "2027-01-15", "2027-01-22"]);
  assert.ok(prior.agenda.states.every(s => s.status === "available"));
  assert.equal((await send(a, "/habit")).count, 0);
  const [first, repeat, emptyDay] = prior.occurrences;
  const order = command(a, scheduled(prior.data, first, friday));
  const bytes = JSON.stringify(order);
  const result = await send(a, "/closures", "POST", bytes);
  const completed = await readPair(a, b);
  assert.equal(completed.states.get(first.occurrenceId), "completed");
  move(saturday);
  await post(b, "/closures", scheduled(prior.data, repeat, saturday));
  assert.deepEqual((await send(a, "/habit")).dates, ["2027-01-01", "2027-01-02"]);
  await post(a, "/sessions/" + order.data.start.sessionId + "/void", null, 1);
  const removed = await readPair(a, b);
  assert.equal(removed.states.get(first.occurrenceId), "voided");
  assert.equal(removed.states.get(repeat.occurrenceId), "completed");
  assert.deepEqual((await send(b, "/habit")).dates, ["2027-01-02"]);
  const cut = await planCut(a);
  // B aún conserva las dos lecturas anteriores. Ninguna permite volver a ocupar la primera cita.
  for (const stale of [completed, prior]) {
    const conflict = await post(b, "/closures", scheduled(stale.data, first, saturday), 0, 409);
    assert.equal(conflict.code, "occurrence_conflict");
  }
  assert.deepEqual(await send(a, "/closures", "POST", bytes), { ...result, outcome: "existing" });
  const pointer = { sessionId: order.data.start.sessionId, rev: 2, state: "voided" };
  assert.deepEqual((await send(b, "/closures/" + order.opId)).current, pointer);
  assert.deepEqual(await detail(b, pointer.sessionId), { ...pointer, data: null });
  assert.deepEqual(await planCut(a), cut);
  assert.deepEqual(await readPair(a, b), removed);
  const zero = scheduled(prior.data, emptyDay, saturday, true);
  await post(b, "/closures", zero);
  assert.equal(totals(await detail(a, zero.start.sessionId)).workSets, 0);
  assert.equal((await readPair(a, b)).states.get(emptyDay.occurrenceId), "completed");
  assert.equal((await post(a, "/closures", scheduled(prior.data, emptyDay, saturday), 0, 409)).code, "occurrence_conflict");
});

test("Agenda · detalle incompleto bloquea otra alta y permite recuperar la misma sesión", async t => {
  clockAt(t);
  const [a, b] = await browsers();
  await activatePlan(a);
  const { data, occurrences: [o] } = await readPair(a, b);
  const closure = scheduled(data, o, friday);
  await post(a, "/closures", closure);
  const id = closure.start.sessionId;
  const setWeight = (kg: number) => ctx.db.query("UPDATE workout_sets SET weight_kg=$3 WHERE user_id=$1 AND session_id=$2", [a.id, id, kg]);
  await setWeight(10);
  assert.equal((await readPair(a, b)).states.get(o.occurrenceId), "incomplete");
  assert.deepEqual(await detail(a, id), { sessionId: id, rev: 1, state: "incomplete", data: null });
  assert.equal((await send(a, "/habit")).count, 0);
  const cut = await planCut(a);
  assert.equal((await post(b, "/closures", scheduled(data, o, friday), 0, 409)).code, "occurrence_conflict");
  assert.deepEqual(await planCut(a), cut);
  await setWeight(60); // Termina el fallo sintético de la proyección comprobada por el lector.
  assert.equal((await readPair(a, b)).states.get(o.occurrenceId), "completed");
  assert.equal((await detail(a, id)).state, "completed");
  assert.equal((await send(a, "/habit")).count, 1);
});

test("Agenda · reparto civil, flexibles, fijos, colisiones con vuelta y frecuencia independiente de la cantidad", async t => {
  clockAt(t);
  const a = await account();
  await put(a, "/profile", profile);
  const cases: [PlanDraft, number[]][] = [
    [calendar([null], null), [1]],
    [calendar([null], 1), [1]],
    [calendar([null, null, null], 3), [1, 3, 5]],
    [calendar([1, 5], 2), [4, 1]],
    [calendar([null, 5, 1]), [2, 1, 4]],
    [calendar([3, 4, null, null, null, null, null], 7), [6, 7, 3, 4, 5, 1, 2]],
    [calendar(WEEKDAYS, 7), [4, 5, 6, 7, 1, 2, 3]],
  ];
  for (const [i, [input, days]] of cases.entries()) {
    const planId = "civil-" + i;
    await put(a, "/plans/" + planId + "/draft", { ...input, planId });
    await post(a, "/plans/" + planId + "/versions", activate, i);
    const { data, occurrences, agenda } = await send(a, "/plans/current");
    assert.equal(data.weeklyFrequency, input.weeklyFrequency);
    assert.equal(agenda.anchorDate, "2027-01-01");
    assert.equal(occurrences.length, days.length * 4);
    for (const [j, day] of input.days.entries()) {
      assert.equal(data.days[j].weekday, day.weekday);
      const visits = occurrences.filter((o: Occurrence) => o.dayId === day.dayId);
      assert.deepEqual(visits.map((o: Occurrence) => o.date), [0, 7, 14, 21].map(delta =>
        "2027-01-" + String(days[j] + delta).padStart(2, "0")));
    }
  }
  assert.equal((await send(a, "/habit")).count, 0);
});

test("Ancla de cuenta · fecha civil al aceptar y renovar, sin recalcular por edición, restauración o reintento", async t => {
  const at = "2027-01-01T23:30:00.000Z";
  const move = clockAt(t, at);
  const [a, other] = await browsers();
  const zone = (value: string) => ctx.db.query("UPDATE users SET default_zone=$2 WHERE id=$1", [a.id, value]);
  const mexico = "America/Mexico_City";
  await zone(mexico);
  await put(a, "/profile", profile);
  await put(a, draftPath, calendar([null]));
  const before = await planCut(a);
  assert.equal((await post(a, versions, { ...activate, defaultZone: "Europe/Madrid" }, 0, 400)).code, "invalid");
  assert.deepEqual(await planCut(a), before);
  const bytes = JSON.stringify(command(a, activate));
  const receipt = (await send(a, versions, "POST", bytes)).receipt;
  const initial = await readPair(a, other);
  assert.equal(initial.agenda.anchorDate, "2027-01-01");
  assert.deepEqual(initial.occurrences.map(o => o.date), ["2027-01-01", "2027-01-08", "2027-01-15", "2027-01-22"]);
  const first = initial.occurrences[0];
  const begun = startOccurrence(first, initial.data, { sessionId: randomUUID(), startedAt: at, startZone: mexico });
  await post(other, "/closures", closeSession(registerSet(begun, "s1", at, false), { closedAt: at }));
  const original = await byOccurrence(a, first.occurrenceId);
  assert.deepEqual(original.data?.closure.start, begun.start);
  await zone("Europe/Madrid");
  const acceptedCut = await planCut(a);
  assert.deepEqual(await send(other, versions, "POST", bytes), { outcome: "existing", receipt });
  assert.deepEqual(await planCut(a), acceptedCut);
  const sameBlock = async () => {
    const current = await readPair(a, other);
    assert.equal(current.agenda.anchorDate, initial.agenda.anchorDate);
    assert.deepEqual(current.occurrences.map(o => o.occurrenceId), initial.occurrences.map(o => o.occurrenceId));
    assert.equal(current.states.get(first.occurrenceId), "completed");
  };
  await put(a, draftPath, { ...calendar([null], 1), baseVersion: 1 }, 1);
  await post(other, versions, edit, 1);
  await sameBlock();
  await post(a, versions, { action: "restore", baseVersion: 2, restoreVersion: 1 }, 2);
  await sameBlock();

  move("2027-01-02T23:30:00.000Z");
  await zone(mexico);
  await put(a, draftPath, { ...calendar([null]), baseVersion: 3 }, 2);
  const nextBytes = JSON.stringify(command(a, { ...renew, baseVersion: 3, draftRev: 3 }, 3));
  const renewal = await send(other, versions, "POST", nextBytes);
  const next = await readPair(a, other);
  assert.equal(next.agenda.anchorDate, "2027-01-02");
  assert.equal(next.occurrences[0].date, "2027-01-02");
  assert.ok(next.occurrences.every(o => !initial.states.has(o.occurrenceId)));
  await zone("Europe/Madrid");
  const renewedCut = await planCut(a);
  assert.deepEqual(await send(a, versions, "POST", nextBytes), { outcome: "existing", receipt: renewal.receipt });
  assert.deepEqual(await readPair(a, other), next);
  assert.deepEqual(await byOccurrence(other, first.occurrenceId), original);
  assert.deepEqual((await send(a, "/habit")).dates, ["2027-01-01"]);
  assert.deepEqual(await planCut(a), renewedCut);
});

test("Ancla de cuenta · Madrid por defecto, zona vacía o inválida y renovación tras cambiar de zona", async t => {
  clockAt(t, "2027-01-01T23:30:00.000Z");
  for (const zone of ["Europe/Madrid", "", "Invalida/SinZona"]) {
    const a = await account();
    await ctx.db.query("UPDATE users SET default_zone=$2 WHERE id=$1", [a.id, zone]);
    await activatePlan(a);
    assert.equal((await send(a, "/plans/current")).agenda.anchorDate, "2027-01-02");
    await ctx.db.query("UPDATE users SET default_zone='America/Mexico_City' WHERE id=$1", [a.id]);
    await put(a, draftPath, { ...calendar([null]), baseVersion: 1 }, 1);
    await post(a, versions, renew, 1);
    assert.equal((await send(a, "/plans/current")).agenda.anchorDate, "2027-01-01");
  }
});

test("Agenda · el ancla de Madrid pasa medianoche y el cambio de hora sin desplazar el ciclo", async t => {
  const move = clockAt(t);
  const spring = ["2027-03-27", "2027-04-03", "2027-04-10", "2027-04-17"];
  const autumn = ["2027-10-30", "2027-11-06", "2027-11-13", "2027-11-20"];
  // 00:30 y 23:30 locales. Sumar 168 horas desplazaría la sugerencia al domingo o al viernes.
  for (const [instant, dates] of [
    ["2027-03-26T23:30:00Z", spring], ["2027-03-27T22:30:00Z", spring], ["2027-10-29T22:30:00Z", autumn],
  ] as const) {
    move(instant);
    const a = await account();
    await activatePlan(a);
    const { occurrences, agenda } = await send(a, "/plans/current");
    assert.equal(agenda.anchorDate, dates[0]);
    assert.deepEqual(occurrences.map((o: Occurrence) => o.date), dates);
  }
});

test("Agenda · orden por dayId, entrevista posterior, ausencia heredada, día nuevo y null explícito", async t => {
  const move = clockAt(t);
  const [a, b] = await browsers();
  await activatePlan(a, calendar([1, 5], 2));
  const initial = await readPair(a, b);
  const visits = (rows: readonly Occurrence[], id: string) => rows.filter(o => o.dayId === id).map(o => [o.occurrenceId, o.date]);
  assert.equal(visits(initial.occurrences, "d0")[0][1], "2027-01-04");
  assert.equal(visits(initial.occurrences, "d1")[0][1], "2027-01-01");
  const first = initial.occurrences[0];
  const pending = startOccurrence(first, initial.data, { sessionId: randomUUID(), startedAt: friday });
  await put(b, "/interview", { step: "done", answers: { schedule: { state: "answered", value: { kind: "fixed_days", weekdays: [2, 3] } } } });
  assert.deepEqual(await readPair(a, b), initial);
  move("2027-01-30T10:00:00Z");
  const old = calendar([undefined, undefined, undefined]);
  delete old.weeklyFrequency;
  old.baseVersion = 1;
  old.days = [old.days[1], old.days[2], old.days[0]];
  await put(a, draftPath, old, 1);
  await post(b, versions, edit, 1);
  const changed = await readPair(a, b);
  assert.equal(changed.agenda.anchorDate, initial.agenda.anchorDate);
  assert.equal(changed.data.weeklyFrequency, 2);
  assert.deepEqual(changed.data.days.map(d => [d.dayId, d.weekday ?? null]), [["d1", 5], ["d2", null], ["d0", 1]]);
  for (const id of ["d0", "d1"]) assert.deepEqual(visits(changed.occurrences, id), visits(initial.occurrences, id));
  assert.deepEqual((await send(a, draftPath)).data, old);
  const closure = closeSession(registerSet(pending, "s2", friday, false), { closedAt: friday });
  await post(b, "/closures", closure);
  assert.deepEqual((await detail(a, closure.start.sessionId)).data?.closure.start.origin, closure.start.origin);
  assert.equal((await readPair(a, b)).states.get(first.occurrenceId), "completed");
  assert.equal((await post(a, "/closures", scheduled(initial.data, first, friday), 0, 409)).code, "occurrence_conflict");
  await put(a, draftPath, { ...calendar([null, null], null), baseVersion: 2 }, 2);
  await post(a, versions, { action: "accept", baseVersion: 2, draftRev: 3 }, 2);
  const cleared = await readPair(a, b);
  assert.equal(cleared.data.weeklyFrequency, null);
  assert.deepEqual(cleared.data.days.map(d => d.weekday), [null, null]);
  assert.equal(cleared.states.get(first.occurrenceId), "completed");
  assert.equal(visits(cleared.occurrences, "d0")[0][1], "2027-01-01");
  await post(b, versions, { action: "restore", baseVersion: 3, restoreVersion: 1 }, 3);
  const restored = await readPair(a, b);
  assert.equal(restored.agenda.anchorDate, initial.agenda.anchorDate);
  assert.equal(restored.data.weeklyFrequency, 2);
  assert.equal(restored.states.get(first.occurrenceId), "completed");
  for (const id of ["d0", "d1"]) assert.deepEqual(visits(restored.occurrences, id), visits(initial.occurrences, id));
});

test("Agenda · la revisión parcial de un nombre conserva horario, ancla y citas de la base", async t => {
  const move = clockAt(t);
  const [a, b] = await browsers();
  await activatePlan(a, calendar([1], 1));
  const base = await readPair(a, b);
  const next = calendar([5], 3);
  next.baseVersion = 1;
  next.days = [{ ...next.days[0], name: "Revisado" }];
  await put(a, draftPath, next, 1);
  const review = buildPlanReview(base.data, next, 2, "name");
  await post(a, "/plans/cycle/proposals", review.proposal);
  const name = Object.values(review.changes).find(c => c.kind === "name");
  assert.ok(name);
  move("2027-01-30T10:00:00Z");
  await post(b, "/plans/cycle/decisions", {
    proposalId: "name", base: base.data.plan, decisions: [{ changeId: name.changeId, decision: "accepted" }],
  }, 1);
  const changed = await readPair(a, b);
  assert.equal(changed.data.days[0].name, "Revisado");
  assert.equal(changed.data.days[0].weekday, 1);
  assert.equal(changed.data.weeklyFrequency, 1);
  assert.deepEqual(changed.agenda, base.agenda);
  assert.deepEqual(changed.occurrences.map(o => [o.occurrenceId, o.date]), base.occurrences.map(o => [o.occurrenceId, o.date]));
});

test("Agenda · cuatro citas agotadas con las mismas revisiones, edición frente a renovación, carrera y pérdida de acuse", async t => {
  const move = clockAt(t);
  t.mock.method(console, "error", () => undefined);
  for (const renewBlock of [false, true]) {
    move(friday);
    const [a, b] = await browsers();
    await activatePlan(a);
    const first = await readPair(a, b);
    for (const o of first.occurrences) await post(a, "/closures", scheduled(first.data, o, friday));
    const exhausted = await readPair(a, b);
    assert.ok(exhausted.agenda.states.every(s => s.status === "completed"));
    const history = await send(a, "/history");
    const habit = await send(a, "/habit");
    assert.equal(history.items.length, 4);
    assert.deepEqual(habit.dates, ["2027-01-01"]);
    move("2027-01-30T10:00:00Z");
    assert.deepEqual(await readPair(a, b), exhausted);
    await put(a, draftPath, { ...calendar([null]), baseVersion: 1 }, 1);
    const draftBefore = await send(b, draftPath);
    let cmd = command(a, renewBlock ? renew : edit, 1);
    const bytes = JSON.stringify(cmd);
    const before = await planCut(a);
    const n = await receipts(a);
    let response;
    if (renewBlock) {
      const db = ctx.db;
      ctx.db = failing(db, /UPDATE method_accounts SET receipt_count/);
      try { assert.equal((await send(a, versions, "POST", bytes, {}, 500)).code, "internal"); }
      finally { ctx.db = db; }
      assert.deepEqual(await planCut(a), before);
      assert.deepEqual(await readPair(a, b), exhausted);
      assert.deepEqual(await send(a, "/habit"), habit);
      assert.deepEqual(await send(b, "/history"), history);
      assert.equal((await send(b, "/operations/" + cmd.opId)).status, "absent");
      const orders = [cmd, command(b, renew, 1)];
      const race = await Promise.all(orders.map((order, i) => send(i ? b : a, versions, "POST", JSON.stringify(order), {}, "revision_conflict")));
      assert.deepEqual(race.map(r => r.outcome ?? r.code).sort(), ["created", "revision_conflict"]);
      const winner = race.findIndex(r => r.outcome === "created");
      response = race[winner];
      const loser = orders[1 - winner];
      assert.equal((await send(b, versions, "POST", JSON.stringify(loser), {}, 409)).code, "revision_conflict");
      assert.equal((await send(a, "/operations/" + loser.opId)).status, "absent");
      cmd = orders[winner];
    } else {
      response = await send(a, versions, "POST", bytes);
    }
    assert.equal(response.outcome, "created");
    assert.equal(response.receipt.appliedRev, 2);
    const after = await readPair(a, b);
    assert.equal(after.rev, 2);
    assert.equal(after.data.plan.version, 2);
    assert.equal(await receipts(a), n + 1);
    assert.deepEqual(await send(a, draftPath), draftBefore);
    assert.deepEqual(await send(b, "/history"), history);
    assert.deepEqual(await send(a, "/habit"), habit);
    assert.equal((await ctx.db.query("SELECT 1 FROM method_blocks WHERE user_id=$1", [a.id])).length, renewBlock ? 2 : 1);
    if (renewBlock) {
      assert.equal(after.agenda.anchorDate, "2027-01-30");
      assert.ok(after.agenda.states.every(s => s.status === "available" && !exhausted.states.has(s.occurrenceId)));
    } else {
      assert.deepEqual(after.agenda, exhausted.agenda);
    }
    const cut = await planCut(a);
    const replay = JSON.stringify(cmd);
    assert.equal(response.receipt.fingerprint, createHash("sha256").update("POST\n/api/v2" + versions + "\n" + replay).digest("hex"));
    assert.deepEqual((await send(b, "/operations/" + cmd.opId)).receipt, response.receipt);
    assert.deepEqual(await send(b, versions, "POST", replay), { outcome: "existing", receipt: response.receipt });
    const toggled = JSON.stringify({ ...cmd, data: renewBlock ? edit : renew });
    assert.equal((await send(a, versions, "POST", toggled, {}, 409)).code, "operation_conflict");
    assert.deepEqual(await planCut(a), cut);
    assert.deepEqual(await readPair(a, b), after);
  }
});

test("Agenda · renovar no mueve una baja, una sesión iniciada ni una reserva de la versión anterior", async t => {
  const move = clockAt(t);
  const [a, b] = await browsers();
  await activatePlan(a);
  const first = await readPair(a, b);
  const [used, begun, reserved] = first.occurrences;
  const closure = scheduled(first.data, used, friday);
  await post(a, "/closures", closure);
  await post(a, "/sessions/" + closure.start.sessionId + "/void", null, 1);
  const draft = startOccurrence(begun, first.data, { sessionId: randomUUID(), startedAt: friday });
  const held = structuredClone(reserved);
  await put(a, draftPath, { ...calendar([1], 1), baseVersion: 1 }, 1);
  move(saturday);
  await post(b, versions, renew, 1);
  const next = await readPair(a, b);
  assert.equal(next.agenda.anchorDate, "2027-01-02");
  assert.ok(next.agenda.states.every(s => s.status === "available" && !first.states.has(s.occurrenceId)));
  assert.equal((await post(a, "/closures", scheduled(first.data, used, saturday), 0, 409)).code, "occurrence_conflict");
  assert.equal((await detail(a, closure.start.sessionId)).state, "voided");
  const pending = closeSession(registerSet(draft, "s1", saturday, false), { closedAt: saturday });
  await post(a, "/closures", pending);
  const stored = await detail(b, pending.start.sessionId);
  assert.deepEqual(stored.data?.closure.start, pending.start);
  assert.equal(stored.data?.closure.start.occurrenceId, begun.occurrenceId);
  assert.deepEqual((await send(b, "/habit")).dates, ["2027-01-01"]);
  assert.deepEqual(held, reserved);
  await post(a, "/closures", scheduled(first.data, held, saturday));
  assert.deepEqual(await readPair(a, b), next);
  await post(a, versions, { action: "restore", baseVersion: 2, restoreVersion: 1 }, 2);
  const restored = await readPair(a, b);
  assert.deepEqual(restored.agenda, next.agenda);
  assert.equal(restored.occurrences[0].date, "2027-01-02");
  assert.deepEqual((await send(a, "/habit")).dates, ["2027-01-01", "2027-01-02"]);
  assert.equal((await send(b, "/history")).items.length, 3);
});

test("Agenda · intentos inválidos y revisiones obsoletas no activan ni sobrescriben el borrador pendiente", async t => {
  clockAt(t);
  const a = await account();
  await put(a, "/profile", profile);
  await put(a, draftPath, calendar([null]));
  const before = await planCut(a);
  for (const renewBlock of [true, false, null]) {
    assert.equal((await post(a, versions, { ...activate, renewBlock }, 0, 400)).code, "invalid");
  }
  assert.deepEqual(await planCut(a), before);
  await post(a, versions, activate);
  await put(a, draftPath, { ...calendar([null]), baseVersion: 1 }, 1);
  await put(a, draftPath, { ...calendar([5]), baseVersion: 1 }, 2);
  const pending = await planCut(a);
  for (const data of [{ ...renew, renewBlock: false }, { action: "restore", baseVersion: 1, restoreVersion: 1, renewBlock: true }]) {
    assert.equal((await post(a, versions, data, 1, 400)).code, "invalid");
  }
  assert.equal((await post(a, versions, renew, 1, 409)).code, "revision_conflict");
  assert.equal((await post(a, versions, { ...renew, draftRev: 3 }, 0, 409)).code, "revision_conflict");
  assert.equal((await post(a, versions, { ...renew, draftRev: 3, baseVersion: 2 }, 1, 409)).code, "revision_conflict");
  assert.deepEqual(await planCut(a), pending);
  assert.equal((await send(a, draftPath)).data.days[0].weekday, 5);
});

test("Agenda · horario inválido se rechaza al validar y una colisión impide la activación del borrador", async t => {
  clockAt(t);
  const a = await account();
  await activatePlan(a);
  const current = await send(a, "/plans/current");
  const cut = await planCut(a);
  for (const value of [0, 8, 1.5]) {
    await put(a, draftPath, { ...calendar([null]), baseVersion: 1, weeklyFrequency: value }, 1, 400);
    await put(a, draftPath, { ...calendar([null]), baseVersion: 1, days: [{ ...calendar([null]).days[0], weekday: value }] }, 1, 400);
  }
  assert.deepEqual(await planCut(a), cut);
  let rev = 1;
  for (const input of [calendar([1, 1]), calendar([null, null, null, null, null, null, null, null])]) {
    await put(a, draftPath, { ...input, baseVersion: 1 }, rev++);
    assert.deepEqual(await send(a, draftPath), { rev, data: { ...input, baseVersion: 1 } });
    const prior = await planCut(a);
    const rejection = await post(a, versions, { ...renew, draftRev: rev }, 1, 409);
    assert.equal(rejection.code, "revision_conflict");
    assert.deepEqual(Object.keys(rejection).sort(), ["code", "error"]);
    assert.deepEqual(await planCut(a), prior);
    assert.deepEqual(await send(a, "/plans/current"), current);
  }
});

test("Agenda · colisión al heredar en aceptación y restauración frente a otro rechazo del motor", async t => {
  clockAt(t);
  const [a, b] = await browsers();
  const prior = calendar([undefined, 1], 2);
  await activatePlan(a, prior);
  await put(a, draftPath, { ...calendar([1, 5], 2), baseVersion: 1 }, 1);
  await post(a, versions, edit, 1);
  const current = await readPair(a, b);
  // El horario ausente de d0 hereda el lunes de la versión actual y colisiona con d1.
  await put(b, draftPath, { ...prior, baseVersion: 2 }, 2);
  const cut = await planCut(a);
  for (const command of [
    { action: "restore", baseVersion: 2, restoreVersion: 1 },
    { action: "accept", baseVersion: 2, draftRev: 3, renewBlock: true },
  ]) {
    const error = await post(b, versions, command, 2, 409);
    assert.equal(error.code, "revision_conflict");
    assert.deepEqual(Object.keys(error).sort(), ["code", "error"]);
    assert.deepEqual(await planCut(a), cut);
    assert.deepEqual(await readPair(a, b), current);
  }
  const noWork = calendar([1], 1);
  noWork.days = [{ ...noWork.days[0], slots: [] }];
  await put(a, draftPath, { ...noWork, baseVersion: 2 }, 3);
  const saved = await planCut(a);
  assert.equal((await post(a, versions, { action: "accept", baseVersion: 2, draftRev: 4 }, 2, 400)).code, "invalid");
  assert.deepEqual(await planCut(a), saved);
});

test("Agenda · renovar a la vez con los mismos bytes crea un bloque y un recibo, incluso con la misma ancla", async t => {
  clockAt(t);
  const [a, b] = await browsers();
  await activatePlan(a);
  const old = await readPair(a, b);
  await put(a, draftPath, { ...calendar([null]), baseVersion: 1 }, 1);
  const count = await receipts(a);
  const order = command(a, renew, 1);
  const bytes = JSON.stringify(order);
  const submit = (browser: Account) => send(browser, versions, "POST", bytes);
  const replies = await Promise.all([submit(a), submit(b)]);
  assert.deepEqual(replies.map(r => r.outcome).sort(), ["created", "existing"]);
  const receipt = replies[0].receipt;
  assert.deepEqual(replies[1].receipt, receipt);
  assert.equal(receipt.appliedRev, 2);
  assert.equal(await receipts(a), count + 1);
  const current = await readPair(a, b);
  assert.equal(current.rev, 2);
  assert.equal(current.agenda.anchorDate, old.agenda.anchorDate);
  assert.ok(current.occurrences.every(o => !old.states.has(o.occurrenceId)));
  assert.deepEqual(await ctx.db.query("SELECT first_cycle FROM method_blocks WHERE user_id=$1 ORDER BY first_cycle", [a.id]),
    [{ first_cycle: 0 }, { first_cycle: 4 }]);
  const cut = await planCut(a);
  assert.deepEqual((await send(b, "/operations/" + order.opId)).receipt, receipt);
  assert.deepEqual(await submit(a), { outcome: "existing", receipt });
  await ctx.db.query("UPDATE method_policy SET enabled=FALSE");
  try {
    const caps = await send(b, "/capabilities");
    assert.equal(caps.methodReadable, true);
    assert.equal(caps.methodEnabled, false);
    assert.deepEqual((await send(a, "/operations/" + order.opId)).receipt, receipt);
    assert.deepEqual(await readPair(a, b), current);
  } finally { await ctx.db.query("UPDATE method_policy SET enabled=TRUE"); }
  assert.deepEqual(await planCut(a), cut);
  // La misma cantidad de filas pero un ciclo del bloque previo tampoco es una lectura completa.
  t.mock.method(console, "error", () => undefined);
  await ctx.db.query("UPDATE method_occurrences SET cycle=0 WHERE user_id=$1 AND version=2 AND cycle=4", [a.id]);
  const broken = await planCut(a);
  assert.equal((await send(b, "/plans/current", "GET", undefined, {}, 500)).code, "internal");
  assert.deepEqual(await planCut(a), broken);
  // Tampoco se debe poder ocultar el fallo retrocediendo al bloque anterior, aún íntegro.
  await ctx.db.query("UPDATE method_current SET version=1 WHERE user_id=$1", [a.id]);
  const stale = await planCut(a);
  assert.equal((await send(a, "/plans/current", "GET", undefined, {}, 500)).code, "internal");
  assert.deepEqual(await planCut(a), stale);
});

test("004 · lectura de 003 sin generar agenda y fallo cerrado ante una instantánea incoherente", async t => {
  const priorDb = ctx.db;
  const db = await createPgliteExecutor();
  ctx.db = db;
  t.mock.method(console, "error", () => undefined);
  try {
    const [a, b] = await previousAgenda(db);
    const [day] = await db.query<{ occurrence_id: string }>("SELECT occurrence_id FROM method_agenda WHERE cycle=4");
    const id = randomUUID();
    await db.query(`INSERT INTO method_sessions
      (user_id,id,week_monday,started_at,completed_at,method_origin,occurrence_id,habit_date,status)
      VALUES ($1,$2,'2026-12-28',$3,$3,true,$4,'2026-12-29','voided')`, [a.id, id, now, day.occurrence_id]);
    await ensureSchema(db);
    const previous = await readPair(a, b);
    const second = previous.occurrences[1];
    const attempts = [a, b].map(browser => command(browser, scheduled(previous.data, second, now)));
    const race = await Promise.all(attempts.map((order, i) =>
      send(i ? b : a, "/closures", "POST", JSON.stringify(order), {}, "occurrence_conflict")));
    assert.deepEqual(race.map(r => r.outcome ?? r.code).sort(), ["created", "occurrence_conflict"]);
    const winner = attempts[race.findIndex(r => r.outcome === "created")];
    const confirmed = await readPair(a, b);
    assert.equal(confirmed.states.get(second.occurrenceId), "completed");
    await post(a, "/sessions/" + winner.data.start.sessionId + "/void", null, 1);
    assert.equal((await readPair(a, b)).states.get(second.occurrenceId), "voided");
    assert.equal((await post(b, "/closures", scheduled(previous.data, second, now), 0, 409)).code, "occurrence_conflict");
    await db.query("UPDATE method_policy SET enabled = FALSE");
    const cut = await planCut(a);
    const read = await sameCut(a, b);
    assert.equal(read.rev, 2);
    assert.ok(read.agenda);
    assert.equal(read.agenda.anchorDate, "2026-12-28");
    assert.equal(read.occurrences.length, 4);
    assert.equal(read.agenda.states.length, 4);
    assert.deepEqual(read.agenda.states.find(s => s.occurrenceId === day.occurrence_id),
      { occurrenceId: day.occurrence_id, status: "voided" });
    assert.deepEqual(await detail(a, id), { sessionId: id, rev: 2, state: "voided", data: null });
    assert.deepEqual(await send(a, "/plans/current"), read);
    assert.deepEqual(await planCut(a), cut);
    await assert.rejects(db.query(`INSERT INTO method_sessions
      (user_id,id,week_monday,started_at,completed_at,method_origin,occurrence_id,habit_date,status)
      SELECT user_id,$1,week_monday,started_at,completed_at,true,occurrence_id,habit_date,'completed' FROM method_sessions WHERE id=$2`,
      [randomUUID(), id]), { code: "23505" });
    await db.query("UPDATE method_occurrences SET scheduled_on=scheduled_on+7 WHERE cycle=4");
    const moved = await readPair(a, b);
    assert.equal(moved.states.get(day.occurrence_id), "voided");
    assert.equal(moved.occurrences.find(o => o.occurrenceId === day.occurrence_id)?.date, "2027-01-06");
    // Simular la pérdida de una fila de la versión actual. Tanto las citas como sus estados
    // perderían el mismo ID. El contraste de las dos listas, por sí solo, no lo detectaría.
    await db.query("UPDATE method_occurrences SET version=1 WHERE version=2 AND cycle=4");
    const broken = await planCut(a);
    const error = await send(a, "/plans/current", "GET", undefined, {}, 500);
    assert.equal(error.code, "internal");
    assert.deepEqual(Object.keys(error).sort(), ["code", "error"]);
    assert.deepEqual(await planCut(a), broken);
  } finally { ctx.db = priorDb; await db.close?.(); }
});
