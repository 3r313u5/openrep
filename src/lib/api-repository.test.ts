import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { SAVE_CHUNK, WARNING_ACCOUNT_UNAVAILABLE, WEEKS_PATH, createApiRepository } from "./api-repository.ts";
import type { ApiRequest } from "./api-repository.ts";
import { demoWeek, emptyWeek, shiftWeek } from "./training-model.ts";
import type { WeekData, Weeks } from "./training-model.ts";
import { createTrainingStore } from "./training-store.ts";

const WEEK = "2026-11-30";
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Servidor falso: guarda lo que recibe por PUT y lo devuelve por GET. `down` simula un corte. */
function fakeServer(initial: Weeks = {}) {
  const server = {
    weeks: { ...initial } as Record<string, unknown>,
    down: false,
    calls: [] as { method: string; keys: string[] }[],
    request: (async (path: string, init: { method?: string; body?: unknown } = {}) => {
      assert.equal(path, WEEKS_PATH);
      const method = init.method ?? "GET";
      const sent = method === "PUT" ? (init.body as { weeks: Record<string, unknown> }).weeks : {};
      server.calls.push({ method, keys: Object.keys(sent) });
      if (server.down) throw new Error("sin conexión");
      Object.assign(server.weeks, structuredClone(sent));
      return { weeks: structuredClone(server.weeks) };
    }) as ApiRequest,
  };
  return server;
}

function fakeEvents() {
  const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  return {
    addEventListener: (type: string, listener: EventListenerOrEventListenerObject) =>
      void (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(listener),
    removeEventListener: (type: string, listener: EventListenerOrEventListenerObject) =>
      void listeners.get(type)?.delete(listener),
    fire: (type: string, init: Record<string, unknown> = {}) => {
      for (const listener of listeners.get(type) ?? []) (listener as (event: Event) => void)({ type, ...init } as unknown as Event);
    },
  };
}

describe("repositorio de la cuenta (API)", () => {
  test("carga lo guardado y conserva null y 0 tal cual", async () => {
    const week = emptyWeek();
    week.volume.abs = 0;
    week.volume.pectoral = 12.5;
    const loaded = await createApiRepository(fakeServer({ [WEEK]: week }).request).load();
    assert.deepEqual(loaded, { weeks: { [WEEK]: week }, warning: "", corrupt: false, empty: false, migrated: false });
    assert.strictEqual(loaded.weeks[WEEK].volume.abs, 0);
    assert.strictEqual(loaded.weeks[WEEK].volume.biceps, null);
    assert.equal((await createApiRepository(fakeServer().request).load()).empty, true, "cuenta nueva: primera visita");
  });

  test("guardar envía solo las semanas modificadas y devuelve todas las de la cuenta", async () => {
    const other = shiftWeek(WEEK, -1)!;
    const server = fakeServer({ [other]: demoWeek() });
    const repository = createApiRepository(server.request);
    const edited: WeekData = { ...emptyWeek(), exercises: { press_banca: 4 } };
    const result = await repository.save({ [WEEK]: edited, [other]: emptyWeek() }, { dirtyWeeks: [WEEK] });
    assert.deepEqual(server.calls, [{ method: "PUT", keys: [WEEK] }]);
    assert.deepEqual(result, { ok: true, weeks: { [other]: demoWeek(), [WEEK]: edited } });
    // Sin nada modificado no hay petición.
    assert.deepEqual(await repository.save({ [WEEK]: edited }, { dirtyWeeks: [] }), { ok: true, weeks: { [WEEK]: edited } });
    assert.equal(server.calls.length, 1);
  });

  test("muchas semanas viajan en varias peticiones, todas por debajo del tope del servidor", async () => {
    const weeks: Weeks = {};
    for (let i = 0; i < SAVE_CHUNK * 2 + 5; i += 1) weeks[shiftWeek(WEEK, -i)!] = emptyWeek();
    const server = fakeServer();
    const result = await createApiRepository(server.request).save(weeks);
    assert.deepEqual(server.calls.map((call) => call.keys.length), [SAVE_CHUNK, SAVE_CHUNK, 5]);
    assert.equal(result.ok && Object.keys(result.weeks).length, SAVE_CHUNK * 2 + 5);
  });

  test("sin conexión: no carga a ciegas, no da nada por guardado y no lanza", async () => {
    const server = fakeServer({ [WEEK]: demoWeek() });
    server.down = true;
    const repository = createApiRepository(server.request);
    const loaded = await repository.load();
    assert.deepEqual([loaded.unavailable, loaded.empty, loaded.warning], [true, false, WARNING_ACCOUNT_UNAVAILABLE]);
    assert.deepEqual(await repository.save({ [WEEK]: emptyWeek() }), { ok: false, reason: "unavailable" });
    // Una respuesta sin semanas tampoco se toma por «cuenta vacía».
    const broken = createApiRepository((async () => ({})) as ApiRequest);
    assert.equal((await broken.load()).unavailable, true);
    assert.deepEqual(await broken.save({ [WEEK]: emptyWeek() }), { ok: false, reason: "unavailable" });
  });
});

describe("almacén sobre la cuenta", () => {
  test("si la primera carga falla no deja editar; al reintentar carga y ya guarda", async () => {
    const server = fakeServer({ [WEEK]: demoWeek() });
    server.down = true;
    const events = fakeEvents();
    const store = createTrainingStore(createApiRepository(server.request), events, false);
    const unsubscribe = store.subscribe(() => {});
    await tick();
    assert.deepEqual([store.getSnapshot().ready, store.getSnapshot().offline], [false, true]);
    assert.equal(store.getSnapshot().warning, WARNING_ACCOUNT_UNAVAILABLE);
    // Editar sin haber visto los datos no hace nada: la semana guardada no se pisa.
    store.setWeek(WEEK, emptyWeek());
    await tick();
    assert.deepEqual(server.calls.filter((call) => call.method === "PUT"), []);

    server.down = false;
    await store.reload();
    assert.deepEqual([store.getSnapshot().ready, store.getSnapshot().offline, store.getSnapshot().warning], [true, false, ""]);
    assert.deepEqual(store.getSnapshot().weeks, { [WEEK]: demoWeek() });
    assert.equal(store.getSnapshot().firstVisit, false);

    const edited = { ...demoWeek(), exercises: {} };
    store.setWeek(WEEK, edited);
    await tick();
    assert.equal(store.getSnapshot().save, "saved");
    assert.deepEqual(server.weeks[WEEK], edited);
    unsubscribe();
  });

  test("un guardado que falla queda pendiente y sale solo cuando vuelve la conexión", async () => {
    const server = fakeServer();
    const events = fakeEvents();
    const store = createTrainingStore(createApiRepository(server.request), events, false);
    const unsubscribe = store.subscribe(() => {});
    await tick();
    assert.equal(store.getSnapshot().firstVisit, true);

    server.down = true;
    const week = { ...emptyWeek(), exercises: { sentadilla: 5 } };
    store.setWeek(WEEK, week);
    await tick();
    assert.equal(store.getSnapshot().save, "failed");
    assert.deepEqual(store.getSnapshot().weeks[WEEK], week, "lo editado sigue en pantalla");
    assert.equal(server.weeks[WEEK], undefined);

    server.down = false;
    events.fire("online");
    await tick();
    assert.equal(store.getSnapshot().save, "saved");
    assert.deepEqual(server.weeks[WEEK], week);
    // Lo que cambie en el almacenamiento local de otra pestaña no recarga la cuenta.
    const reads = server.calls.filter((call) => call.method === "GET").length;
    events.fire("storage", { key: "openrep.v2" });
    await tick();
    assert.equal(server.calls.filter((call) => call.method === "GET").length, reads);
    unsubscribe();
  });
});
