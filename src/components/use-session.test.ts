import assert from "node:assert/strict";
import { test } from "node:test";
import { createApiRepository } from "../lib/api-repository.ts";
import { emptyWeek, shiftWeek } from "../lib/training-model.ts";

import {
  accountRequest, ApiError, enterGuest, getSession, refreshSession, signIn, signOut, signUp,
} from "./use-session.ts";

type Packet = { path: string; headers: Headers; method: string; reply: (value: Response) => void };
function intercept() {
  const calls: Packet[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (input, init) => new Promise(resolve => {
    assert.equal(init?.credentials, "same-origin");
    assert.equal(init?.mode, "same-origin");
    assert.equal(init?.cache, "no-store");
    assert.equal(init?.redirect, "error");
    const headers = new Headers(init.headers);
    assert.equal(headers.get("X-OpenRep-Client"), "2");
    calls.push({ path: String(input), headers, method: init?.method ?? "GET", reply: resolve });
  });
  const reply = (index: number, status: number, data: unknown) =>
    calls[index].reply(Response.json(data, { status }));
  return { calls, reply, restore: () => { globalThis.fetch = original; } };
}

test("T-CTA · invitado, alta e inicio explícitos, A → B → A, respuestas y 401 tardíos, versión y salida", async t => {
  const { calls, reply, restore } = intercept();
  t.after(restore);
  const slow = refreshSession();
  enterGuest();
  reply(0, 200, { user: { id: "A" } });
  await slow;
  assert.equal(getSession().status, "guest");
  await assert.rejects(accountRequest(getSession())("/api/weeks"), { status: 400 });
  const signup = signUp("ejemplo@prueba.invalid", "sintetico", "A");
  reply(1, 201, { user: { id: "A" } });
  await signup;
  assert.deepEqual(calls.map(c => c.path), ["/api/auth/me", "/api/auth/register"]);
  assert.ok(calls.every(c => !c.headers.has("X-OpenRep-User")));

  const first = accountRequest(getSession());
  const old = first("/api/weeks");
  const expired = first("/api/sessions/marks");
  const delayed = first("/api/weeks", { method: "PUT", body: { weeks: {} } });
  const other = refreshSession();
  reply(5, 200, { user: { id: "B" } });
  await other;
  const second = accountRequest(getSession());
  reply(2, 200, { weeks: {} });
  await assert.rejects(old, { code: "stale" });
  assert.equal(getSession().user?.id, "B");
  const readB = second("/api/sessions/marks");
  reply(6, 200, { marks: {} });
  await readB;
  const back = refreshSession();
  reply(7, 200, { user: { id: "A" } });
  await back;
  reply(3, 401, { error: "Caducada" });
  await assert.rejects(expired, { code: "stale" });
  reply(4, 409, { code: "session_mismatch" });
  await assert.rejects(delayed, { code: "stale" });
  await assert.rejects(first("/api/weeks", { method: "PUT", body: {} }), { code: "stale" });
  assert.equal(getSession().user?.id, "A");
  assert.deepEqual(calls.slice(2).map(c => c.headers.get("X-OpenRep-User")), ["A", "A", "A", null, "B", null]);

  const current = accountRequest(getSession());
  const previous = current("/api/sessions?week=2026-11-30");
  const next = current("/api/sessions?week=2026-12-07");
  reply(9, 200, { sessions: [] });
  await next;
  reply(8, 401, {});
  await assert.rejects(previous, { code: "stale" });
  assert.equal(getSession().user?.id, "A");
  const mismatch = current("/api/weeks");
  reply(10, 409, { code: "session_mismatch" });
  await assert.rejects(mismatch, { status: 409 });
  assert.equal(getSession().status, "expired");

  const login = signIn("ejemplo@prueba.invalid", "sintetico");
  reply(11, 200, { user: { id: "A" } });
  await login;
  const leave = signOut();
  assert.equal(getSession().user, null);
  assert.equal(calls[12].headers.get("X-OpenRep-User"), "A");
  reply(12, 200, { ok: true });
  await leave;
  assert.equal(calls.length, 13);
  const loginAgain = signIn("ejemplo@prueba.invalid", "sintetico");
  reply(13, 200, { user: { id: "A" } });
  await loginAgain;
  const weeks = Object.fromEntries(Array.from({ length: 51 }, (_, i) =>
    [shiftWeek("2026-11-30", i), emptyWeek()]));
  const saving = createApiRepository(accountRequest(getSession())).save(weeks);
  assert.equal(calls[14].headers.get("X-OpenRep-User"), "A");
  const swap = refreshSession();
  reply(15, 200, { user: { id: "B" } });
  await swap;
  reply(14, 200, { weeks });
  assert.deepEqual(await saving, { ok: false, reason: "unavailable" });
  assert.equal(calls.length, 16, "la segunda tanda no se envía en B");
  const logoutB = signOut();
  reply(16, 200, { ok: true });
  await logoutB;

  const outdated = signUp("ejemplo@prueba.invalid", "sintetico", "");
  reply(17, 409, { code: "client_outdated" });
  await assert.rejects(outdated, e => e instanceof ApiError && e.message === "Actualiza la página");
  assert.equal(getSession().status, "outdated");
  const capabilities = accountRequest(getSession())("/api/v2/capabilities");
  assert.equal(calls[18].headers.has("X-OpenRep-User"), false);
  reply(18, 200, { minClient: 2, methodEnabled: false });
  assert.deepEqual(await capabilities, { minClient: 2, methodEnabled: false });
});

test("una baja invalida la lectura previa sin caducar la cuenta ni cancelar otras consultas", async t => {
  const { calls, reply, restore } = intercept();
  t.after(restore);
  const login = signIn("ejemplo@prueba.invalid", "sintetico");
  reply(0, 200, { user: { id: "A" } });
  await login;
  const access = getSession();
  let valid = true;
  const inspect = accountRequest(access, () => valid);
  const previous = inspect("/api/sessions?week=2026-12-28");
  const other = accountRequest(access)("/api/sessions?week=2026-12-21");
  valid = false;
  reply(1, 401, { error: "Consulta obsoleta" });
  await assert.rejects(previous, { code: "stale" });
  assert.equal(getSession(), access);
  reply(2, 200, { sessions: [] });
  assert.deepEqual(await other, { sessions: [] });
  await assert.rejects(inspect("/api/sessions?week=2026-12-28"), { code: "stale" });
  assert.equal(calls.length, 3);
});
