import test from "node:test";
import assert from "node:assert/strict";
import { closureDetail, recoveredSession, sessionMode } from "./destination.ts";
import { addPosition, closeSession, registerSet, startSession } from "../../lib/method/session.ts";
import type { Operation } from "../../lib/method-client/types.ts";

const ready = { status: "ready", active: null, readable: true, pending: [], summaries: [] } as const;

test("el retorno de lectura requiere la misma sesión acreditada y una revisión al menos tan reciente", () => {
  const draft = startSession({ sessionId: "C", startedAt: "2027-01-01T10:00:00Z" });
  const state = { ...ready, active: { rev: 4, draft, selection: null, openRestAfter: null } };
  assert(recoveredSession(state, "C", 4));
  assert(recoveredSession(state, "C", 3));
  assert(!recoveredSession(state, "C", 5));
  assert(!recoveredSession(state, "B", 4));
  assert(!recoveredSession(ready, "C", 4));
  assert(!recoveredSession({ ...state, status: "blocked" }, "C", 4));
  assert(!recoveredSession({ ...state, readable: false }, "C", 4));
  assert(!recoveredSession({ ...state, failure: { ok: false, reason: "uncertain" } }, "C", 4));
});
const op: Operation = { opId: "cierre", resourceId: "sesion", kind: "POST /closures", state: "acknowledged",
  rev: 5, canRetry: false };

test("con C activa se puede consultar B o A sin abrir un resumen ni otro cierre", () => {
  const start = (sessionId: string) => startSession({ sessionId, startedAt: "2027-01-01T10:00:00Z" });
  const active = { rev: 3, draft: start("C"), selection: null, openRestAfter: null };
  const copy = (id: string) => {
    const draft = addPosition(start(id), { slotId: "s1", ordinal: 1, kind: "work", variant: "press_banca",
      unit: "reps", loadMode: "total", target: { weightKg: 60, reps: 10, seconds: null, rir: null, restSec: 90 } });
    const frozen = closeSession(registerSet(draft, "s1", "2027-01-01T10:05:00Z", false),
      { closedAt: "2027-01-01T10:10:00Z" });
    return { ...op, opId: "op-" + id, resourceId: id, frozen };
  };
  const a = copy("A"), b = copy("B");
  const summary: Operation = { ...op, state: "confirmed", resourceId: "A", current: {
    sessionId: "A", state: "completed", rev: 1, data: { provenance: "method", closure: a.frozen },
  } };
  const state = { ...ready, active, pending: [a, b], summaries: [summary] };
  for (const { opId, rev } of [b, a]) assert.deepEqual(closureDetail(state, "pending", opId), { kind: "pending", opId, rev });
  assert.equal(closureDetail(state, "pending", "ajeno"), undefined);
  assert.equal(closureDetail({ ...state, pending: [a] }, "pending", b.opId), undefined);
  assert.equal(closureDetail(state, "summary", summary.opId), undefined);
  assert.equal(closureDetail({ ...state, active: null }, "summary", summary.opId)?.opId, summary.opId);
});

test("la copia v1 se ofrece una sola vez, la adopción interrumpida se reanuda y finishing sigue separado", () => {
  assert.equal(sessionMode(ready, "active", false), "adopt");
  assert.equal(sessionMode({ ...ready, previous: "staged" }, "active", false), "adopt");
  assert.equal(sessionMode({ ...ready, previous: "adopted" }, "active", false), "method");
  assert.equal(sessionMode({ ...ready, previous: "changed" }, "active", false), "recover");
  assert.equal(sessionMode(ready, "finishing", false), "frozen");
  assert.equal(sessionMode({ ...ready, previous: "adopted" }, undefined, true), "recover");
});

test("el registro compatible requiere una lectura válida y ninguna copia de método que pueda reabrirse", () => {
  const prior = { ...ready, readable: false };
  assert.equal(sessionMode(prior, undefined, false), "compatible");
  assert.equal(sessionMode({ ...prior, status: "blocked" }, undefined, false), "recover");
  assert.equal(sessionMode({ ...prior, failure: { ok: false, reason: "uncertain" } }, "active", false), "recover");
  assert.equal(sessionMode({ ...prior, pending: [op] }, undefined, false), "recover");
  assert.equal(sessionMode({ ...prior, previous: "adopted" }, "active", false), "recover");
});

test("un cierre pendiente solo abre su detalle, sin promover el acuse o la baja a resumen", () => {
  const state = { ...ready, pending: [op] };
  assert.deepEqual(closureDetail(state, "pending", op.opId), { kind: "pending", opId: op.opId, rev: 5 });
  assert.equal(closureDetail(state, "pending", "otro"), undefined);
  assert.equal(closureDetail({ ...state, readable: false }, "pending", op.opId), undefined);
  assert.equal(closureDetail({ ...ready, summaries: [op] }, "summary", op.opId), undefined);
  for (const status of ["incomplete", "voided"] as const) {
    const current = { sessionId: op.resourceId, state: status, data: null, rev: 3 };
    assert.equal(closureDetail({ ...ready, summaries: [{ ...op, state: "confirmed", current }] },
      "summary", op.opId), undefined);
  }
});
