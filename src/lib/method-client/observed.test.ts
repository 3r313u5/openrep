import assert from "node:assert/strict";
import test from "node:test";
import type { SessionRead } from "../method/contracts.ts";
import { applyCorrection } from "../method/history.ts";
import { addPosition, closeSession, registerSet, startSession } from "../method/session.ts";
import { observeSession, observedDocument } from "./observed.ts";
import { RowsForOwner } from "./storage.ts";
import { makeEnvelope, sessionKey } from "./transport.ts";

// Solo se simulan las peticiones del almacén. Las carreras y los abortos se prueban en IndexedDB.
function store() {
  const values = new Map<string, unknown>();
  const writes: string[] = [];
  function request(result: unknown) {
    const req = { result, onsuccess: () => {} };
    queueMicrotask(() => req.onsuccess());
    return req;
  }
  const table = {
    get: (key: string[]) => request(values.get(JSON.stringify(key))),
    put(value: unknown, key: string[]) {
      writes.push(key[1]);
      values.set(JSON.stringify(key), value);
      return request(key);
    },
    delete(key: string[]) {
      writes.push(key[1]);
      return request(values.delete(JSON.stringify(key)));
    },
    getAll: () => request([]),
  } as unknown as IDBObjectStore;
  const rows = () => new RowsForOwner(table, {
    owner: "u:A", generation: 1, current: () => true, legacyBlocked: () => false,
  });
  return { rows, writes };
}

const sessionId = "s";
const read = (rev: number): SessionRead => ({
  sessionId, rev, state: "completed", data: {
    provenance: "method", closure: closeSession(startSession({ sessionId, startedAt: "2027-01-01T10:00:00Z" }),
      { confirmEmpty: true, closedAt: "2027-01-01T10:10:00Z" }),
  },
});

test("una sesión libre cambia el historial sin depender de un resumen o de la agenda", async () => {
  const { rows, writes } = store();
  const first = rows();
  assert.ok(await observeSession(first, read(1)));
  assert.equal(first.invalidated, true);
  const count = writes.length;
  const repeated = rows();
  assert.ok(await observeSession(repeated, read(1)));
  assert.equal(writes.length, count);
  assert.equal(repeated.invalidated, false);
  await observeSession(rows(), read(2));
  assert.equal(await rows().get("counter", "activity"), 2);
  const tombstone = { sessionId, rev: 3, state: "voided" } as const;
  await observeSession(rows(), tombstone);
  const after = writes.length;
  assert.equal(await observeSession(rows(), read(2)), false);
  assert.equal(await observeSession(rows(), read(3)), false);
  assert.ok(await observeSession(rows(), { ...tombstone, data: null }));
  assert.equal(writes.length, after);
  assert.equal(await rows().get("counter", "activity"), 3);
  assert.equal(await rows().get("counter", "agenda"), undefined);
});

test("una reserva local sin acuse no adjudica su cita a la sesión de cuenta que ocupa el mismo ID", async () => {
  for (const winner of [read(1), { sessionId, rev: 2, state: "voided", data: null } as const]) {
    const { rows } = store();
    const hold = { sessionId, occurrenceId: "cita-local", opId: "intento", phase: "pending" } as const;
    await rows().put("session", hold, sessionId);
    await rows().put("occurrence", hold, hold.occurrenceId);
    assert.ok(await observeSession(rows(), winner));
    assert.equal(await rows().get("consumed", hold.occurrenceId), undefined);
    assert.deepEqual(await rows().get("occurrence", hold.occurrenceId), hold);
  }
});

test("un puntero no acredita series y la recuperación de la misma revisión se publica una vez", async () => {
  const { rows } = store();
  await observeSession(rows(), { sessionId, rev: 1, state: "completed" });
  assert.equal(await rows().get("counter", "activity"), undefined);
  await observeSession(rows(), { sessionId, rev: 1, state: "incomplete", data: null });
  await observeSession(rows(), read(1));
  await observeSession(rows(), read(1));
  assert.equal(await rows().get("counter", "activity"), 1);
});

test("una contradicción repetida no publica hasta cotejar todo el detalle con su fila", async () => {
  const { rows, writes } = store();
  const completed = read(1);
  const missing = { sessionId, rev: 1, state: "incomplete", data: null } as const;
  await observeSession(rows(), completed);
  await observeSession(rows(), missing);
  const after = writes.length;
  const sequence = (await rows().get("pointer", sessionId))?.sequence;
  assert.equal(await observeSession(rows(), completed), "disputed");
  await observeSession(rows(), missing);
  const other = read(1);
  if (other.data) other.data.closure.closedAt = "2027-01-01T10:11:00Z";
  for (const row of [other, { ...completed, sessionId: "otra" }, missing]) {
    assert.equal(await observeSession(rows(), completed, false, row), "disputed");
  }
  assert.equal(writes.length, after);
  assert.equal(await rows().get("counter", "activity"), 2);
  assert.equal(await observeSession(rows(), completed, false, read(1)), true);
  assert.notEqual((await rows().get("pointer", sessionId))?.sequence, sequence);
  assert.equal(await rows().get("counter", "activity"), 3);
  await observeSession(rows(), missing);
  await observeSession(rows(), read(2));
  assert.equal((await rows().get("pointer", sessionId))?.state, "completed");
  await observeSession(rows(), { ...missing, rev: 3, state: "voided" });
  assert.equal(await observeSession(rows(), completed, false, completed), false);
});

test("descubrir la página siguiente no altera el corte, una revisión posterior sí", async () => {
  const { rows } = store();
  const discovery = rows();
  await observeSession(discovery, read(1), true);
  assert.equal(discovery.invalidated, false);
  assert.equal(await discovery.get("counter", "cut"), undefined);
  const corrected = rows();
  await observeSession(corrected, read(2), true);
  await observeSession(corrected, { sessionId: "otra", rev: 1, state: "voided", data: null });
  assert.equal(corrected.invalidated, true);
  assert.equal(await corrected.get("counter", "activity"), 1);
  assert.equal(await corrected.get("counter", "cut"), 1);
});

test("una baja de documento conocida no se vuelve a escribir ni invalida la actividad", async () => {
  for (const kind of ["measure", "reference"] as const) {
    const { rows, writes } = store();
    const key = "/" + kind + "s/x";
    await rows().put("floor", { rev: 2, deleted: true }, key);
    await rows().put(kind, { rev: 2, data: null, deleted: true }, "x");
    const count = writes.length;
    const repeated = rows();
    await observedDocument(repeated, key, 2, true);
    await assert.rejects(observedDocument(rows(), key, 1, false));
    assert.equal(writes.length, count);
    assert.equal(repeated.invalidated, false);
    assert.equal(await rows().get("counter", "activity"), undefined);
  }
});

test("RC-18 · el detalle concurrente acompaña solo a la orden acusada y la baja lo sustituye", async () => {
  const { rows, writes } = store();
  const draft = addPosition(startSession({ sessionId, startedAt: "2027-01-01T10:00:00Z" }), {
    slotId: "s1", ordinal: 1, kind: "work", variant: "press_banca", unit: "reps", loadMode: "total",
    target: { weightKg: 60, reps: 10, seconds: null, rir: null, restSec: null },
  });
  const closure = closeSession(registerSet(draft, "s1", "2027-01-01T10:05:00Z", false),
    { closedAt: "2027-01-01T10:10:00Z" });
  const initial: SessionRead = { sessionId, rev: 1, state: "completed", data: { provenance: "method", closure } };
  const data = { sessionId, positionId: "s1", baseSetRev: 1, correctedAt: "2027-01-01T10:15:00Z",
    changes: { weightKg: 62.5 } };
  const corrected = applyCorrection(initial, 1, data);
  assert.ok(corrected);
  const envelope = await makeEnvelope({ owner: "u:A", generation: 1, current: () => true, legacyBlocked: () => false },
    { kind: "POST /sessions/{sessionId}/corrections", id: sessionId, baseRev: 1, data }, "scope");
  const { opId } = envelope.command;
  const proof = { opId, kind: envelope.kind, resourceId: sessionId, appliedRev: 2, fingerprint: envelope.fingerprint };
  const view = { opId, rev: 2, kind: envelope.kind, resourceId: sessionId, canRetry: false };
  await rows().put("inflight", opId, sessionKey(sessionId));
  await rows().put("operation", { envelope, view: { ...view, state: "queued" } }, opId);
  const observed = async () => (await rows().get("operation", opId))?.observed;
  await observeSession(rows(), initial);
  assert.equal(await observed(), undefined);
  await rows().put("operation", { envelope, view: { ...view, state: "acknowledged" }, receipt: proof }, opId);
  await observeSession(rows(), { sessionId, rev: 2, state: "incomplete" });
  assert.equal(await observed(), undefined);
  await observeSession(rows(), corrected);
  assert.deepEqual(await observed(), corrected);
  const count = writes.length;
  await observeSession(rows(), corrected);
  assert.equal(writes.length, count);
  const deleted = { sessionId, rev: 3, state: "voided", data: null } as const;
  await observeSession(rows(), deleted);
  assert.equal(await observeSession(rows(), corrected), false);
  assert.deepEqual(await observed(), deleted);
  assert.equal((await rows().get("operation", opId))?.view.state, "acknowledged");
});
