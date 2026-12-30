import assert from "node:assert/strict";
import test from "node:test";
import { addPosition, adjustPosition, answerRir, closeSession, registerSet, startSession } from "../method/session.ts";
import { correctActiveSet } from "./active.ts";
import { freeDraft, planSuperseded } from "./conflicts.ts";
import { ClientError } from "./storage.ts";
import { ROOT, segment, transport } from "./transport.ts";

const startedAt = "2026-12-29T22:58:00Z";
const closedAt = "2026-12-29T23:10:00Z";
const start = { sessionId: "primera", startedAt, startZone: "Europe/Madrid" };
const slot = { slotId: "serie", ordinal: 1, kind: "work", variant: "press_banca", unit: "reps", loadMode: "total",
  target: { weightKg: 0, reps: 10, seconds: null, rir: 2, restSec: 60 } } as const;

test("una decisión puede perder el borrador 4 sin que avance la propuesta 1", () => {
  const resource = { baseRev: 1, rev: 1 };
  const draft = { baseRev: 4, rev: 5 };
  assert.ok(planSuperseded({ resource, draft }, 5));
  assert.ok(planSuperseded({ resource, draft }));
  assert.ok(!planSuperseded({ resource, draft }, 2));
  assert.ok(!planSuperseded({ resource, draft }, 6));
  assert.ok(!planSuperseded({ resource, draft: { baseRev: 4, rev: 4 } }));
});

test("el PUT del borrador 2 puede perder el Perfil 1 mientras el borrador conserva su revisión", () => {
  const resource = { baseRev: 2, rev: 2 };
  const profile = { baseRev: 1, rev: 2 };
  assert.ok(planSuperseded({ resource, profile }, 2));
  assert.ok(planSuperseded({ resource, profile }));
  assert.ok(!planSuperseded({ resource, profile: { baseRev: 1, rev: 1 } }, 2));
  assert.ok(!planSuperseded({ resource, profile }, 3));
  assert.ok(planSuperseded({ resource: { baseRev: 2, rev: 3 }, profile: { baseRev: 1, rev: 1 } }, 3));
  assert.throws(() => planSuperseded({ resource: { baseRev: 2, rev: 1 }, profile }, 2), ClientError);
});

test("cada avance admite su propio indicio aunque hayan cambiado las dos revisiones", () => {
  const resource = { baseRev: 1, rev: 2 };
  const draft = { baseRev: 4, rev: 6 };
  assert.ok(planSuperseded({ resource, draft }, 2));
  assert.ok(planSuperseded({ resource, draft }, 5));
  assert.ok(!planSuperseded({ resource, draft }, 3));
  assert.ok(planSuperseded({ resource, draft: { baseRev: 4, rev: 4 } }, 2));
  assert.ok(!planSuperseded({ resource, draft: { baseRev: 4, rev: 4 } }, 4));
});

test("una lectura atrasada impide decidir aunque otra haya avanzado", () => {
  const uncertain = (error: unknown) => error instanceof ClientError && error.failure.reason === "uncertain";
  assert.throws(() => planSuperseded({ resource: { baseRev: 2, rev: 1 }, draft: { baseRev: 4, rev: 5 } }, 5), uncertain);
  assert.throws(() => planSuperseded({ resource: { baseRev: 3, rev: 4 }, draft: { baseRev: 4, rev: 3 } }, 4), uncertain);
});

test("el cambio de referencia no identifica el documento de un currentRev", () => {
  const resource = { baseRev: 0, rev: 0 };
  assert.ok(planSuperseded({ resource, changedPlan: true }));
  assert.ok(!planSuperseded({ resource, changedPlan: true }, 3));
  assert.ok(!planSuperseded({ resource }));
  assert.ok(planSuperseded({ resource: { baseRev: 3, rev: 4 } }, 4));
});

test("la libre conserva inicio, carga cero y esfuerzo declarado aunque se cierre al día siguiente", () => {
  const draft = addPosition(addPosition(startSession(start), slot), { ...slot, slotId: "pendiente" });
  const done = registerSet(adjustPosition(draft, "serie", { rir: "1" }), "serie", closedAt, true);
  const perceived = { answer: "value", rir: 0, answeredAt: closedAt } as const;
  const closure = closeSession(answerRir(done, "serie", perceived), { closedAt });
  const before = structuredClone(closure);
  const copy = freeDraft(closure, "nueva");
  assert.deepEqual(copy.start, { ...draft.start, sessionId: "nueva" });
  assert.equal(copy.start.habitDate, "2026-12-29");
  assert.equal(copy.positions.length, 1);
  assert.equal(copy.rest, null);
  const row = copy.positions[0];
  assert.deepEqual(row.perceived, perceived);
  assert.equal(row.done?.rir, 1);
  assert.equal(row.done?.v1Index, null);
  assert.equal(row.done?.weightKg, 0);
  const edited = correctActiveSet(copy, { type: "correct", id: "serie", adjustment: { weightKg: "62,5" }, rirVisible: true });
  assert.equal(edited.positions[0].done?.weightKg, 62.5);
  assert.deepEqual(closure, before);
});

test("la libre no inventa series vacías ni transforma un objetivo de bloque en esfuerzo declarado", () => {
  const draft = addPosition(startSession(start), slot);
  const empty = freeDraft(closeSession(draft, { closedAt, confirmEmpty: true }), "vacía");
  assert.deepEqual(empty.positions, []);
  const bulk = freeDraft(closeSession(draft, { closedAt, confirm: ["serie"] }), "otra");
  assert.equal(bulk.positions[0].done?.rirSource, "bulk_target");
  assert.equal(bulk.positions[0].perceived, null);
  assert.equal(bulk.start.occurrenceId, null);
  assert.equal(bulk.start.plannedAtStart, null);
});

test("una baja por cita exige la referencia histórica exacta en cada GET, también en pausa", async t => {
  const port = transport({ owner: "u:A", generation: 1, current: () => true, legacyBlocked: () => false });
  const id = segment("cita:á");
  const path = ROOT + "/history?occurrenceId=" + id;
  const voided = { sessionId: "ganadora", state: "voided", rev: 2, data: null };
  let reference: string | undefined;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(init.method, "GET");
    assert.equal(init.cache, "no-store");
    if (url.endsWith("/capabilities"))
      return Response.json({ minClient: 2, methodReadable: true, methodEnabled: false, dedupScope: null });
    return Response.json(voided, { headers: reference ? { "X-OpenRep-Occurrence": reference } : {} });
  });
  await port.capabilities();
  await assert.rejects(port.request("test", path));
  reference = id;
  assert.deepEqual(await port.request("test", path), voided);
  reference = "otra";
  await assert.rejects(port.request("test", path));
  assert.deepEqual(await port.request("test", ROOT + "/history?sessionId=ganadora"), voided);
});
