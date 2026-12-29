import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { ApiRequest } from "./api-repository.ts";
import type { CompletedSession } from "./live-session.ts";
import { canonicalSession } from "./live-session.ts";
import {
  SESSIONS_KEY,
  SESSIONS_BACKUP_KEY,
  SESSIONS_PER_WEEK_MAX,
  createLocalSessionRepository,
} from "./session-repository.ts";
import type { SessionFailureReason } from "./session-repository.ts";
import {
  SESSIONS_MARKS_PATH,
  SESSIONS_PATH,
  createApiSessionRepository,
  sessionVoidPath,
  translateApiError,
} from "./session-api-repository.ts";
import { STORAGE_KEY } from "./storage.ts";

const WEEK = "2026-11-30";
const START = "2026-12-02T10:00:00.000Z";
const at = (minutes: number) => new Date(Date.parse(START) + minutes * 60_000).toISOString();
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Sesión válida: 3 series de banca (70 kg, RIR 2) y 2 de dominadas (0 kg, RIR sin dato, una sin reps). */
function makeSession(n: number, over: Partial<CompletedSession> = {}): CompletedSession {
  return {
    id: uuid(n),
    weekMonday: WEEK,
    startedAt: START,
    completedAt: at(30),
    plan: [
      { exerciseId: "press_banca", target: { sets: 3, reps: 8, weightKg: 70, rir: 2, restSec: 90 } },
      { exerciseId: "dominadas", target: { sets: 3, reps: 8, weightKg: 0, rir: null, restSec: 90 } },
    ],
    sets: [
      ...[1, 2, 3].map((i) => ({
        exerciseId: "press_banca" as const,
        reps: 8,
        weightKg: 70,
        rir: 2,
        completedAt: at(i * 5),
        source: "tap" as const,
      })),
      { exerciseId: "dominadas" as const, reps: 8, weightKg: 0, rir: null, completedAt: at(20), source: "tap" as const },
      { exerciseId: "dominadas" as const, reps: null, weightKg: 0, rir: null, completedAt: at(25), source: "plan" as const },
    ],
    ...over,
  };
}

/** `localStorage` falso. `failWrites` hace que `setItem` lance (cuota llena) para esas claves. */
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
    /** Todo el contenido, para comparar byte a byte. */
    snapshot: () => JSON.stringify([...data.entries()].sort(([a], [b]) => (a < b ? -1 : 1))),
    raw: (key: string) => data.get(key) ?? null,
  };
  return storage;
}

const repoOn = (storage: ReturnType<typeof fakeStorage>) => createLocalSessionRepository(() => storage);

describe("P2-T5 · repositorio local", () => {
  test("un complete doble da created y luego existing, y cuenta una vez", async () => {
    const storage = fakeStorage({ [STORAGE_KEY]: '{"version":2,"weeks":{}}' });
    const repo = repoOn(storage);
    assert.deepEqual(await repo.complete(makeSession(1)), { ok: true, outcome: "created" });
    const afterFirst = storage.snapshot();
    assert.deepEqual(await repo.complete(makeSession(1)), { ok: true, outcome: "existing" });
    assert.equal(storage.snapshot(), afterFirst, "el segundo complete no escribe nada");
    const week = await repo.loadWeek(WEEK);
    assert.ok(week.ok);
    assert.equal(week.sessions.length, 1);
    assert.equal(week.blocked, false);
  });

  test("el mismo id con las claves desordenadas es el mismo contenido", async () => {
    const repo = repoOn(fakeStorage());
    const a = makeSession(1);
    await repo.complete(a);
    const shuffled = JSON.parse(JSON.stringify({ sets: a.sets, plan: a.plan, completedAt: a.completedAt, startedAt: a.startedAt, weekMonday: a.weekMonday, id: a.id }));
    assert.deepEqual(await repo.complete(shuffled), { ok: true, outcome: "existing" });
  });

  test("el mismo id con otro contenido es conflict y deja el almacenamiento byte a byte igual", async () => {
    const storage = fakeStorage({ [STORAGE_KEY]: '{"version":2,"weeks":{}}' });
    const repo = repoOn(storage);
    await repo.complete(makeSession(1));
    const before = storage.snapshot();
    const other = makeSession(1, { completedAt: at(31) });
    const result = await repo.complete(other);
    assert.equal(result.ok, false);
    assert.equal(!result.ok && result.reason, "conflict");
    assert.equal(storage.snapshot(), before);
    // La versión que ya estaba sigue siendo la única.
    const week = await repo.loadWeek(WEEK);
    assert.ok(week.ok);
    assert.equal(canonicalSession(week.sessions[0]), canonicalSession(makeSession(1)));
  });

  test("openrep.v2 no cambia en ningún caso", async () => {
    const v2 = '{"version":2,"weeks":{"2026-11-30":{"anything":"intacto"}}}';
    const storage = fakeStorage({ [STORAGE_KEY]: v2 });
    const repo = repoOn(storage);
    await repo.complete(makeSession(1));
    await repo.complete(makeSession(1, { completedAt: at(31) }));
    await repo.voidSession(uuid(1));
    await repo.loadMarks();
    await repo.exportCompleted();
    assert.equal(storage.raw(STORAGE_KEY), v2);
    // Aunque el historial esté roto y se sustituya.
    storage.setItem(SESSIONS_KEY, "{roto");
    await repo.replaceUnreadable();
    assert.equal(storage.raw(STORAGE_KEY), v2);
  });

  test("con un historial ilegible complete da blocked y no escribe nada", async () => {
    for (const broken of ["no es json", "", "[]", '{"version":2,"sessions":{}}', '{"version":1}', "null"]) {
      const storage = fakeStorage({ [SESSIONS_KEY]: broken });
      const before = storage.snapshot();
      const result = await repoOn(storage).complete(makeSession(1));
      assert.equal(result.ok, false, `«${broken}»`);
      assert.equal(!result.ok && result.reason, "blocked", `«${broken}»`);
      assert.equal(storage.snapshot(), before, `«${broken}» no se toca`);
      const void_ = await repoOn(storage).voidSession(uuid(1));
      assert.equal(!void_.ok && void_.reason, "blocked");
      assert.equal(storage.snapshot(), before);
    }
  });

  test("un historial parcialmente válido se muestra, pero bloquea la escritura", async () => {
    const good = { ...makeSession(1), status: "completed" };
    const storage = fakeStorage({
      [SESSIONS_KEY]: JSON.stringify({
        version: 1,
        sessions: { [uuid(1)]: good, [uuid(2)]: { ...makeSession(2), status: "completed", extra: 1 }, [uuid(3)]: "basura" },
      }),
    });
    const repo = repoOn(storage);
    const week = await repo.loadWeek(WEEK);
    assert.ok(week.ok);
    assert.deepEqual(week.sessions.map((s) => s.id), [uuid(1)]);
    assert.equal(week.blocked, true);
    const marks = await repo.loadMarks();
    assert.ok(marks.ok && marks.blocked && marks.marks.press_banca?.sessionId === uuid(1));
    const before = storage.snapshot();
    const blocked = await repo.complete(makeSession(9));
    assert.equal(!blocked.ok && blocked.reason, "blocked");
    assert.equal(storage.snapshot(), before);
  });

  test("replaceUnreadable crea una copia verificada y deja lo válido; después se puede guardar", async () => {
    const raw = JSON.stringify({
      version: 1,
      sessions: { [uuid(1)]: { ...makeSession(1), status: "completed" }, [uuid(3)]: "basura" },
    });
    const storage = fakeStorage({ [SESSIONS_KEY]: raw });
    const repo = repoOn(storage);
    assert.deepEqual(await repo.replaceUnreadable(), { ok: true });
    assert.equal(storage.raw(SESSIONS_BACKUP_KEY), raw, "la copia es el original, byte a byte");
    const week = await repo.loadWeek(WEEK);
    assert.ok(week.ok && !week.blocked);
    assert.deepEqual(week.sessions.map((s) => s.id), [uuid(1)]);
    assert.deepEqual(await repo.complete(makeSession(2)), { ok: true, outcome: "created" });
    const after = await repo.loadWeek(WEEK);
    assert.ok(after.ok);
    assert.deepEqual(after.sessions.map((s) => s.id), [uuid(1), uuid(2)]);
  });

  test("si la copia falla, replaceUnreadable no sustituye nada", async () => {
    const raw = "{contenido ilegible";
    const storage = fakeStorage({ [SESSIONS_KEY]: raw });
    storage.failWrites = (key) => key === SESSIONS_BACKUP_KEY;
    const failed = await repoOn(storage).replaceUnreadable();
    assert.equal(failed.ok, false);
    assert.equal(!failed.ok && failed.reason, "unavailable");
    assert.equal(storage.raw(SESSIONS_KEY), raw);
    assert.equal(storage.raw(SESSIONS_BACKUP_KEY), null);

    // Una copia que se guarda pero no coincide al leerla tampoco vale.
    const lying = fakeStorage({ [SESSIONS_KEY]: raw });
    const original = lying.setItem;
    lying.setItem = (key: string, value: string) => original(key, key === SESSIONS_BACKUP_KEY ? "otra cosa" : value);
    const unverified = await repoOn(lying).replaceUnreadable();
    assert.equal(unverified.ok, false);
    assert.equal(lying.raw(SESSIONS_KEY), raw);
  });

  test("la reparación conserva una copia anterior distinta y verifica que el origen no haya cambiado", async () => {
    const raw = "{roto";
    const storage = fakeStorage({ [SESSIONS_KEY]: raw, [SESSIONS_BACKUP_KEY]: "{anterior" });
    const put = storage.setItem;
    let copy = "";
    storage.setItem = (key, value) => {
      if (key.startsWith(SESSIONS_BACKUP_KEY)) {
        copy = key;
        put(SESSIONS_KEY, "{cambio en otra pestaña");
      }
      put(key, value);
    };
    assert.equal((await repoOn(storage).replaceUnreadable()).ok, false);
    assert.equal(storage.raw(SESSIONS_KEY), "{cambio en otra pestaña");
    assert.equal(storage.raw(SESSIONS_BACKUP_KEY), "{anterior");
    assert.equal(storage.raw(copy), raw);
  });

  test("replaceUnreadable sin nada ilegible no hace nada", async () => {
    const storage = fakeStorage();
    const repo = repoOn(storage);
    assert.deepEqual(await repo.replaceUnreadable(), { ok: true });
    await repo.complete(makeSession(1));
    const before = storage.snapshot();
    assert.deepEqual(await repo.replaceUnreadable(), { ok: true });
    assert.equal(storage.snapshot(), before);
  });

  test("anular saca la sesión de la semana y de las marcas; es idempotente y no vuelve", async () => {
    const repo = repoOn(fakeStorage());
    await repo.complete(makeSession(1));
    assert.deepEqual(await repo.voidSession(uuid(1)), { ok: true, outcome: "voided" });
    assert.deepEqual(await repo.voidSession(uuid(1)), { ok: true, outcome: "already_voided" });
    const week = await repo.loadWeek(WEEK);
    assert.ok(week.ok && week.sessions.length === 0);
    const marks = await repo.loadMarks();
    assert.ok(marks.ok && Object.keys(marks.marks).length === 0);
    assert.deepEqual((await repo.exportCompleted()), { ok: true, sessions: [] });
    // Un complete posterior con el mismo contenido es `existing` y la sesión sigue anulada (I3).
    assert.deepEqual(await repo.complete(makeSession(1)), { ok: true, outcome: "existing" });
    const again = await repo.loadWeek(WEEK);
    assert.ok(again.ok && again.sessions.length === 0);
    const unknown = await repo.voidSession(uuid(99));
    assert.equal(!unknown.ok && unknown.reason, "not_found");
  });

  test("null y 0 sobreviven al guardado y a la lectura (I1)", async () => {
    const storage = fakeStorage();
    const repo = repoOn(storage);
    await repo.complete(makeSession(1));
    const week = await repo.loadWeek(WEEK);
    assert.ok(week.ok);
    const [session] = week.sessions;
    const pullUps = session.sets.filter((set) => set.exerciseId === "dominadas");
    assert.strictEqual(pullUps[0].weightKg, 0);
    assert.strictEqual(pullUps[0].rir, null);
    assert.strictEqual(pullUps[1].reps, null);
    assert.strictEqual(session.plan[1].target.weightKg, 0);
    assert.strictEqual(session.plan[1].target.rir, null);
    assert.equal(canonicalSession(session), canonicalSession(makeSession(1)));
    const marks = await repo.loadMarks();
    assert.ok(marks.ok);
    assert.strictEqual(marks.marks.dominadas?.bestE1rmKg, null, "sin peso ni RIR no hay e1RM");
    assert.ok((marks.marks.press_banca?.bestE1rmKg ?? 0) > 0);
  });

  test("las marcas toman la última sesión de cada ejercicio", async () => {
    const repo = repoOn(fakeStorage());
    await repo.complete(makeSession(1));
    const later = makeSession(2, {
      startedAt: "2026-12-03T10:00:00.000Z",
      completedAt: "2026-12-03T10:30:00.000Z",
      weekMonday: WEEK,
      plan: [{ exerciseId: "press_banca", target: { sets: 1, reps: 5, weightKg: 80, rir: 1, restSec: 120 } }],
      sets: [{ exerciseId: "press_banca", reps: 5, weightKg: 80, rir: 1, completedAt: "2026-12-03T10:10:00.000Z", source: "tap" }],
    });
    await repo.complete(later);
    const marks = await repo.loadMarks();
    assert.ok(marks.ok);
    assert.equal(marks.marks.press_banca?.sessionId, uuid(2));
    assert.equal(marks.marks.dominadas?.sessionId, uuid(1));
  });

  test("exportCompleted devuelve las completadas ordenadas, sin estado", async () => {
    const repo = repoOn(fakeStorage());
    await repo.complete(makeSession(2, { startedAt: "2026-12-03T10:00:00.000Z", completedAt: "2026-12-03T11:00:00.000Z", sets: [{ exerciseId: "press_banca", reps: 5, weightKg: 80, rir: 1, completedAt: "2026-12-03T10:10:00.000Z", source: "tap" }] }));
    await repo.complete(makeSession(1));
    const exported = await repo.exportCompleted();
    assert.ok(exported.ok);
    assert.deepEqual(exported.sessions.map((s) => s.id), [uuid(1), uuid(2)]);
    assert.ok(exported.sessions.every((s) => !("status" in s)));
  });

  test("una sesión no válida es invalid y no escribe", async () => {
    const storage = fakeStorage();
    const repo = repoOn(storage);
    const before = storage.snapshot();
    for (const bad of [
      makeSession(1, { sets: [] }),
      makeSession(1, { weekMonday: "2026-12-07" }),
      { ...makeSession(1), extra: true },
      null,
      "texto",
    ]) {
      const result = await repo.complete(bad as unknown as CompletedSession);
      assert.equal(!result.ok && result.reason, "invalid");
    }
    assert.equal(storage.snapshot(), before);
  });

  test("límites: la sesión 51 de una semana da limit y no escribe", async () => {
    const storage = fakeStorage();
    const repo = repoOn(storage);
    for (let n = 1; n <= SESSIONS_PER_WEEK_MAX; n += 1) {
      assert.equal((await repo.complete(makeSession(n))).ok, true, `sesión ${n}`);
    }
    const before = storage.snapshot();
    const result = await repo.complete(makeSession(SESSIONS_PER_WEEK_MAX + 1));
    assert.equal(!result.ok && result.reason, "limit");
    assert.equal(storage.snapshot(), before);
    // Un reintento de una que ya estaba sigue siendo `existing`, aunque la semana esté llena.
    assert.deepEqual(await repo.complete(makeSession(1)), { ok: true, outcome: "existing" });
  });

  test("sin almacenamiento o con cuota llena: unavailable, sin lanzar", async () => {
    assert.equal((await createLocalSessionRepository(() => null).complete(makeSession(1))).ok, false);
    const none = createLocalSessionRepository(() => null);
    for (const result of [await none.loadWeek(WEEK), await none.loadMarks(), await none.voidSession(uuid(1)), await none.exportCompleted(), await none.replaceUnreadable()]) {
      assert.equal(!result.ok && result.reason, "unavailable");
    }
    const throwing = createLocalSessionRepository(() => {
      throw new Error("bloqueado");
    });
    assert.equal(!(await throwing.complete(makeSession(1))).ok, true);

    const full = fakeStorage();
    full.failWrites = () => true;
    const repo = repoOn(full);
    const result = await repo.complete(makeSession(1));
    assert.equal(!result.ok && result.reason, "unavailable");
    assert.equal(full.raw(SESSIONS_KEY), null);
  });
});

// ───────────────────────────── Cliente API (P2-T16) ─────────────────────────────

class FakeApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, message: string, code = "error") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

type Call = { path: string; method: string; body: unknown };

/** `ApiRequest` falso: cada llamada responde lo que diga `reply` (o lanza). */
function fakeRequest(reply: (call: Call) => unknown) {
  const calls: Call[] = [];
  const request = (async (path: string, init: { method?: string; body?: unknown } = {}) => {
    const call = { path, method: init.method ?? (init.body === undefined ? "GET" : "POST"), body: init.body };
    calls.push(call);
    const value = reply(call);
    if (value instanceof Error || (typeof value === "object" && value !== null && "__throw" in value)) {
      throw value instanceof Error ? value : (value as { __throw: unknown }).__throw;
    }
    return value;
  }) as ApiRequest;
  return { request, calls };
}
const throwing = (value: unknown) => ({ __throw: value });

describe("P2-T16 · cliente API", () => {
  const cases: Array<[string, unknown, SessionFailureReason]> = [
    ["red (estado 0)", new FakeApiError(0, "No hay conexión"), "unavailable"],
    ["500", new FakeApiError(500, "caído"), "unavailable"],
    ["503", new FakeApiError(503, "caído"), "unavailable"],
    ["429", new FakeApiError(429, "demasiadas", "rate_limited"), "unavailable"],
    ["400", new FakeApiError(400, "serie no válida", "invalid_session"), "invalid"],
    ["413", new FakeApiError(413, "demasiado grande", "too_large"), "invalid"],
    ["401", new FakeApiError(401, "sin sesión", "unauthorized"), "unauthorized"],
    ["404", new FakeApiError(404, "no existe", "not_found"), "not_found"],
    ["409 session_conflict", new FakeApiError(409, "otra versión", "session_conflict"), "conflict"],
    ["409 session_mismatch", new FakeApiError(409, "otra cuenta", "session_mismatch"), "mismatch"],
    ["409 sessions_limit", new FakeApiError(409, "demasiadas sesiones", "sessions_limit"), "limit"],
    ["409 desconocido", new FakeApiError(409, "choque", "otra_cosa"), "unavailable"],
    ["403 bad_origin", new FakeApiError(403, "origen", "bad_origin"), "unavailable"],
    ["un Error normal", new Error("fallo"), "unavailable"],
    ["una cadena", "boom", "unavailable"],
    ["undefined", undefined, "unavailable"],
    ["null", null, "unavailable"],
    ["un número", 42, "unavailable"],
  ];

  test("traduce cada ApiError a su razón y complete nunca lanza", async () => {
    for (const [name, error, reason] of cases) {
      const { request } = fakeRequest(() => throwing(error));
      const repo = createApiSessionRepository(request);
      const result = await repo.complete(makeSession(1));
      assert.equal(result.ok, false, name);
      assert.equal(!result.ok && result.reason, reason, name);
      assert.equal(typeof (!result.ok && result.message), "string", name);
      assert.equal(translateApiError(error).reason, reason, name);
    }
  });

  test("el resto de operaciones también traducen y nunca lanzan", async () => {
    const { request } = fakeRequest(() => throwing(new FakeApiError(401, "sin sesión")));
    const repo = createApiSessionRepository(request);
    for (const result of [await repo.loadWeek(WEEK), await repo.loadMarks(), await repo.voidSession(uuid(1))]) {
      assert.equal(!result.ok && result.reason, "unauthorized");
    }
    const offline = createApiSessionRepository(fakeRequest(() => throwing(new FakeApiError(0, "sin red"))).request);
    for (const result of [await offline.loadWeek(WEEK), await offline.loadMarks(), await offline.voidSession(uuid(1))]) {
      assert.equal(!result.ok && result.reason, "unavailable");
    }
  });

  test("el mensaje del servidor llega tal cual en errores del cliente, y uno genérico si es de red", () => {
    assert.equal(translateApiError(new FakeApiError(400, "La serie 2 no es válida.")).message, "La serie 2 no es válida.");
    assert.notEqual(translateApiError(new FakeApiError(0, "técnico")).message, "técnico");
  });

  test("complete envía la sesión por POST y devuelve created o existing", async () => {
    const outcomes = ["created", "existing"];
    const { request, calls } = fakeRequest(() => ({ results: [{ id: uuid(1), outcome: outcomes.shift() }] }));
    const repo = createApiSessionRepository(request);
    assert.deepEqual(await repo.complete(makeSession(1)), { ok: true, outcome: "created" });
    assert.deepEqual(await repo.complete(makeSession(1)), { ok: true, outcome: "existing" });
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0], { path: SESSIONS_PATH, method: "POST", body: { sessions: [makeSession(1)] } });
    assert.equal(JSON.stringify(calls[0].body), JSON.stringify(calls[1].body), "misma carga, byte a byte");
  });

  test("una respuesta con otra forma es unavailable, no un éxito", async () => {
    for (const reply of [{}, { results: [] }, { results: [{ id: uuid(2), outcome: "created" }] }, { results: [{ id: uuid(1), outcome: "raro" }] }, null, "texto", { results: [{ id: uuid(1), outcome: "created" }, { id: uuid(1), outcome: "created" }] }]) {
      const repo = createApiSessionRepository(fakeRequest(() => reply).request);
      const result = await repo.complete(makeSession(1));
      assert.equal(!result.ok && result.reason, "unavailable", JSON.stringify(reply));
    }
  });

  test("una sesión inválida ni se envía", async () => {
    const { request, calls } = fakeRequest(() => ({}));
    const result = await createApiSessionRepository(request).complete(makeSession(1, { sets: [] }));
    assert.equal(!result.ok && result.reason, "invalid");
    assert.equal(calls.length, 0);
  });

  test("loadWeek pide la semana, valida y descarta lo que ya no valida", async () => {
    const good = makeSession(1);
    const { request, calls } = fakeRequest(() => ({
      week: WEEK,
      sessions: [good, { ...makeSession(2), extra: 1 }, "basura", makeSession(3, { weekMonday: "2026-12-07", startedAt: "2026-12-08T10:00:00.000Z", completedAt: "2026-12-08T10:30:00.000Z", sets: [] })],
    }));
    const result = await createApiSessionRepository(request).loadWeek(WEEK);
    assert.ok(result.ok);
    assert.deepEqual(result.sessions.map((s) => s.id), [uuid(1)]);
    assert.equal(result.blocked, false);
    assert.deepEqual(calls[0], { path: `${SESSIONS_PATH}?week=${WEEK}`, method: "GET", body: undefined });
    assert.strictEqual(result.sessions[0].sets[3].weightKg, 0);
    assert.strictEqual(result.sessions[0].sets[3].rir, null);
    const bad = await createApiSessionRepository(fakeRequest(() => ({})).request).loadWeek(WEEK);
    assert.equal(!bad.ok && bad.reason, "unavailable");
    const notMonday = await createApiSessionRepository(fakeRequest(() => ({ sessions: [] })).request).loadWeek("2026-12-02");
    assert.equal(!notMonday.ok && notMonday.reason, "invalid");
  });

  test("loadMarks conserva null y 0 y descarta marcas que no validan", async () => {
    const marks = {
      press_banca: {
        exerciseId: "press_banca",
        sessionId: uuid(1),
        completedAt: at(30),
        sets: [{ reps: 8, weightKg: 70, rir: 2, source: "tap" }],
        target: { sets: 3, reps: 8, weightKg: 70, rir: 2, restSec: 90 },
        bestE1rmKg: 88.5,
      },
      dominadas: {
        exerciseId: "dominadas",
        sessionId: uuid(1),
        completedAt: at(30),
        sets: [{ reps: null, weightKg: 0, rir: null, source: "plan" }],
        target: null,
        bestE1rmKg: null,
      },
      sentadilla_inventada: { exerciseId: "sentadilla_inventada" },
      remo_con_barra: { exerciseId: "remo_con_barra", sessionId: uuid(1), completedAt: at(30), sets: [{ reps: 0, weightKg: 1, rir: 1, source: "tap" }], target: null, bestE1rmKg: null },
    };
    const { request, calls } = fakeRequest(() => ({ marks }));
    const result = await createApiSessionRepository(request).loadMarks();
    assert.ok(result.ok);
    assert.deepEqual(Object.keys(result.marks).sort(), ["dominadas", "press_banca"]);
    assert.strictEqual(result.marks.dominadas?.sets[0].weightKg, 0);
    assert.strictEqual(result.marks.dominadas?.sets[0].rir, null);
    assert.strictEqual(result.marks.dominadas?.sets[0].reps, null);
    assert.strictEqual(result.marks.dominadas?.bestE1rmKg, null);
    assert.equal(result.marks.press_banca?.bestE1rmKg, 88.5);
    assert.deepEqual(calls[0], { path: SESSIONS_MARKS_PATH, method: "GET", body: undefined });
  });

  test("voidSession usa POST /void con el id codificado", async () => {
    const { request, calls } = fakeRequest(() => ({ id: uuid(1), outcome: "voided" }));
    const repo = createApiSessionRepository(request);
    assert.deepEqual(await repo.voidSession(uuid(1)), { ok: true, outcome: "voided" });
    assert.deepEqual(calls[0], { path: sessionVoidPath(uuid(1)), method: "POST", body: undefined });
    assert.equal(sessionVoidPath("a/b ?"), "/api/sessions/a%2Fb%20%3F/void");
    const weird = await createApiSessionRepository(fakeRequest(() => ({ outcome: "?" })).request).voidSession(uuid(1));
    assert.equal(!weird.ok && weird.reason, "unavailable");
  });

  test("replaceUnreadable y exportCompleted no hacen peticiones", async () => {
    const { request, calls } = fakeRequest(() => ({}));
    const repo = createApiSessionRepository(request);
    assert.deepEqual(await repo.replaceUnreadable(), { ok: true });
    assert.deepEqual(await repo.exportCompleted(), { ok: true, sessions: [] });
    assert.equal(calls.length, 0);
  });
});
