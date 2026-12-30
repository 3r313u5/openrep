import assert from "node:assert/strict";
import { test } from "node:test";
import { provideTestLocks } from "./client-locks.test-support.ts";

import { confirmImport, createApiRepository, IMPORT_KEY, previewImport, type ApiRequest } from "./api-repository.ts";
import { createLocalSessionRepository, SESSIONS_KEY } from "./session-repository.ts";
import { saveTraining, STORAGE_KEY } from "./storage.ts";
import { demoWeek, emptyWeek, shiftWeek, type Weeks } from "./training-model.ts";
import { createTrainingStore } from "./training-store.ts";
import { startDraft, type CompletedSession } from "./live-session.ts";

provideTestLocks();

test("Las anotaciones suspendidas nunca se suman a la lectura ni se reenvían al activar el método", async () => {
  const events = new EventTarget();
  const weeks = { [monday]: emptyWeek() };
  let legacy = true, permit = false, writes = 0;
  const request: ApiRequest = async <T>(_path: string, init?: { method?: string }) => {
    if (init?.method === "PUT") writes++;
    return { weeks } as T;
  };
  const store = createTrainingStore(createApiRepository(request), events, false, {
    scope: "u:semana", current: () => true, editable: () => legacy, verifyEdit: async () => permit,
  });
  const stop = store.subscribe(check);
  await store.refresh();
  assert.equal(await store.setWeek(monday, demoWeek()), false);
  assert.equal(store.getSnapshot().pending, false);
  permit = true;
  const editing = store.subscribe(() => { if (store.getSnapshot().pending) legacy = false; });
  assert.equal(await store.setWeek(monday, demoWeek()), false);
  editing();
  events.dispatchEvent(new Event("online"));
  await store.reload();
  assert.deepEqual(store.getSnapshot().weeks, weeks);
  assert.equal(store.getSnapshot().readOnly, true);
  assert.equal(store.getSnapshot().pending, true);
  assert.equal(await store.setWeek(monday, demoWeek()), false);
  legacy = true;
  await store.refresh();
  assert.deepEqual(store.getSnapshot().weeks[monday], demoWeek());
  permit = false;
  await store.reload();
  assert.equal(writes, 0);
  stop();
});

const monday = "2026-11-30";
const both = { weeks: true, sessions: true };
const weeksOnly = { weeks: true, sessions: false };
const check = () => {};

function memory(): Storage {
  const values = new Map<string, string>();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: key => void values.delete(key),
    key: i => [...values.keys()][i] ?? null,
    clear: () => values.clear(),
    get length() { return values.size; },
  };
}

function session(i: number): CompletedSession {
  return {
    id: "00000000-0000-4000-8000-" + String(i).padStart(12, "0"), weekMonday: monday,
    startedAt: "2026-11-30T12:00:00.000Z", completedAt: "2026-11-30T12:30:00.000Z",
    plan: [{ exerciseId: "press_banca", target: { reps: 8, sets: 1, weightKg: 50, rir: 2, restSec: 90 } }],
    sets: [{ exerciseId: "press_banca", reps: 8, weightKg: 50, rir: 2, source: "tap", completedAt: "2026-11-30T12:10:00.000Z" }],
  };
}

function source(count: number) {
  const storage = memory();
  const weeks: Weeks = { [shiftWeek(monday, 1)!]: demoWeek() };
  for (let i = 0; i < count; i++) weeks[shiftWeek(monday, -i)!] = emptyWeek();
  saveTraining(storage, weeks);
  return storage;
}

function server() {
  const weeks: Weeks = {};
  const history = createLocalSessionRepository(() => storage);
  const storage = memory();
  const batches: string[] = [];
  const weekRequests: ("GET" | string[])[] = [];
  const request: ApiRequest = async <T>(path: string, init?: { body?: unknown }) => {
    if (path === "/api/weeks") {
      weekRequests.push("GET");
      return { weeks } as T;
    }
    if (path === "/api/v2/imports/weeks") {
      const incoming = (init?.body as { weeks: Weeks }).weeks;
      const keys = Object.keys(incoming);
      weekRequests.push(keys);
      batches.push("w" + keys.length);
      const conflictMondays = keys.filter(k => weeks[k] && JSON.stringify(weeks[k]) !== JSON.stringify(incoming[k]));
      if (conflictMondays.length) throw { code: "import_conflict", data: { conflictMondays } };
      const createdMondays = keys.filter(key => !weeks[key]);
      const existingMondays = keys.filter(key => !!weeks[key]);
      Object.assign(weeks, incoming);
      return { createdMondays, existingMondays } as T;
    }
    if (path === "/api/sessions") {
      const sessions = (init?.body as { sessions: CompletedSession[] }).sessions;
      batches.push("s" + sessions.length);
      const results = [];
      for (const item of sessions) {
        const saved = await history.complete(item);
        assert.ok(saved.ok);
        results.push({ id: item.id, outcome: saved.outcome });
      }
      return { results } as T;
    }
    assert.equal(path, "/api/sessions?week=" + monday);
    return await history.loadWeek(monday) as T;
  };
  return { request, batches, weekRequests, weeks, history };
}

test("T-IMP · una cuenta activada conserva el POST voluntario y comprueba por detalle sin GET v1", async () => {
  const storage = source(0);
  const local = createLocalSessionRepository(() => storage);
  assert.ok((await local.complete(session(1))).ok);
  const api = server();
  const paths: string[] = [];
  const send: ApiRequest = (path, init) => {
    paths.push(path);
    return api.request(path, init);
  };
  const copy = async (active: boolean) => confirmImport(storage, send, check, await previewImport(storage, "A"),
    { weeks: false, sessions: true }, async original => {
      assert.equal(original.id, session(1).id);
      return active;
    });
  assert.equal((await copy(true)).created, 1);
  assert.equal((await copy(false)).inactive, 1);
  assert.equal((await copy(true)).inactive, 1);
  assert.deepEqual(paths, ["/api/sessions"]);
});

test("T-IMP · conserva origen, excluye muestra, baja y sesión activa, repite sin escrituras y comprueba vigencia", async () => {
  const storage = source(51);
  const local = createLocalSessionRepository(() => storage);
  for (let i = 0; i < 23; i++) assert.ok((await local.complete(session(i))).ok);
  await local.voidSession(session(21).id);
  storage.setItem("openrep.live.v1:local", JSON.stringify(startDraft({ id: session(22).id, scope: "local", now: Date.now() })));
  const before = [storage.getItem(STORAGE_KEY), storage.getItem(SESSIONS_KEY)];
  const api = server();
  api.weeks[monday] = emptyWeek();
  await api.history.complete(session(0));
  await api.history.voidSession(session(0).id);
  const preview = await previewImport(storage, "A");
  assert.deepEqual([preview.weeks.length, preview.sessions.length], [51, 21]);
  await confirmImport(storage, api.request, check, preview, { weeks: false, sessions: false });
  assert.equal(storage.getItem(IMPORT_KEY), null);
  const result = await confirmImport(storage, api.request, check, preview, both);
  assert.deepEqual(result, { created: 70, existing: 1, inactive: 1 });
  await api.history.voidSession(session(1).id);
  const repeated = await confirmImport(storage, api.request, check, await previewImport(storage, "A"), both);
  assert.deepEqual(repeated, { created: 0, existing: 70, inactive: 2 });
  assert.deepEqual(api.batches, ["w50", "w1", "s20", "s1"]);
  assert.deepEqual([storage.getItem(STORAGE_KEY), storage.getItem(SESSIONS_KEY)], before);
  const other = await previewImport(storage, "B");
  assert.deepEqual([other.weeks, other.sessions, other.pending], [[], [], 0]);
});

test("T-IMP · rechaza todo el lote en conflicto y conserva selección para reanudar", async () => {
  const storage = source(2);
  const api = server();
  api.weeks[monday] = demoWeek();
  await assert.rejects(confirmImport(storage, api.request, check, await previewImport(storage, "A"), weeksOnly), /Conflicto.*2026-11-30/);
  assert.deepEqual(api.weeks, { [monday]: demoWeek() });
  assert.deepEqual(api.weekRequests, [[shiftWeek(monday, -1), monday]]);
  assert.equal((await previewImport(storage, "A")).pending, 2);
});

test("T-IMP · dos pestañas con igual selección, una sola reserva, sin copia tras cambiar el origen", async () => {
  const storage = source(2);
  const api = server();
  const preview = await previewImport(storage, "A");
  const results = await Promise.allSettled(["A", "B"].map(to =>
    confirmImport(storage, api.request, check, { ...preview, to }, weeksOnly)));
  assert.deepEqual(results.map(r => r.status), ["fulfilled", "rejected"]);
  assert.deepEqual(api.batches, ["w2"]);
  const stale = await previewImport(storage, "A");
  saveTraining(storage, { [monday]: demoWeek() });
  await assert.rejects(confirmImport(storage, api.request, check, stale, weeksOnly), /cambiado/);
  storage.setItem(IMPORT_KEY, "{");
  await assert.rejects(previewImport(storage, "A"));
  assert.equal(storage.getItem(IMPORT_KEY), "{");
});

test("T-CTA · A → B → A entre lotes y acuse perdido. La segunda visita decide si reanudar", async () => {
  const storage = source(51);
  const api = server();
  let generation = 1;
  const first: ApiRequest = async (path, init) => {
    const result = await api.request(path, init);
    generation += 2;
    return result as never;
  };
  const authorized = () => { if (generation !== 1) throw new Error("Acceso revocado"); };
  await assert.rejects(confirmImport(storage, first, authorized, await previewImport(storage, "A"), both), /revocado/);
  assert.deepEqual(api.batches, ["w50"]);
  assert.equal((await previewImport(storage, "B")).weeks.length, 0);
  const again = await previewImport(storage, "A");
  assert.equal(again.pending, 51);
  assert.deepEqual(api.batches, ["w50"]);
  const result = await confirmImport(storage, api.request, check, again, both);
  assert.deepEqual(result, { created: 1, existing: 50, inactive: 0 });
  const keys = again.weeks.map(item => item.key);
  assert.deepEqual(api.weekRequests, [keys.slice(0, 50), "GET", keys.slice(50)]);
  assert.equal(Object.keys(api.weeks).length, 51);
});

test("T-IMP · una discrepancia al reanudar frena todos los lotes y solo acredita las coincidencias", async () => {
  const storage = source(51);
  const api = server();
  const start = await previewImport(storage, "A");
  const first = start.weeks[0].key;
  const interrupted: ApiRequest = async () => { throw new Error("Sin respuesta"); };
  await assert.rejects(confirmImport(storage, interrupted, check, start, weeksOnly), /Sin respuesta/);
  api.weeks[first] = emptyWeek();
  api.weeks[monday] = demoWeek();
  const resume = () => previewImport(storage, "A").then(p => confirmImport(storage, api.request, check, p, weeksOnly));
  await assert.rejects(resume(), /Conflicto en 2026-11-30.*1 semana coincide/);
  assert.deepEqual(api.weekRequests, ["GET"]);
  assert.deepEqual(api.weeks, { [first]: emptyWeek(), [monday]: demoWeek() });
  assert.equal((await previewImport(storage, "A")).pending, 50);
  assert.deepEqual((await previewImport(storage, "B")).weeks, []);

  // La semana acreditada ya no figura en destino. No se recrea ni se da por vigente.
  const absent: ApiRequest = async <T>(path: string) => {
    assert.equal(path, "/api/weeks");
    return { weeks: {} } as T;
  };
  await assert.rejects(confirmImport(storage, absent, check, await previewImport(storage, "A"), weeksOnly),
    (error: Error) => error.message.includes(first));
});

test("T-IMP · una lectura fallida, inválida o revocada no autoriza enviar ni avanzar el registro", async () => {
  const storage = source(2);
  const interrupted: ApiRequest = async () => { throw new Error("Sin respuesta"); };
  await assert.rejects(confirmImport(storage, interrupted, check, await previewImport(storage, "A"), weeksOnly));
  const reserved = storage.getItem(IMPORT_KEY);
  const preview = await previewImport(storage, "A");
  for (const reason of ["red", "datos", "visita"]) {
    let active = true;
    const calls: string[] = [];
    const request: ApiRequest = async <T>(path: string) => {
      calls.push(path);
      if (reason === "red") throw new Error("Sin conexión");
      if (reason === "datos") return { weeks: { [monday]: null } } as T;
      active = false;
      return { weeks: { [monday]: emptyWeek() } } as T;
    };
    const current = () => { if (!active) throw new Error("Acceso revocado"); };
    await assert.rejects(confirmImport(storage, request, current, preview, weeksOnly), /Sin conexión|ilegible|revocado/);
    assert.deepEqual(calls, ["/api/weeks"]);
    assert.equal(storage.getItem(IMPORT_KEY), reserved);
  }
});

test("T-CTA · escritura aplazada y reconexión no cambian de titular. Al volver se contrasta la base", async () => {
  const events = new EventTarget();
  let active = "A1";
  let weeks: Weeks = {};
  const writes: string[] = [];
  function visit(id: string) {
    const scope = "u:" + id[0];
    const request: ApiRequest = async <T>(_path: string, init?: { body?: unknown }) => {
      if (init?.body) {
        writes.push(id);
        weeks = (init.body as { weeks: Weeks }).weeks;
      }
      return { weeks } as T;
    };
    const store = createTrainingStore(createApiRepository(request), events, false, { scope, current: () => active === id });
    const close = store.subscribe(check);
    return { store, close };
  }
  const a = visit("A1");
  await a.store.reload();
  const work = a.store.setWeek(monday, demoWeek());
  active = "B";
  events.dispatchEvent(new Event("online"));
  a.close();
  assert.equal(await work, false);
  const b = visit("B");
  await b.store.reload();
  assert.deepEqual(b.store.getSnapshot().weeks, {});
  b.close();
  active = "A2";
  const again = visit("A2");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(again.store.getSnapshot().weeks, { [monday]: demoWeek() });
  assert.deepEqual(writes, []);
  weeks = { [monday]: emptyWeek() };
  await again.store.reload();
  assert.equal(again.store.getSnapshot().conflict, true);
  assert.deepEqual(writes, []);
  again.close();
});
