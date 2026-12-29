import assert from "node:assert/strict";
import test from "node:test";
import type { SessionRead } from "../method/contracts.ts";
import { closeSession, startSession } from "../method/session.ts";
import { observeSession, observedDocument } from "./observed.ts";
import { RowsForOwner } from "./storage.ts";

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

test("un puntero no acredita series y la recuperación de la misma revisión se publica una vez", async () => {
  const { rows } = store();
  await observeSession(rows(), { sessionId, rev: 1, state: "completed" });
  assert.equal(await rows().get("counter", "activity"), undefined);
  await observeSession(rows(), { sessionId, rev: 1, state: "incomplete", data: null });
  await observeSession(rows(), read(1));
  await observeSession(rows(), read(1));
  assert.equal(await rows().get("counter", "activity"), 1);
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
