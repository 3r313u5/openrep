import assert from "node:assert/strict";
import test from "node:test";
import { effectiveSession } from "../../lib/method/history.ts";
import { transport } from "../../lib/method-client/transport.ts";
import type { Access, MethodState } from "../../lib/method-client/types.ts";
import { sessionSource } from "./destination.ts";
import { accountWeek, inspectLegacy } from "./account-history.ts";

const access: Access = { owner: "u:A", generation: 1, current: () => true, legacyBlocked: () => false };
const state: MethodState = {
  status: "ready", guest: false, readable: false, writable: false, active: null, pending: [], summaries: [],
  agendaRevision: 0, activityRevision: 0, preferences: { practice: false, achievements: true, challenges: true },
};

test("el acceso no abre sesiones anteriores durante el arranque, una pausa legible o un fallo", () => {
  assert.equal(sessionSource(state), "legacy");
  assert.equal(sessionSource({ ...state, guest: true }), "local");
  assert.equal(sessionSource({ ...state, readable: true }), "method");
  assert.equal(sessionSource({ ...state, status: "loading" }), "blocked");
  assert.equal(sessionSource({ ...state, previous: "adopted" }), "blocked");
  assert.equal(sessionSource({ ...state, failure: { ok: false, reason: "uncertain" } }), "blocked");
});

test("solo una respuesta expresa permite v1 y un 409 de otra generación no expulsa a la cuenta", async t => {
  let active = true;
  const ended: string[] = [];
  const port = transport({ ...access, current: () => active, invalidate: reason => ended.push(reason) });
  const held = Promise.withResolvers<Response>();
  const sent = Promise.withResolvers<void>();
  const responses = [{ methodEnabled: false }, {}, { methodEnabled: true },
    { methodEnabled: false, methodReadable: true }, { methodEnabled: false, methodReadable: null }];
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    assert.equal(path, "/api/v2/capabilities");
    assert.equal(new Headers(init.headers).get("X-OpenRep-User"), "A");
    assert.equal(new Headers(init.headers).get("X-OpenRep-Client"), "2");
    if (responses.length) return Response.json({ minClient: 2, ...responses.shift() });
    sent.resolve();
    return held.promise;
  });
  assert.equal(port.legacy(), false);
  for (const [legacy, readable] of [[true, false], [false, false], [false, false], [false, true], [false, false]]) {
    await port.capabilities();
    assert.equal(port.legacy(), legacy);
    assert.equal(port.readable(), readable);
    assert.equal(port.scope(), null);
  }
  const reply = port.capabilities();
  await sent.promise;
  active = false;
  held.resolve(Response.json({ code: "client_outdated" }, { status: 409 }));
  await assert.rejects(reply);
  assert.deepEqual(ended, []);
});

const sessionId = "00000000-0000-4000-8000-000000000001";
const original = {
  id: sessionId, status: "completed", weekMonday: "2026-12-28",
  startedAt: "2026-12-29T12:53:00.000Z", completedAt: "2026-12-29T12:55:00.000Z",
  plan: [{ exerciseId: "press_banca", target: { reps: 10, sets: 1, weightKg: 60, rir: null, restSec: 90 } }],
  sets: [{ exerciseId: "press_banca", completedAt: "2026-12-29T12:54:00.000Z", weightKg: 60, reps: 10, rir: null, source: "tap" }],
} satisfies import("../../lib/live-session.ts").StoredSession;
const first = effectiveSession({ sessionId, rev: 1, provenance: "legacy", v1: original });
const removed = effectiveSession({ sessionId, rev: 2, provenance: "legacy", voided: true });

test("una sesión legada solo se reconoce por sus series efectivas y la baja prevalece", async () => {
  const records = { session: async () => ({ ok: true as const, value: first }) };
  assert.equal(await inspectLegacy(records, original), "found");
  assert.equal(await inspectLegacy(records, { ...original, sets: [{ ...original.sets[0], reps: 9 }] }), "unknown");
  assert.equal(await inspectLegacy({ session: async () => ({ ok: true, value: removed }) }, original), "voided");
  assert.equal(await inspectLegacy({ session: async () => ({ ok: false, reason: "not_found" }) }, original), "unknown");
});

test("el resumen semanal pagina por fecha civil sin sumar bajas ni convertir una lectura fallida en cero", async () => {
  const value = await accountWeek({
    history: async query => {
      assert.equal(query?.from, "2026-12-28");
      assert.equal(query?.to, "2027-01-03");
      return { ok: true, value: query.cursor ? { items: [removed], nextCursor: null } : { items: [first], nextCursor: "p2" } };
    },
  }, "2026-12-28", () => true);
  assert.deepEqual(value, { counts: {}, sessions: 0, workSets: 0 });
  const live = await accountWeek({
    history: async () => ({ ok: true, value: { items: [first], nextCursor: null } }),
  }, "2026-12-28", () => true);
  assert.equal(live?.workSets, 1);
  assert.equal(await accountWeek({ history: async () => ({ ok: false, reason: "unavailable" }) },
    "2026-12-28", () => true), undefined);
});
