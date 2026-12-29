import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { INITIAL_LIVE_STATE, createLiveController } from "./live-controller.ts";
import type { LiveController, LiveControllerOptions } from "./live-controller.ts";
import { draftKey, readDraft, signalKey } from "./live-draft.ts";
import type { CompletedSession, DraftScope } from "./live-session.ts";
import { canonicalSession } from "./live-session.ts";
import { SESSIONS_KEY, createLocalSessionRepository } from "./session-repository.ts";
import type { CompleteResult, SessionRepository } from "./session-repository.ts";
import { STORAGE_KEY } from "./storage.ts";

const WEEK = "2026-11-30";
const T0 = Date.parse("2026-12-02T10:00:00.000Z"); // miércoles de la semana 2026-11-30
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const BENCH_TARGET = { sets: 3, reps: 8, weightKg: 70, rir: 2, restSec: 90 };
const PULLUP_TARGET = { sets: 3, reps: 8, weightKg: 0, rir: null, restSec: 90 };

/** `localStorage` falso, compartido entre «pestañas». `failWrites` simula la cuota llena. */
function fakeStorage(initial: Record<string, string> = {}) {
  const data = new Map<string, string>(Object.entries(initial));
  const storage = {
    failWrites: null as null | ((key: string) => boolean),
    getItem: (key: string) => data.get(key) ?? null,
    setItem(key: string, value: string) {
      if (storage.failWrites?.(key)) throw new Error("QuotaExceededError");
      data.set(key, String(value));
    },
    removeItem: (key: string) => void data.delete(key),
    raw: (key: string) => data.get(key) ?? null,
    snapshot: () => JSON.stringify([...data.entries()].sort(([a], [b]) => (a < b ? -1 : 1))),
  };
  return storage;
}
type FakeStorage = ReturnType<typeof fakeStorage>;

function fakeEvents() {
  const listeners = new Map<string, Set<(event: Event) => void>>();
  return {
    addEventListener: (type: string, listener: unknown) =>
      void (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(listener as (event: Event) => void),
    removeEventListener: (type: string, listener: unknown) => void listeners.get(type)?.delete(listener as (event: Event) => void),
    count: (type: string) => listeners.get(type)?.size ?? 0,
    fire(type: string, init: Record<string, unknown> = {}) {
      for (const listener of [...(listeners.get(type) ?? [])]) listener({ type, ...init } as unknown as Event);
    },
  };
}

function fakeClock() {
  let t = T0;
  return { now: () => t, advance: (ms: number) => void (t += ms) };
}

/** Repositorio de prueba: delega en uno real, anota cada `complete` y deja guionizar sus respuestas. */
function spy(inner: SessionRepository) {
  const spied = {
    calls: [] as CompletedSession[],
    /** Respuestas por orden: «pass» delega, «lost» guarda y pierde la respuesta, o un fallo concreto. */
    script: [] as Array<"pass" | "lost" | CompleteResult>,
    gate: null as Promise<void> | null,
    loadWeekCalls: 0,
    repo: {
      loadWeek: (week: string) => {
        spied.loadWeekCalls += 1;
        return inner.loadWeek(week);
      },
      loadMarks: () => inner.loadMarks(),
      voidSession: (id: string) => inner.voidSession(id),
      replaceUnreadable: () => inner.replaceUnreadable(),
      exportCompleted: () => inner.exportCompleted(),
      async complete(session: CompletedSession): Promise<CompleteResult> {
        spied.calls.push(structuredClone(session));
        if (spied.gate) await spied.gate;
        const next = spied.script.shift() ?? "pass";
        if (next === "pass") return inner.complete(session);
        if (next === "lost") {
          await inner.complete(session);
          return { ok: false, reason: "unavailable", message: "sin red" };
        }
        return next;
      },
    } satisfies SessionRepository,
  };
  return spied;
}

let ids = 0;
function make(storage: FakeStorage, over: Partial<LiveControllerOptions> & { repository?: SessionRepository; clock?: ReturnType<typeof fakeClock> } = {}) {
  const events = fakeEvents();
  const doc = Object.assign(fakeEvents(), { visibilityState: "visible" });
  const clock = over.clock ?? fakeClock();
  const repository = over.repository ?? createLocalSessionRepository(() => storage);
  const controller = createLiveController({
    scope: "local" as DraftScope,
    storage,
    repository,
    events,
    doc,
    now: clock.now,
    newId: () => uuid((ids += 1)),
    ...over,
  } as LiveControllerOptions);
  return { controller, events, doc, clock, repository };
}

/** Controlador ya suscrito y con la primera lectura hecha. */
async function open(storage: FakeStorage, over: Parameters<typeof make>[1] = {}) {
  const made = make(storage, over);
  const unsubscribe = made.controller.subscribe(() => {});
  await made.controller.load();
  await made.controller.showWeek(WEEK);
  return { ...made, unsubscribe };
}

/** Empieza una sesión con banca (70 kg, RIR 2) y dominadas (0 kg, sin RIR). */
function plan(controller: LiveController) {
  assert.deepEqual(controller.start(), { ok: true });
  assert.deepEqual(controller.addExercise("press_banca", BENCH_TARGET), { ok: true });
  assert.deepEqual(controller.addExercise("dominadas", PULLUP_TARGET), { ok: true });
}

describe("P2-T6 · pestañas", () => {
  test("dos controladores sobre el mismo almacenamiento graban una serie cada uno y se conservan las dos", async () => {
    const storage = fakeStorage();
    const a = await open(storage);
    plan(a.controller);
    const b = await open(storage); // otra pestaña: lee el mismo borrador
    assert.equal(b.controller.getSnapshot().draft?.plan.length, 2);

    assert.deepEqual(a.controller.recordSet("press_banca"), { ok: true });
    assert.equal(a.controller.getSnapshot().draft?.sets.length, 1);
    assert.deepEqual(b.controller.recordSet("dominadas"), { ok: true });
    // B no había visto la serie de A, pero escribe sobre lo que hay guardado, no sobre su memoria.
    const stored = readDraft(storage, "local").draft;
    assert.equal(stored?.sets.length, 2);
    assert.deepEqual(stored?.sets.map((set) => set.exerciseId), ["press_banca", "dominadas"]);
    assert.equal(a.controller.getSnapshot().draft?.sets.length, 1, "A todavía no se ha enterado");

    a.events.fire("storage", { key: draftKey("local") });
    b.events.fire("storage", { key: draftKey("local") });
    assert.equal(a.controller.getSnapshot().draft?.sets.length, 2);
    assert.equal(b.controller.getSnapshot().draft?.sets.length, 2);
  });

  test("dos pestañas pueden registrar series sin ningún evento entre medias y no se pierde ninguna", async () => {
    const storage = fakeStorage();
    const a = await open(storage);
    plan(a.controller);
    const b = await open(storage);
    for (let i = 0; i < 3; i += 1) {
      a.clock.advance(1000);
      assert.equal(a.controller.recordSet("press_banca").ok, true);
      assert.equal(b.controller.recordSet("press_banca", { reps: 5, weightKg: 72.5, rir: 1 }).ok, true);
    }
    assert.equal(readDraft(storage, "local").draft?.sets.length, 6);
  });

  test("empezar en la segunda pestaña no pisa la sesión de la primera", async () => {
    const storage = fakeStorage();
    const a = await open(storage);
    plan(a.controller);
    const b = await open(storage);
    const second = b.controller.start();
    assert.equal(second.ok, false);
    assert.equal(readDraft(storage, "local").draft?.id, a.controller.getSnapshot().draft?.id);
  });

  test("una pestaña que termina limpia el borrador en la otra y le refresca las sesiones", async () => {
    const storage = fakeStorage();
    const a = await open(storage);
    plan(a.controller);
    a.controller.recordSet("press_banca");
    const b = await open(storage);
    assert.ok(b.controller.getSnapshot().draft);
    assert.deepEqual(await a.controller.finish(), { ok: true });
    b.events.fire("storage", { key: draftKey("local") });
    b.events.fire("storage", { key: SESSIONS_KEY });
    await b.controller.whenIdle();
    assert.equal(b.controller.getSnapshot().draft, null);
    assert.equal(b.controller.getSnapshot().weekSessions.length, 1);
  });

  test("K5: dos pestañas terminan la misma sesión, un envío y convergencia al comprobar", async () => {
    const storage = fakeStorage();
    const spied = spy(createLocalSessionRepository(() => storage));
    let release!: () => void;
    spied.gate = new Promise<void>(resolve => { release = resolve; });
    const a = await open(storage, { repository: spied.repo });
    plan(a.controller);
    a.controller.recordSet("press_banca");
    a.controller.recordSet("press_banca");
    const id = a.controller.getSnapshot().draft!.id;
    const b = await open(storage, { repository: spied.repo });
    const first = a.controller.finish();
    const competing = await b.controller.finish();
    assert.equal(competing.ok, false);
    assert.equal(spied.calls.length, 1);
    assert.equal(spied.calls[0].id, id);
    assert.equal(b.controller.getSnapshot().draft?.frozen?.id, id);
    assert.equal(b.controller.discard(id).ok, false);
    assert.equal(await b.controller.checkPending(), "absent");
    assert.equal(storage.raw(SESSIONS_KEY), null);
    release();
    assert.deepEqual(await first, { ok: true });
    b.events.fire("storage", { key: draftKey("local") });
    b.events.fire("storage", { key: signalKey("local") });
    assert.equal(readDraft(storage, "local").draft, null);
    for (const tab of [a, b]) {
      await tab.controller.whenIdle();
      assert.equal(tab.controller.scope, "local");
      assert.equal(tab.controller.getSnapshot().draft, null);
      assert.deepEqual(tab.controller.getSnapshot().weekSessions, [spied.calls[0]]);
    }
    const stored = JSON.parse(storage.raw(SESSIONS_KEY)!).sessions;
    assert.deepEqual(Object.keys(stored), [id]);
    assert.equal(stored[id].sets.length, 2);
    assert.equal(spied.calls.length, 1);
    plan(a.controller);
    const later = storage.raw(draftKey("local"));
    assert.equal((await b.controller.finish()).ok, false);
    assert.equal(storage.raw(draftKey("local")), later);
  });
});

describe("P2-T7 · envío", () => {
  test("K1: un doble finish() hace una sola llamada al repositorio", async () => {
    const storage = fakeStorage();
    const real = createLocalSessionRepository(() => storage);
    const spied = spy(real);
    let release!: () => void;
    spied.gate = new Promise<void>((resolve) => (release = resolve));
    const { controller } = await open(storage, { repository: spied.repo });
    plan(controller);
    controller.recordSet("press_banca");
    const first = controller.finish();
    const second = controller.finish();
    assert.strictEqual(first, second, "la misma promesa");
    assert.equal(controller.getSnapshot().finishing, "sending");
    release();
    assert.deepEqual(await first, { ok: true });
    assert.equal(spied.calls.length, 1);
    assert.equal(controller.getSnapshot().weekSessions.length, 1);
    assert.equal(controller.getSnapshot().finishing, "idle");
  });

  test("K1: un doble toque en «Completar como planificado» también cuenta una vez", async () => {
    const storage = fakeStorage();
    const spied = spy(createLocalSessionRepository(() => storage));
    let release!: () => void;
    spied.gate = new Promise<void>((resolve) => (release = resolve));
    const { controller } = await open(storage, { repository: spied.repo });
    plan(controller);
    const first = controller.completeAsPlanned();
    const second = controller.completeAsPlanned();
    const third = controller.finish();
    assert.strictEqual(first, second);
    assert.strictEqual(first, third);
    release();
    assert.deepEqual(await first, { ok: true });
    assert.equal(spied.calls.length, 1);
    const [session] = spied.calls;
    assert.equal(session.sets.length, 6);
    assert.ok(session.sets.every((set) => set.source === "plan"));
    // null sigue siendo null y 0 sigue siendo 0 (I1).
    const pullUps = session.sets.filter((set) => set.exerciseId === "dominadas");
    assert.ok(pullUps.every((set) => set.weightKg === 0 && set.rir === null && set.reps === 8));
    const bench = session.sets.filter((set) => set.exerciseId === "press_banca");
    assert.ok(bench.every((set) => set.weightKg === 70 && set.rir === 2));
  });

  test("terminar sin series da error, no llama al repositorio y sigue activa", async () => {
    const storage = fakeStorage();
    const spied = spy(createLocalSessionRepository(() => storage));
    const { controller } = await open(storage, { repository: spied.repo });
    plan(controller);
    const result = await controller.finish();
    assert.equal(result.ok, false);
    assert.equal(spied.calls.length, 0);
    assert.equal(controller.getSnapshot().draft?.status, "active");
    assert.equal((await createControllerWithoutSession().finish()).ok, false);
  });

  test("unavailable conserva la carga exacta y online no reenvía ni libera lo ya guardado", async () => {
    const storage = fakeStorage();
    const spied = spy(createLocalSessionRepository(() => storage));
    spied.script = ["lost"];
    const { controller, events } = await open(storage, { repository: spied.repo });
    plan(controller);
    controller.recordSet("press_banca");
    controller.recordSet("dominadas", { reps: null, weightKg: 0, rir: null });
    assert.equal((await controller.finish()).ok, false);
    const state = controller.getSnapshot();
    assert.equal(state.finishing, "failed");
    assert.equal(state.finishIssue, "unavailable");
    assert.equal(state.draft?.status, "finishing");
    const key = draftKey("local");
    const raw = storage.raw(key)!;
    assert.deepEqual(JSON.parse(raw).frozen, spied.calls[0]);
    const prior = storage.snapshot();
    events.fire("online");
    events.fire("online");
    await controller.whenIdle();
    assert.equal(await controller.checkPending(), "found");
    assert.equal(storage.snapshot(), prior);
    assert.equal(storage.raw(key), raw);
    assert.equal(spied.calls.length, 1);
    // Acción local expresa. Se acredita la copia vigente sin reenviarla.
    assert.deepEqual(await controller.retry(), { ok: true });
    await controller.whenIdle();
    assert.equal(controller.getSnapshot().finishing, "idle");
    assert.equal(controller.getSnapshot().draft, null);
    assert.equal(storage.raw(key), null);
    assert.deepEqual(controller.getSnapshot().weekSessions, [spied.calls[0]]);
    assert.equal(Object.keys(JSON.parse(storage.raw(SESSIONS_KEY)!).sessions).length, 1);
    events.fire("online");
    await controller.whenIdle();
    assert.equal(spied.calls.length, 1);
  });

  test("visibilitychange solo revalida. La ausencia comprobada local permite una acción idéntica", async () => {
    const storage = fakeStorage();
    const spied = spy(createLocalSessionRepository(() => storage));
    spied.script = [{ ok: false, reason: "unavailable", message: "sin guardar" }];
    const { controller, doc } = await open(storage, { repository: spied.repo });
    plan(controller);
    controller.recordSet("press_banca");
    await controller.finish();
    const raw = storage.raw(draftKey("local"))!;
    const reads = spied.loadWeekCalls;
    for (const visibilityState of ["hidden", "visible", "hidden", "visible"]) {
      doc.visibilityState = visibilityState;
      doc.fire("visibilitychange");
      await controller.whenIdle();
      assert.equal(spied.calls.length, 1);
      assert.equal(storage.raw(draftKey("local")), raw);
      assert.equal(storage.raw(SESSIONS_KEY), null);
    }
    assert.equal(spied.loadWeekCalls, reads + 2);
    assert.equal(await controller.checkPending(), "absent");
    assert.equal(spied.calls.length, 1);
    assert.deepEqual(await controller.retry(), { ok: true });
    assert.equal(spied.calls.length, 2);
    assert.equal(JSON.stringify(spied.calls[1]), JSON.stringify(spied.calls[0]));
    assert.equal(controller.getSnapshot().draft, null);
    assert.deepEqual(controller.getSnapshot().weekSessions, [spied.calls[0]]);
  });

  test("K3: recrear desde finishing y reconectar conserva la copia y solo la consulta expresamente", async () => {
    const storage = fakeStorage();
    const lost = spy(createLocalSessionRepository(() => storage));
    lost.script = ["lost"];
    const first = await open(storage, { repository: lost.repo });
    plan(first.controller);
    first.controller.recordSet("press_banca");
    await first.controller.finish();
    first.unsubscribe();
    const raw = storage.raw(draftKey("local"))!;
    assert.equal(JSON.parse(raw).status, "finishing");
    assert.deepEqual(JSON.parse(raw).frozen, lost.calls[0]);
    const reload = spy(createLocalSessionRepository(() => storage));
    const second = await open(storage, { repository: reload.repo });
    second.events.fire("online");
    second.doc.fire("visibilitychange");
    await second.controller.whenIdle();
    assert.equal(await second.controller.checkPending(), "found");
    assert.equal(reload.calls.length, 0);
    assert.equal(storage.raw(draftKey("local")), raw);
    assert.deepEqual(second.controller.getSnapshot().draft?.frozen, lost.calls[0]);
    assert.deepEqual(await second.controller.retry(), { ok: true });
    assert.equal(second.controller.getSnapshot().draft, null);
    assert.equal(reload.calls.length, 0);
    assert.equal(Object.keys(JSON.parse(storage.raw(SESSIONS_KEY)!).sessions).length, 1);
  });

  test("invalid y limit devuelven el borrador a active, con el mensaje del servidor", async () => {
    for (const reason of ["invalid", "limit"] as const) {
      const storage = fakeStorage();
      const spied = spy(createLocalSessionRepository(() => storage));
      spied.script = [{ ok: false, reason, message: `texto del servidor (${reason})` }];
      const { controller } = await open(storage, { repository: spied.repo });
      plan(controller);
      controller.recordSet("press_banca");
      const result = await controller.finish();
      assert.deepEqual(result, { ok: false, error: `texto del servidor (${reason})` });
      const state = controller.getSnapshot();
      assert.equal(state.draft?.status, "active", reason);
      assert.equal(state.draft?.frozen, null, reason);
      assert.equal(readDraft(storage, "local").draft?.status, "active", reason);
      assert.equal(state.finishing, "idle");
      assert.equal(state.message, `texto del servidor (${reason})`);
      // Se puede corregir y volver a terminar.
      assert.equal(controller.recordSet("press_banca").ok, true);
      assert.deepEqual(await controller.finish(), { ok: true });
    }
  });

  for (const reason of ["mismatch", "unauthorized", "conflict"] as const) {
    test(reason + " congela en su ámbito sin convertir el fallo en permiso de reintento", async () => {
      const storage = fakeStorage();
      const spied = spy(createLocalSessionRepository(() => storage));
      spied.script = [{ ok: false, reason, message: "x" }];
      const { controller, events } = await open(storage, { scope: "u:cuenta-a", repository: spied.repo });
      plan(controller);
      controller.recordSet("press_banca");
      const result = await controller.finish();
      assert.equal(result.ok, false, reason);
      const state = controller.getSnapshot();
      assert.equal(state.finishing, "failed", reason);
      assert.equal(state.finishIssue, reason);
      assert.equal(state.draft?.status, "finishing", reason);
      assert.deepEqual(state.draft?.frozen, spied.calls[0]);
      assert.equal(readDraft(storage, "u:cuenta-a").draft?.status, "finishing", reason);
      assert.equal(storage.raw(SESSIONS_KEY), null);
      assert.notEqual(state.message, "");
      assert.doesNotMatch(state.message, /se guardará/i);
      const prior = storage.snapshot();
      events.fire("online");
      await controller.whenIdle();
      assert.equal(await controller.checkPending(), "absent");
      assert.equal((await controller.retry()).ok, false);
      assert.equal((await controller.confirmReplaceHistory()).ok, false);
      assert.equal(spied.calls.length, 1);
      assert.equal(storage.snapshot(), prior);
    });
  }

  test("K8: 401 y A → B → A. Solo la segunda A puede comprobar, nunca reenvía", async () => {
    const storage = fakeStorage();
    const server = account(fakeStorage());
    const expired = spy(server.repo);
    expired.script = [{ ok: false, reason: "unauthorized", message: "caducada" }];
    let generation = 1;
    const first = await open(storage, { scope: SCOPE_A, repository: expired.repo, current: () => generation === 1 });
    plan(first.controller);
    first.controller.recordSet("press_banca");
    await first.controller.finish();
    assert.equal(expired.calls.length, 1);
    const raw = storage.raw(draftKey(SCOPE_A))!;
    assert.deepEqual(JSON.parse(raw).frozen, expired.calls[0]);
    server.hold = true;
    const late = first.controller.checkPending();
    server.hold = false;
    first.unsubscribe();
    generation = 2;
    const reads = server.loadWeekCalls;
    const b = await open(storage, { scope: SCOPE_B, current: () => generation === 2 });
    assert.equal(b.controller.getSnapshot().draft, null);
    assert.equal(await b.controller.checkPending(), "unknown");
    assert.equal((await b.controller.retry()).ok, false);
    assert.equal(server.loadWeekCalls, reads);
    assert.equal(first.controller.getSnapshot(), INITIAL_LIVE_STATE);
    assert.equal((await first.controller.retry()).ok, false);
    assert.equal(first.controller.discard(expired.calls[0].id).ok, false);
    b.unsubscribe();
    const local = await open(storage, { scope: "local" });
    assert.equal(local.controller.getSnapshot().draft, null);
    local.unsubscribe();

    generation = 3;
    const back = spy(server.repo);
    const again = await open(storage, { scope: SCOPE_A, repository: back.repo, current: () => generation === 3 });
    again.events.fire("online");
    await again.controller.whenIdle();
    assert.equal(await again.controller.checkPending(), "absent");
    assert.equal((await again.controller.retry()).ok, false);
    // El servidor de prueba termina de hacer visible la sesión durante la segunda visita.
    await server.repo.complete(expired.calls[0]);
    assert.equal(await again.controller.checkPending(), "found");
    server.release();
    assert.equal(await late, "stale");
    assert.equal(back.calls.length, 0);
    assert.equal(expired.calls.length, 1);
    assert.equal(storage.raw(draftKey(SCOPE_A)), raw);
    assert.deepEqual(again.controller.getSnapshot().draft?.frozen, expired.calls[0]);
    assert.deepEqual(await server.repo.loadWeek(WEEK), { ok: true, blocked: false, sessions: [expired.calls[0]] });
  });

  test("el ámbito u:A nunca lee ni borra el borrador local ni el de u:B", async () => {
    const storage = fakeStorage();
    const local = await open(storage, { scope: "local" });
    plan(local.controller);
    local.controller.recordSet("press_banca");
    const other = await open(storage, { scope: "u:cuenta-b" as DraftScope });
    plan(other.controller);
    other.controller.recordSet("dominadas");
    const localRaw = storage.raw(draftKey("local"));
    const otherRaw = storage.raw(draftKey("u:cuenta-b"));
    assert.ok(localRaw && otherRaw);

    const a = await open(storage, { scope: "u:cuenta-a" as DraftScope });
    assert.equal(a.controller.getSnapshot().draft, null, "no ve el de nadie más");
    assert.equal(a.controller.getSnapshot().draftUnreadable, false);
    plan(a.controller);
    a.controller.recordSet("press_banca");
    a.controller.recordSet("press_banca");
    assert.deepEqual(await a.controller.finish(), { ok: true });
    plan(a.controller);
    assert.deepEqual(a.controller.discard(a.controller.getSnapshot().draft!.id), { ok: true });
    assert.equal(a.controller.discardUnreadable().ok, false);
    // Un evento de otra clave tampoco la toca.
    a.events.fire("storage", { key: draftKey("local") });
    assert.equal(a.controller.getSnapshot().draft, null);

    assert.equal(storage.raw(draftKey("local")), localRaw);
    assert.equal(storage.raw(draftKey("u:cuenta-b")), otherRaw);
    assert.equal(storage.raw(draftKey("u:cuenta-a")), null);
  });

  test("salir y volver a entrar en la misma cuenta conserva el borrador; en otro ámbito no se ve", async () => {
    const storage = fakeStorage();
    const first = await open(storage, { scope: "u:cuenta-a" as DraftScope });
    plan(first.controller);
    first.controller.recordSet("press_banca");
    first.controller.recordSet("press_banca");
    const savedDraft = first.controller.getSnapshot().draft;
    first.unsubscribe(); // cierra sesión: el controlador desaparece, el borrador queda

    const local = await open(storage, { scope: "local" });
    assert.equal(local.controller.getSnapshot().draft, null, "fuera de la cuenta no es visible");
    assert.equal(local.controller.start().ok, true, "y se puede empezar otra sin tocarlo");
    local.unsubscribe();

    const back = await open(storage, { scope: "u:cuenta-a" as DraftScope });
    assert.deepEqual(back.controller.getSnapshot().draft, savedDraft);
    assert.equal(back.controller.getSnapshot().draft?.sets.length, 2);
    const other = await open(storage, { scope: "u:cuenta-b" as DraftScope });
    assert.equal(other.controller.getSnapshot().draft, null);
  });

  test("un borrador guardado bajo la clave de un ámbito pero de otro es ilegible y no se aplica", async () => {
    const storage = fakeStorage();
    const mine = await open(storage, { scope: "local" });
    plan(mine.controller);
    mine.controller.recordSet("press_banca");
    const text = storage.raw(draftKey("local"))!;
    storage.setItem(draftKey("u:cuenta-a"), text); // declara scope "local" pero está en la clave de u:cuenta-a
    const a = await open(storage, { scope: "u:cuenta-a" as DraftScope });
    assert.equal(a.controller.getSnapshot().draft, null);
    assert.equal(a.controller.getSnapshot().draftUnreadable, true);
    assert.equal(a.controller.start().ok, false);
    assert.equal(storage.raw(draftKey("u:cuenta-a")), text, "no se sobrescribe");
    assert.equal(a.controller.discardUnreadable().ok, true);
    assert.equal(storage.raw(draftKey("u:cuenta-a")), null);
    assert.equal(storage.raw(draftKey("local")), text, "el de verdad sigue en su ámbito");
    assert.equal(a.controller.start().ok, true);
  });

  test("un borrador ilegible no se sobrescribe ni se edita hasta descartarlo", async () => {
    const storage = fakeStorage({ [draftKey("local")]: "{esto no es un borrador" });
    const before = storage.snapshot();
    const { controller } = await open(storage);
    const state = controller.getSnapshot();
    assert.equal(state.ready, true);
    assert.equal(state.draft, null);
    assert.equal(state.draftUnreadable, true);
    for (const result of [
      controller.start(),
      controller.addExercise("press_banca"),
      controller.recordSet("press_banca"),
      controller.discard(uuid(1)),
      await controller.finish(),
    ]) {
      assert.equal(result.ok, false);
    }
    assert.equal(storage.snapshot(), before);
    assert.deepEqual(controller.discardUnreadable(), { ok: true });
    assert.equal(controller.getSnapshot().draftUnreadable, false);
    assert.equal(controller.start().ok, true);
  });

  test("una sesión ya congelada no se puede editar ni descartar mientras se envía", async () => {
    const storage = fakeStorage();
    const spied = spy(createLocalSessionRepository(() => storage));
    let release!: () => void;
    spied.gate = new Promise<void>((resolve) => (release = resolve));
    const { controller } = await open(storage, { repository: spied.repo });
    plan(controller);
    controller.recordSet("press_banca");
    const sending = controller.finish();
    assert.equal(controller.recordSet("press_banca").ok, false);
    assert.equal(controller.addExercise("remo_con_barra").ok, false);
    assert.equal(controller.discard(controller.getSnapshot().draft!.id).ok, false);
    release();
    await sending;
    assert.equal(controller.getSnapshot().draft, null);
  });

  test("blocked: proteger el original es obligatorio antes de recuperar una única sesión local", async () => {
    const storage = fakeStorage({ [SESSIONS_KEY]: "{roto" });
    const spied = spy(createLocalSessionRepository(() => storage));
    const { controller, events } = await open(storage, { repository: spied.repo });
    assert.equal(controller.getSnapshot().historyBlocked, true);
    plan(controller);
    controller.recordSet("press_banca");
    const result = await controller.finish();
    assert.equal(result.ok, false);
    let state = controller.getSnapshot();
    assert.equal(state.finishIssue, "blocked");
    assert.equal(state.draft?.status, "finishing");
    const raw = storage.raw(draftKey("local"));
    assert.deepEqual(JSON.parse(raw!).frozen, spied.calls[0]);
    events.fire("online");
    await controller.whenIdle();
    assert.equal(await controller.checkPending(), "blocked");
    assert.equal((await controller.retry()).ok, false);
    assert.equal(spied.calls.length, 1);
    for (const key of ["openrep.sessions.v1.backup", SESSIONS_KEY]) {
      storage.failWrites = k => k === key;
      assert.equal((await controller.confirmReplaceHistory()).ok, false);
      assert.equal(storage.raw(SESSIONS_KEY), "{roto");
      assert.equal(storage.raw(draftKey("local")), raw);
      assert.equal(spied.calls.length, 1);
    }
    storage.failWrites = null;
    assert.deepEqual(await controller.confirmReplaceHistory(), { ok: true });
    await controller.whenIdle();
    state = controller.getSnapshot();
    assert.equal(state.draft, null);
    assert.equal(state.historyBlocked, false);
    assert.deepEqual(state.weekSessions, [spied.calls[0]]);
    assert.equal(storage.raw("openrep.sessions.v1.backup"), "{roto");
    assert.equal(spied.calls.length, 2);
    assert.equal(JSON.stringify(spied.calls[1]), JSON.stringify(spied.calls[0]));
    assert.deepEqual(Object.keys(JSON.parse(storage.raw(SESSIONS_KEY)!).sessions), [spied.calls[0].id]);
  });

  test("una anulación local prevalece sobre la copia y el resultado existing", async () => {
    const storage = fakeStorage();
    const spied = spy(createLocalSessionRepository(() => storage));
    spied.script = ["lost"];
    const { controller } = await open(storage, { repository: spied.repo });
    plan(controller);
    controller.recordSet("press_banca");
    await controller.finish();
    const id = spied.calls[0].id;
    await controller.voidSession(id);
    await controller.whenIdle();
    const prior = storage.snapshot();
    assert.equal((await controller.retry()).ok, false);
    assert.equal(spied.calls.length, 1);
    assert.equal(storage.snapshot(), prior);
    assert.deepEqual(controller.getSnapshot().weekSessions, []);
    assert.deepEqual(controller.getSnapshot().draft?.frozen, spied.calls[0]);
    assert.equal(JSON.parse(storage.raw(SESSIONS_KEY)!).sessions[id].status, "voided");
  });

  test("una respuesta de guardado local sin lectura coincidente no retira la copia", async () => {
    const storage = fakeStorage();
    const spied = spy(createLocalSessionRepository(() => storage));
    spied.script = [{ ok: true, outcome: "created" }];
    const { controller } = await open(storage, { repository: spied.repo });
    plan(controller);
    controller.recordSet("press_banca");
    assert.equal((await controller.finish()).ok, false);
    const raw = storage.raw(draftKey("local"));
    assert.deepEqual(JSON.parse(raw!).frozen, spied.calls[0]);
    assert.equal(await controller.checkPending(), "absent");
    assert.equal(storage.raw(draftKey("local")), raw);
    assert.deepEqual(controller.getSnapshot().weekSessions, []);
    assert.deepEqual(await controller.retry(), { ok: true });
    assert.equal(storage.raw(draftKey("local")), null);
    assert.deepEqual(controller.getSnapshot().weekSessions, [spied.calls[0]]);
  });

  test("openrep.v2 no cambia en todo el recorrido", async () => {
    const v2 = '{"version":2,"weeks":{"2026-11-30":{"intacto":true}}}';
    const storage = fakeStorage({ [STORAGE_KEY]: v2 });
    const { controller } = await open(storage);
    plan(controller);
    controller.recordSet("press_banca");
    await controller.finish();
    const id = controller.getSnapshot().weekSessions[0].id;
    await controller.voidSession(id);
    assert.equal(storage.raw(STORAGE_KEY), v2);
  });
});

/** Un controlador sin sesión, para comprobar que las acciones no lanzan. */
function createControllerWithoutSession() {
  return make(fakeStorage()).controller;
}

describe("flujo de la sesión", () => {
  test("el estado de servidor es fijo y el real entra al suscribirse", async () => {
    const storage = fakeStorage();
    const { controller, events, doc } = make(storage);
    assert.strictEqual(controller.getServerSnapshot(), INITIAL_LIVE_STATE);
    assert.strictEqual(controller.getSnapshot(), INITIAL_LIVE_STATE);
    assert.equal(INITIAL_LIVE_STATE.ready, false);
    let notified = 0;
    const unsubscribe = controller.subscribe(() => (notified += 1));
    assert.equal(controller.getSnapshot().ready, false, "la primera emisión no ocurre dentro de subscribe");
    await controller.load();
    assert.equal(controller.getSnapshot().ready, true);
    assert.ok(notified > 0);
    assert.deepEqual([events.count("storage"), events.count("online"), doc.count("visibilitychange")], [1, 1, 1]);
    unsubscribe();
    assert.deepEqual([events.count("storage"), events.count("online"), doc.count("visibilitychange")], [0, 0, 0]);
  });

  test("registrar una serie arranca el descanso y los retoques se arrastran a la siguiente", async () => {
    const storage = fakeStorage();
    const { controller, clock } = await open(storage);
    plan(controller);
    assert.equal(controller.recordSet("press_banca").ok, true);
    const first = controller.getSnapshot().draft!;
    assert.equal(first.rest?.exerciseId, "press_banca");
    assert.equal(Date.parse(first.rest!.endsAt) - clock.now(), 90_000);
    assert.equal(controller.recordSet("press_banca", { reps: 6, weightKg: 75, rir: 1 }).ok, true);
    assert.equal(controller.recordSet("press_banca").ok, true);
    const sets = controller.getSnapshot().draft!.sets;
    assert.deepEqual(sets.slice(1).map((s) => [s.reps, s.weightKg, s.rir]), [[6, 75, 1], [6, 75, 1]]);
    assert.equal(controller.extendRest().ok, true);
    assert.equal(controller.skipRest().ok, true);
    assert.equal(controller.getSnapshot().draft?.rest, null);
    assert.equal(controller.removeSet(0).ok, true);
    assert.equal(controller.getSnapshot().draft?.sets.length, 2);
    assert.equal(controller.recordSet("remo_con_barra").ok, false, "un ejercicio que no está en el plan");
    assert.equal(controller.removeExercise("press_banca").ok, false, "con series no se quita");
  });

  test("las acciones sobre un borrador inexistente devuelven error y no lanzan", async () => {
    const { controller } = await open(fakeStorage());
    for (const result of [
      controller.addExercise("press_banca"),
      controller.removeExercise("press_banca"),
      controller.setTarget("press_banca", BENCH_TARGET),
      controller.recordSet("press_banca"),
      controller.removeSet(0),
      controller.extendRest(),
      controller.skipRest(),
      controller.discardUnreadable(),
      await controller.retry(),
      await controller.finish(),
      await controller.completeAsPlanned(),
    ]) {
      assert.equal(result.ok, false);
    }
    assert.deepEqual(controller.discard(uuid(1)), { ok: true }, "descartar lo que no hay no falla");
  });

  test("los objetivos no válidos se rechazan sin redondear", async () => {
    const storage = fakeStorage();
    const { controller } = await open(storage);
    controller.start();
    assert.equal(controller.addExercise("press_banca", { ...BENCH_TARGET, sets: 0 }).ok, false);
    assert.equal(controller.addExercise("press_banca", { ...BENCH_TARGET, weightKg: 7.3 }).ok, false);
    assert.equal(controller.addExercise("press_banca", { ...BENCH_TARGET, reps: 0 }).ok, false);
    assert.equal(controller.getSnapshot().draft?.plan.length, 0);
    assert.equal(controller.addExercise("press_banca", { ...BENCH_TARGET, weightKg: 0, rir: 0, restSec: 0 }).ok, true);
    const target = controller.getSnapshot().draft!.plan[0].target;
    assert.deepEqual([target.weightKg, target.rir, target.restSec], [0, 0, 0]);
    assert.equal(controller.recordSet("press_banca").ok, true);
    assert.equal(controller.getSnapshot().draft?.rest, null, "restSec 0: sin descanso");
  });

  test("el objetivo de un ejercicio sale de su última marca y, sin marca, del predeterminado", async () => {
    const storage = fakeStorage();
    const first = await open(storage);
    plan(first.controller);
    first.controller.recordSet("press_banca");
    await first.controller.finish();
    await first.controller.whenIdle();
    assert.deepEqual(first.controller.getSnapshot().marks.press_banca?.target, BENCH_TARGET);
    assert.equal(first.controller.getSnapshot().marksReady, true);

    first.clock.advance(60_000);
    assert.equal(first.controller.start().ok, true);
    assert.equal(first.controller.addExercise("press_banca").ok, true);
    assert.equal(first.controller.addExercise("remo_con_barra").ok, true);
    const [bench, row] = first.controller.getSnapshot().draft!.plan;
    assert.deepEqual(bench.target, BENCH_TARGET);
    assert.deepEqual(row.target, { sets: 3, reps: 10, weightKg: null, rir: 2, restSec: 90 });
  });

  test("al terminar, el mapa recibe la sesión una sola vez y las marcas se actualizan al momento", async () => {
    const storage = fakeStorage();
    const { controller } = await open(storage);
    plan(controller);
    controller.recordSet("press_banca");
    controller.recordSet("dominadas", { reps: 8, weightKg: 0, rir: null });
    await controller.finish();
    const state = controller.getSnapshot();
    assert.equal(state.weekSessions.length, 1);
    assert.equal(state.weekSessions[0].weekMonday, WEEK);
    assert.ok((state.marks.press_banca?.bestE1rmKg ?? 0) > 0);
    assert.strictEqual(state.marks.dominadas?.bestE1rmKg, null);
    assert.strictEqual(state.marks.dominadas?.sets[0].weightKg, 0);
    assert.strictEqual(state.marks.dominadas?.sets[0].rir, null);
    await controller.whenIdle();
    assert.equal(controller.getSnapshot().weekSessions.length, 1, "la reconciliación no la duplica");
  });

  test("I2: la semana se fija al empezar aunque se termine el lunes", async () => {
    const storage = fakeStorage();
    const clock = fakeClock();
    // Domingo 06-12-2026 a las 22:30Z = 23:30 en Madrid.
    const sunday = Date.parse("2026-12-06T22:30:00.000Z");
    clock.advance(sunday - clock.now());
    const { controller } = await open(storage, { clock });
    await controller.showWeek("2026-11-30");
    plan(controller);
    controller.recordSet("press_banca");
    clock.advance(60 * 60_000); // ya es lunes en Madrid
    assert.deepEqual(await controller.finish(), { ok: true });
    assert.equal(controller.getSnapshot().weekSessions[0]?.weekMonday, "2026-11-30");
    await controller.showWeek("2026-12-07");
    await controller.whenIdle();
    assert.equal(controller.getSnapshot().weekSessions.length, 0);
  });

  test("showWeek carga las sesiones de su semana y descarta una respuesta vieja", async () => {
    const storage = fakeStorage();
    const first = await open(storage);
    plan(first.controller);
    first.controller.recordSet("press_banca");
    await first.controller.finish();
    await first.controller.whenIdle();

    const real = createLocalSessionRepository(() => storage);
    let releaseOld!: () => void;
    const oldGate = new Promise<void>((resolve) => (releaseOld = resolve));
    const slow = {
      ...real,
      async loadWeek(week: string) {
        if (week === WEEK) await oldGate;
        return real.loadWeek(week);
      },
    };
    const made = make(storage, { repository: slow });
    made.controller.subscribe(() => {});
    const loadingOld = made.controller.showWeek(WEEK);
    assert.equal(made.controller.getSnapshot().sessionsReady, false);
    const loadingNew = made.controller.showWeek("2026-12-07");
    await loadingNew;
    assert.equal(made.controller.getSnapshot().sessionsReady, true);
    assert.equal(made.controller.getSnapshot().week, "2026-12-07");
    releaseOld();
    await loadingOld;
    assert.equal(made.controller.getSnapshot().weekSessions.length, 0, "la respuesta vieja no pisa la semana nueva");
    assert.equal(made.controller.getSnapshot().week, "2026-12-07");
    assert.equal((await made.controller.showWeek("no-es-una-semana")) ?? undefined, undefined);
    assert.equal(made.controller.getSnapshot().week, "2026-12-07");
  });

  test("sin lectura de sesiones: sessionsReady false y sessionsOffline true; vuelve con la red", async () => {
    const storage = fakeStorage();
    const real = createLocalSessionRepository(() => storage);
    let down = true;
    const flaky: SessionRepository = {
      ...real,
      loadWeek: async (week) => (down ? { ok: false, reason: "unavailable", message: "sin red" } : real.loadWeek(week)),
      loadMarks: async () => (down ? { ok: false, reason: "unavailable", message: "sin red" } : real.loadMarks()),
    };
    const { controller, events } = await open(storage, { repository: flaky });
    let state = controller.getSnapshot();
    assert.deepEqual([state.sessionsReady, state.sessionsOffline, state.marksReady], [false, true, false]);
    down = false;
    events.fire("online");
    await controller.whenIdle();
    state = controller.getSnapshot();
    assert.deepEqual([state.sessionsReady, state.sessionsOffline, state.marksReady], [true, false, true]);
  });

  test("anular una sesión la saca del mapa y de las marcas", async () => {
    const storage = fakeStorage();
    const { controller } = await open(storage);
    plan(controller);
    controller.recordSet("press_banca");
    await controller.finish();
    const id = controller.getSnapshot().weekSessions[0].id;
    assert.deepEqual(await controller.voidSession(id), { ok: true });
    await controller.whenIdle();
    const state = controller.getSnapshot();
    assert.equal(state.weekSessions.length, 0);
    assert.deepEqual(state.marks, {});
    const again = await controller.voidSession(uuid(9999));
    assert.equal(again.ok, false);
    assert.notEqual(controller.getSnapshot().message, "");
  });

  test("con la cuota llena el borrador no cambia y se avisa", async () => {
    const storage = fakeStorage();
    const { controller } = await open(storage);
    plan(controller);
    controller.recordSet("press_banca");
    const before = storage.raw(draftKey("local"));
    storage.failWrites = () => true;
    const result = controller.recordSet("press_banca");
    assert.equal(result.ok, false);
    assert.equal(storage.raw(draftKey("local")), before);
    assert.equal(controller.getSnapshot().draft?.sets.length, 1);
    storage.failWrites = null;
    assert.equal(controller.recordSet("press_banca").ok, true);
  });

  test("sin localStorage el borrador dura la visita y se avisa", async () => {
    const memory = make(fakeStorage(), { storage: null });
    memory.controller.subscribe(() => {});
    await memory.controller.load();
    assert.notEqual(memory.controller.getSnapshot().message, "");
    assert.equal(memory.controller.start().ok, true);
    assert.equal(memory.controller.addExercise("press_banca", BENCH_TARGET).ok, true);
    assert.equal(memory.controller.recordSet("press_banca").ok, true);
    assert.equal(memory.controller.getSnapshot().draft?.sets.length, 1);
  });

  test("la carga congelada coincide con lo que se vio y pasa la validación del servidor", async () => {
    const storage = fakeStorage();
    const spied = spy(createLocalSessionRepository(() => storage));
    const { controller } = await open(storage, { repository: spied.repo });
    plan(controller);
    controller.recordSet("press_banca");
    controller.recordSet("press_banca");
    const expected = controller.getSnapshot().draft!;
    await controller.finish();
    const [sent] = spied.calls;
    assert.equal(sent.id, expected.id);
    assert.equal(sent.weekMonday, expected.weekMonday);
    assert.equal(sent.startedAt, expected.startedAt);
    assert.deepEqual(sent.plan, expected.plan);
    assert.deepEqual(sent.sets, expected.sets);
    assert.equal(canonicalSession(sent), canonicalSession(structuredClone(sent)));
  });
});

/**
 * Repositorio «de la cuenta» compartido por varias pestañas: guarda en su propio almacenamiento
 * (el servidor), así que en el de la pestaña no cambia `openrep.sessions.v1`. Cuenta las lecturas
 * y, con `hold`, responde con lo que leyó al empezar pero solo cuando se le suelta (lectura vieja).
 */
function account(server: FakeStorage) {
  const inner = createLocalSessionRepository(() => server);
  const lag = {
    hold: false,
    releases: [] as Array<() => void>,
    loadWeekCalls: 0,
    loadMarksCalls: 0,
    release: () => lag.releases.splice(0).forEach((release) => release()),
    repo: {
      ...inner,
      async loadWeek(week: string) {
        lag.loadWeekCalls += 1;
        const held = lag.hold;
        const result = await inner.loadWeek(week);
        if (held) await new Promise<void>((resolve) => lag.releases.push(resolve));
        return result;
      },
      async loadMarks() {
        lag.loadMarksCalls += 1;
        const held = lag.hold;
        const result = await inner.loadMarks();
        if (held) await new Promise<void>((resolve) => lag.releases.push(resolve));
        return result;
      },
    } satisfies SessionRepository,
  };
  return lag;
}

const SCOPE_A = "u:cuenta-a" as DraftScope;
const SCOPE_B = "u:cuenta-b" as DraftScope;

describe("puerta 1 · descarte del borrador confirmado", () => {
  test("un diálogo abierto para A no descarta B si otra pestaña terminó A y empezó B", async () => {
    const storage = fakeStorage();
    const a = await open(storage);
    plan(a.controller);
    a.controller.recordSet("press_banca");
    const idA = a.controller.getSnapshot().draft!.id; // A abre el diálogo de descarte con este id

    const b = await open(storage); // otra pestaña termina A y empieza B, sin que A se entere
    assert.deepEqual(await b.controller.finish(), { ok: true });
    plan(b.controller);
    b.controller.recordSet("dominadas");
    const idB = b.controller.getSnapshot().draft!.id;
    assert.notEqual(idA, idB);
    assert.equal(a.controller.getSnapshot().draft?.id, idA, "A sigue enseñando A");

    const stale = a.controller.discard(idA); // se confirma el diálogo viejo
    assert.equal(stale.ok, false);
    assert.equal(readDraft(storage, "local").draft?.id, idB, "B sigue guardado");
    assert.equal(readDraft(storage, "local").draft?.sets.length, 1);
    assert.equal(a.controller.getSnapshot().draft?.id, idB, "A pasa a enseñar B");

    assert.deepEqual(a.controller.discard(idB), { ok: true }, "con el id de B sí se descarta B");
    assert.equal(readDraft(storage, "local").draft, null);
  });
});

describe("puerta 1 · frescura entre pestañas de la misma cuenta", () => {
  test("una alta confirmada invalida mapa, historial y marcas en la otra pestaña de la cuenta, no en otra cuenta", async () => {
    const storage = fakeStorage(); // `localStorage` del navegador, común a las pestañas
    const serverA = account(fakeStorage());
    const serverB = account(fakeStorage());
    const a = await open(storage, { scope: SCOPE_A, repository: serverA.repo });
    const b = await open(storage, { scope: SCOPE_A, repository: serverA.repo });
    const c = await open(storage, { scope: SCOPE_B, repository: serverB.repo });
    const beforeB = serverB.loadWeekCalls;

    plan(a.controller);
    a.controller.recordSet("press_banca");
    assert.deepEqual(await a.controller.finish(), { ok: true });
    const signal = storage.raw(signalKey(SCOPE_A));
    assert.ok(signal, "se escribe la señal del ámbito de la cuenta");
    assert.match(signal!, /^\d+-[a-z0-9]+$/, "la señal no lleva datos de entrenamiento");
    assert.equal(storage.raw(signalKey(SCOPE_B)), null, "ni toca la de otra cuenta");
    assert.equal(storage.raw(SESSIONS_KEY), null, "con cuenta no hay historial local que avise");

    // El navegador entrega el evento `storage` al resto de pestañas.
    for (const tab of [b, c]) tab.events.fire("storage", { key: signalKey(SCOPE_A) });
    await b.controller.whenIdle();
    await c.controller.whenIdle();
    const seen = b.controller.getSnapshot();
    assert.equal(seen.weekSessions.length, 1, "mapa e historial de la otra pestaña");
    assert.ok(seen.marks.press_banca, "y sus marcas");
    assert.equal(serverB.loadWeekCalls, beforeB, "la otra cuenta no relee nada");
    assert.equal(c.controller.getSnapshot().weekSessions.length, 0);

    // La anulación también avisa.
    const id = seen.weekSessions[0].id;
    assert.deepEqual(await a.controller.voidSession(id), { ok: true });
    assert.notEqual(storage.raw(signalKey(SCOPE_A)), signal, "cada aviso cambia el valor");
    b.events.fire("storage", { key: signalKey(SCOPE_A) });
    await b.controller.whenIdle();
    assert.equal(b.controller.getSnapshot().weekSessions.length, 0);
    assert.deepEqual(b.controller.getSnapshot().marks, {});
  });

  test("volver a ser visible revalida aunque ya estuviera cargado (sesión de otro dispositivo)", async () => {
    const server = account(fakeStorage());
    const tab = await open(fakeStorage(), { scope: SCOPE_A, repository: server.repo });
    const phone = await open(fakeStorage(), { scope: SCOPE_A, repository: server.repo }); // otro dispositivo
    plan(phone.controller);
    phone.controller.recordSet("press_banca");
    assert.deepEqual(await phone.controller.finish(), { ok: true });
    assert.equal(tab.controller.getSnapshot().weekSessions.length, 0, "sin evento no se entera");

    const calls = server.loadWeekCalls;
    (tab.doc as { visibilityState: string }).visibilityState = "hidden";
    tab.doc.fire("visibilitychange");
    await tab.controller.whenIdle();
    assert.equal(server.loadWeekCalls, calls, "oculta: no relee");
    (tab.doc as { visibilityState: string }).visibilityState = "visible";
    tab.doc.fire("visibilitychange");
    await tab.controller.whenIdle();
    assert.equal(tab.controller.getSnapshot().weekSessions.length, 1);
    assert.ok(tab.controller.getSnapshot().marks.press_banca);
  });

  test("una lectura anterior a la alta que llega tarde no pisa la revalidación", async () => {
    const storage = fakeStorage();
    const server = account(fakeStorage());
    const a = await open(storage, { scope: SCOPE_A, repository: server.repo });
    const b = await open(storage, { scope: SCOPE_A, repository: server.repo });

    server.hold = true; // B empieza a releer (vuelve a verse) antes de la alta: respuesta vieja y lenta
    b.doc.fire("visibilitychange");
    server.hold = false;

    plan(a.controller);
    a.controller.recordSet("press_banca");
    assert.deepEqual(await a.controller.finish(), { ok: true });
    b.events.fire("storage", { key: signalKey(SCOPE_A) });
    await tick();
    await tick();
    assert.equal(b.controller.getSnapshot().weekSessions.length, 1, "la lectura nueva ya está");
    assert.ok(b.controller.getSnapshot().marks.press_banca);

    server.release(); // ahora llega la vieja, que no tenía la sesión
    await b.controller.whenIdle();
    assert.equal(b.controller.getSnapshot().weekSessions.length, 1, "no se pierde la sesión");
    assert.ok(b.controller.getSnapshot().marks.press_banca, "ni la marca");
  });
});

describe("puerta 1 · objetivo rechazado", () => {
  test("31 repeticiones se rechazan y «Completar como planificado» usa el objetivo guardado, nunca el rechazado", async () => {
    const storage = fakeStorage();
    const spied = spy(createLocalSessionRepository(() => storage));
    const { controller } = await open(storage, { repository: spied.repo });
    assert.equal(controller.start().ok, true);
    assert.equal(controller.addExercise("press_banca", { ...BENCH_TARGET, reps: 31 }).ok, false, "Añadir con 31");
    assert.equal(controller.getSnapshot().draft?.plan.length, 0);
    assert.equal(controller.addExercise("press_banca", BENCH_TARGET).ok, true);
    assert.equal(controller.setTarget("press_banca", { ...BENCH_TARGET, reps: 31 }).ok, false, "Guardar objetivo con 31");
    assert.equal(controller.recordSet("press_banca", { reps: 31, weightKg: 70, rir: 2 }).ok, false, "Hecha con 31");
    assert.deepEqual(controller.getSnapshot().draft?.plan[0].target, BENCH_TARGET);

    assert.deepEqual(await controller.completeAsPlanned(), { ok: true });
    const [sent] = spied.calls;
    assert.equal(sent.sets.length, BENCH_TARGET.sets);
    assert.ok(sent.sets.every((set) => set.reps === BENCH_TARGET.reps), "las series salen del objetivo guardado");
  });
});
