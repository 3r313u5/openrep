// Pruebas de transporte y persistencia. El proceso de prueba solo abre PGlite en memoria.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import test, { after, before, beforeEach } from "node:test";
import type { CompletedSession } from "../live-session.ts";
import { sessionWeek } from "../live-session.ts";
import { CATALOG_VERSION, OPERATION_KINDS } from "../method/contracts.ts";
import type {
  MethodProfile, Occurrence, OperationCommand, PlanDraft, PlanSlot, PlanVersion, SessionClosure, SessionRead,
} from "../method/contracts.ts";
import { latestSessions, projectV1 } from "../method/history.ts";
import { exerciseHistory, habit, offerRirPractice, sessionTotals } from "../method/metrics.ts";
import { buildPlanReview } from "../method/review.ts";
import { usefulMinutes } from "../method/plan.ts";
import { RULES_VERSION } from "../method/rules.ts";
import {
  addPosition, adjustPosition, answerRir, closeSession, proposePosition, registerSet, reviewClosure,
  setPositionState, startOccurrence, startSession, substitutePosition,
} from "../method/session.ts";
import { EXERCISES } from "../training-exercises.ts";
import { emptyWeek } from "../training-model.ts";
import * as api from "./api.ts";
import { getAppContext } from "./context.ts";
import type { AppContext } from "./context.ts";
import { createPgliteExecutor } from "./db.ts";
import type { SqlExecutor } from "./db.ts";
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
async function account(enabled = true) {
  const request = new Request(host + "/api/auth/register", {
    method: "POST", headers: { ...protocol, "x-forwarded-for": "192.0.2." + (++sourceIndex) },
    body: JSON.stringify({ email: randomUUID() + "@example.test", password: "solo-prueba-de-servidor" }),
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

const templates = [
  ...OPERATION_KINDS.map(k => k.split(" ")[1]), "/operations/{opId}", "/closures/{opId}", "/plans/{planId}/versions/{v}",
  "/plans/{planId}/proposals/{proposalId}", "/plans/current", "/references", "/measures", "/history", "/habit",
  "/capabilities", "/imports/weeks",
];
type NextRoute = (request: Request, context: { params: Promise<api.Params> }) => Promise<Response>;

async function send(a: Account, path: string, method = "GET", bytes?: string, headers: Record<string, string> = {}, status = 200) {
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
  const body = await reply.json();
  assert.equal(reply.status, status, method + " " + template + " " + (body.code ?? reply.status));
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

function failing(db: SqlExecutor, pattern: RegExp): SqlExecutor {
  return {
    mode: db.mode, query: (sql, args) => db.query(sql, args),
    transaction: run => db.transaction(tx => run({
      ...tx, query: (sql, args) => {
        if (pattern.test(sql)) throw new Error("Fallo sintético inducido");
        return tx.query(sql, args);
      },
    })),
  };
}

test("003 · actualización de 001/002 con original y baja, fallo tardío, dos arranques y lectura antes de escribir", async () => {
  const db = await createPgliteExecutor();
  try {
    await db.query("CREATE TABLE schema_migrations (id TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL)");
    for (const migration of MIGRATIONS.slice(0, 2)) {
      for (const sql of migration.statements) await db.query(sql);
      await db.query("INSERT INTO schema_migrations VALUES ($1,now())", [migration.id]);
    }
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
      assert.equal((await db.query("SELECT id FROM schema_migrations")).length, 3);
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
      assert.deepEqual(await send(a, path + "/draft"), { rev: 5, data: other });
      assert.deepEqual(await send(a, "/plans/current"), prior);
      await send(a, path + "/versions/2", "GET", undefined, {}, 404);
      assert.equal(await receipts(a), n);
      assert.deepEqual(await planCut(a), before);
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
  const a = await account(), b = await account();
  await put(a, "/profile", profile);
  const base = await initialPlan(a, "plan");
  const agenda: Occurrence[] = (await send(a, "/plans/current")).occurrences;
  assert.ok(agenda.length >= 2);
  assert.deepEqual((await send(a, "/plans/current")).occurrences, agenda);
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
  const race = await Promise.allSettled([send(a, "/closures", "POST", JSON.stringify(order)), post(a, "/closures", second)]);
  assert.equal(race.filter(r => r.status === "fulfilled").length, 1);
  const [failure] = race.filter(r => r.status === "rejected");
  assert.match(String(failure.reason), /occurrence_conflict/);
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
  await post(a, "/closures", pending);
  const resumed = await detail(a, pending.start.sessionId);
  assert.deepEqual(resumed.data?.closure.start.origin, pending.start.origin);
  assert.equal((await post(a, "/closures", scheduled(current, repeat.occurrenceId), 0, 409)).code, "occurrence_conflict");
  await post(a, "/sessions/" + winner.sessionId + "/void", null, 1);
  await post(a, "/closures", scheduled(current, firstDate.occurrenceId));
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
  assert.deepEqual(await send(a, "/plans/current"), { rev: 0, data: null, occurrences: [] });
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
  ctx.db = failing(db, /INSERT INTO method_current/);
  try { await post(a, versions, accept(1), 0, 500); }
  finally { ctx.db = db; }
  for (const table of ["method_versions", "method_agenda", "method_occurrences", "method_current"]) {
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

test("Agenda · editar en la segunda semana no desplaza las citas y el bloque siguiente usa identidades nuevas", async () => {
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
    assert.ok(other.length && other.every(o => !prior.some(p => p.occurrenceId === o.occurrenceId)));
  } finally { ctx.now = clock; }
});

async function planCut(a: Account) {
  const sums: Record<string, string> = {};
  for (const table of ["method_versions", "method_current", "method_agenda", "method_occurrences", "method_proposals",
    "method_receipts", "method_documents", "method_accounts"]) {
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
