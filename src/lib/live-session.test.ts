import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  DEFAULT_TARGET,
  addExercise,
  canonicalSession,
  completeAsPlanned,
  exerciseLogFromSessions,
  extendRest,
  formatSetValues,
  freezeDraft,
  lastMarks,
  mergeMarks,
  newSessionId,
  nextSetValues,
  parseCompletedSession,
  parseLiveDraft,
  parseSetValues,
  parseStoredSession,
  parseTarget,
  pendingPlannedSets,
  recordSet,
  removeExercise,
  removeSet,
  restRemainingMs,
  sessionWeek,
  setTarget,
  skipRest,
  startDraft,
  unfreezeDraft,
} from "./live-session.ts";
import type { CompletedSession, LiveDraft, SessionTarget, SetValues } from "./live-session.ts";
import { estimateOneRepMax } from "./training-exercises.ts";
import { demoWeek, emptyWeek, muscleAccounts, volumeFor } from "./training-model.ts";

const ID_A = "0b9f3c1e-6d3a-4f56-8a7e-2c1d9e4b7a10";
const ID_B = "7c2e8a40-1b5d-4c9e-9f3a-5d6e7f8091a2";
const START = "2026-12-03T10:00:00.000Z"; // jueves; semana del 30-11-2026
const END = "2026-12-03T11:00:00.000Z";
const t = (minutes: number) => new Date(Date.parse(START) + minutes * 60_000).toISOString();

const target = (over: Partial<SessionTarget> = {}): SessionTarget => ({
  sets: 3,
  reps: 8,
  weightKg: 70,
  rir: 2,
  restSec: 90,
  ...over,
});

function session(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: ID_A,
    weekMonday: "2026-11-30",
    startedAt: START,
    completedAt: END,
    plan: [
      { exerciseId: "press_banca", target: target() },
      { exerciseId: "dominadas", target: target({ weightKg: 0 }) },
    ],
    sets: [
      { exerciseId: "press_banca", reps: 8, weightKg: 70, rir: 2, completedAt: t(5), source: "tap" },
      { exerciseId: "press_banca", reps: 8, weightKg: 70, rir: 2, completedAt: t(10), source: "tap" },
      { exerciseId: "dominadas", reps: 6, weightKg: 0, rir: 1, completedAt: t(20), source: "tap" },
    ],
    ...over,
  };
}

const parsed = (raw: unknown): CompletedSession => {
  const result = parseCompletedSession(raw);
  assert.equal(result.ok, true, result.ok ? "" : `${result.path}: ${result.error}`);
  return (result as { ok: true; session: CompletedSession }).session;
};

function draftWith(...entries: Array<[string, Partial<SessionTarget>?]>): LiveDraft {
  let draft = startDraft({ id: ID_A, scope: "local", now: START });
  for (const [exerciseId, over] of entries) {
    const result = addExercise(draft, exerciseId as never, target(over));
    assert.equal(result.ok, true);
    draft = (result as { ok: true; draft: LiveDraft }).draft;
  }
  return draft;
}

const ok = (result: { ok: boolean }) => {
  assert.equal(result.ok, true, result.ok ? "" : String((result as { error?: string }).error));
  return (result as { ok: true; draft: LiveDraft }).draft;
};

describe("P1-T1 · null no es 0", () => {
  test("completeAsPlanned copia null como null y 0 como 0 en repeticiones, peso y RIR", () => {
    let draft = draftWith(["press_banca", { sets: 2, reps: null, weightKg: null, rir: null }], ["dominadas", { sets: 1, reps: 5, weightKg: 0, rir: 0 }]);
    assert.equal(pendingPlannedSets(draft), 3);
    draft = ok(completeAsPlanned(draft, t(30)));
    assert.deepEqual(
      draft.sets.map(({ exerciseId, reps, weightKg, rir, source }) => ({ exerciseId, reps, weightKg, rir, source })),
      [
        { exerciseId: "press_banca", reps: null, weightKg: null, rir: null, source: "plan" },
        { exerciseId: "press_banca", reps: null, weightKg: null, rir: null, source: "plan" },
        { exerciseId: "dominadas", reps: 5, weightKg: 0, rir: 0, source: "plan" },
      ],
    );
    assert.strictEqual(draft.sets[2].weightKg, 0);
    assert.strictEqual(draft.sets[2].rir, 0);
    assert.strictEqual(draft.sets[0].weightKg, null);
    assert.equal(pendingPlannedSets(draft), 0);
  });

  test("formatSetValues distingue «sin carga» (0 kg) de «—» (null)", () => {
    assert.equal(formatSetValues({ reps: 8, weightKg: 70, rir: 2 }), "8 × 70 kg · RIR 2");
    assert.equal(formatSetValues({ reps: 10, weightKg: 72.5, rir: 1.5 }), "10 × 72,5 kg · RIR 1,5");
    assert.equal(formatSetValues({ reps: null, weightKg: 0, rir: null }), "— reps · sin carga · RIR —");
    assert.equal(formatSetValues({ reps: 6, weightKg: 0, rir: 0 }), "6 reps · sin carga · RIR 0");
    assert.equal(formatSetValues({ reps: 6, weightKg: null, rir: 0 }), "6 reps · — kg · RIR 0");
    assert.notEqual(
      formatSetValues({ reps: 6, weightKg: 0, rir: 1 }),
      formatSetValues({ reps: 6, weightKg: null, rir: 1 }),
    );
  });

  test("bestE1rmKg es null con RIR null o peso 0, y nunca usa un RIR 0 implícito", () => {
    const base = parsed(session({
      plan: [{ exerciseId: "press_banca", target: target() }],
      sets: [
        { exerciseId: "press_banca", reps: 8, weightKg: 70, rir: null, completedAt: t(5), source: "tap" },
        { exerciseId: "press_banca", reps: 8, weightKg: 0, rir: 2, completedAt: t(6), source: "tap" },
        { exerciseId: "press_banca", reps: 8, weightKg: null, rir: 2, completedAt: t(7), source: "tap" },
        { exerciseId: "press_banca", reps: null, weightKg: 70, rir: 2, completedAt: t(8), source: "tap" },
      ],
    }));
    assert.equal(lastMarks([base]).press_banca?.bestE1rmKg, null);

    // Con un RIR anotado, el valor es el del motor y distinto del que saldría con RIR 0.
    const withRir = parsed(session({
      plan: [{ exerciseId: "press_banca", target: target() }],
      sets: [
        { exerciseId: "press_banca", reps: 8, weightKg: 70, rir: null, completedAt: t(5), source: "tap" },
        { exerciseId: "press_banca", reps: 8, weightKg: 70, rir: 2, completedAt: t(6), source: "tap" },
      ],
    }));
    const best = lastMarks([withRir]).press_banca?.bestE1rmKg;
    assert.equal(best, estimateOneRepMax(70, 8, 2));
    assert.notEqual(best, estimateOneRepMax(70, 8, 0));
    // RIR 0 explícito sí cuenta.
    const failure = parsed(session({
      plan: [{ exerciseId: "press_banca", target: target() }],
      sets: [{ exerciseId: "press_banca", reps: 8, weightKg: 70, rir: 0, completedAt: t(5), source: "tap" }],
    }));
    assert.equal(lastMarks([failure]).press_banca?.bestE1rmKg, estimateOneRepMax(70, 8, 0));
  });

  test("un objetivo con 0 series o 0 repeticiones se rechaza, y una serie de 0 repeticiones también", () => {
    assert.equal(parseTarget(target({ sets: 0 })).ok, false);
    assert.equal(parseTarget(target({ reps: 0 })).ok, false);
    assert.equal(parseTarget(target({ sets: 21 })).ok, false);
    assert.equal(parseTarget(target({ weightKg: 0, rir: 0, restSec: 0 })).ok, true);
    assert.equal(parseTarget(target({ weightKg: null, reps: null, rir: null, restSec: null })).ok, true);
    assert.equal(parseSetValues({ reps: 0, weightKg: 10, rir: 1 }).ok, false);
    assert.equal(parseSetValues({ reps: 5, weightKg: 10 }).ok, false, "un campo ausente no es null");

    const draft = draftWith(["press_banca"]);
    assert.equal(addExercise(draft, "dominadas", target({ sets: 0 })).ok, false);
    assert.equal(setTarget(draft, "press_banca", target({ reps: 0 })).ok, false);
    assert.equal(recordSet(draft, "press_banca", { reps: 0, weightKg: 70, rir: 2 }, t(1)).ok, false);
  });
});

describe("P1-T2 · semana ISO de Madrid", () => {
  test("domingo 23:30 en Madrid sigue en la semana del domingo aunque se termine el lunes", () => {
    assert.equal(sessionWeek("2026-12-06T22:30:00Z"), "2026-11-30");
    const draft = startDraft({ id: ID_A, scope: "local", now: "2026-12-06T22:30:00Z" });
    assert.equal(draft.weekMonday, "2026-11-30");
    const withSet = ok(recordSet(ok(addExercise(draft, "press_banca", target())), "press_banca", { reps: 8, weightKg: 70, rir: 2 }, "2026-12-06T22:45:00Z"));
    const frozen = ok(freezeDraft(withSet, "2026-12-06T23:30:00Z")).frozen; // lunes 00:30 en Madrid
    assert.equal(frozen?.weekMonday, "2026-11-30");
    assert.equal(sessionWeek("2026-12-06T23:30:00Z"), "2026-12-07");
  });

  test("cambio de año ISO y cambio de hora", () => {
    assert.equal(sessionWeek("2027-01-01T12:00:00Z"), "2026-12-28");
    assert.equal(sessionWeek("2026-10-25T22:30:00Z"), "2026-10-19");
    assert.equal(sessionWeek("2026-10-25T23:30:00Z"), "2026-10-26");
  });

  test("fechas no válidas o fuera de 2000–2200 dan null", () => {
    for (const bad of ["", "no es fecha", Number.NaN, new Date("x"), "1999-12-31T23:59:59Z", "2201-01-01T00:00:00Z"]) {
      assert.equal(sessionWeek(bad as never), null, String(bad));
    }
  });
});

describe("P1-T3 · una sola vez", () => {
  test("la misma sesión dos veces cuenta una; las anuladas no cuentan", () => {
    const a = parsed(session());
    assert.deepEqual(exerciseLogFromSessions([a, a, { ...a }]), { press_banca: 2, dominadas: 1 });
    const b = parsed(session({ id: ID_B }));
    assert.deepEqual(exerciseLogFromSessions([a, b]), { press_banca: 4, dominadas: 2 });
    assert.deepEqual(exerciseLogFromSessions([{ ...a, status: "voided" }, b]), { press_banca: 2, dominadas: 1 });
    assert.deepEqual(exerciseLogFromSessions([a, { ...a, status: "voided" }]), {}, "una copia anulada anula el id");
    assert.deepEqual(exerciseLogFromSessions([]), {});
  });

  test("no muta la entrada", () => {
    const a = parsed(session());
    const before = JSON.stringify(a);
    exerciseLogFromSessions([a]);
    lastMarks([a]);
    mergeMarks({}, a);
    assert.equal(JSON.stringify(a), before);
  });
});

describe("P1-T4 · mapa", () => {
  test("muscleAccounts(week) es deepEqual a muscleAccounts(week, {})", () => {
    for (const week of [emptyWeek(), demoWeek()]) {
      assert.deepEqual(muscleAccounts(week), muscleAccounts(week, {}));
      assert.deepEqual(volumeFor(week, "direct"), volumeFor(week, "direct", {}));
      assert.deepEqual(volumeFor(week, "countable"), volumeFor(week, "countable", {}));
    }
  });

  test("3 series de press_banca y 2 de dominadas", () => {
    const counts = exerciseLogFromSessions([
      parsed(session({
        sets: [
          ...[5, 6, 7].map((m) => ({ exerciseId: "press_banca", reps: 8, weightKg: 70, rir: 2, completedAt: t(m), source: "tap" })),
          ...[8, 9].map((m) => ({ exerciseId: "dominadas", reps: 6, weightKg: 0, rir: 1, completedAt: t(m), source: "tap" })),
        ],
      })),
    ]);
    assert.deepEqual(counts, { press_banca: 3, dominadas: 2 });
    const accounts = muscleAccounts(emptyWeek(), counts);
    assert.equal(accounts.pectoral.direct, 3);
    assert.equal(accounts.dorsales.direct, 2);
    assert.equal(accounts.triceps.countable, 1.5);
    assert.equal(accounts.deltoides.countable, 1.5);
    assert.equal(accounts.biceps.countable, 1);
    assert.equal(accounts.antebrazos.countable, 1);
    // Un grupo sin ninguna fuente sigue siendo null.
    assert.strictEqual(accounts.gemelos.direct, null);
    assert.strictEqual(accounts.gemelos.countable, null);
    assert.strictEqual(accounts.abs.primary, null);
    assert.equal(volumeFor(emptyWeek(), "direct", counts).pectoral, 3);
  });

  test("las series de sesión se suman a las de la semana y a las manuales, sin tope de 60", () => {
    const week = emptyWeek();
    week.exercises = { press_banca: 60 };
    week.volume.pectoral = 4;
    const accounts = muscleAccounts(week, { press_banca: 40 });
    assert.equal(accounts.pectoral.primary, 100);
    assert.equal(accounts.pectoral.direct, 104);
    assert.deepEqual(week.exercises, { press_banca: 60 }, "no muta la semana");
  });

  test("lo no válido en sessions no cuenta ni se convierte en 0", () => {
    const accounts = muscleAccounts(emptyWeek(), { press_banca: 0, dominadas: -1, fondos: 1.5, prensa: Number.NaN } as never);
    assert.strictEqual(accounts.pectoral.direct, null);
    assert.strictEqual(accounts.cuadriceps.direct, null);
  });
});

describe("P1-T5 · validación estricta", () => {
  const reject = (raw: unknown, path: string) => {
    const result = parseCompletedSession(raw);
    assert.equal(result.ok, false);
    assert.equal((result as { path: string }).path, path);
    assert.ok((result as { error: string }).error.length > 0);
  };
  const setOf = (over: Record<string, unknown>) => ({
    exerciseId: "press_banca", reps: 8, weightKg: 70, rir: 2, completedAt: t(5), source: "tap", ...over,
  });

  test("una sesión válida se acepta y sale normalizada", () => {
    const loose = session({ startedAt: "2026-12-03T10:00:00Z", completedAt: "2026-12-03T11:00:00Z" });
    const normal = parsed(loose);
    assert.equal(normal.startedAt, START);
    assert.equal(canonicalSession(normal), canonicalSession(parsed(session())));
  });

  test("claves desconocidas", () => {
    reject(session({ extra: 1 }), "extra");
    reject(session({ status: "completed" }), "status");
    reject(session({ plan: [{ exerciseId: "press_banca", target: target(), nota: "x" }] }), "plan[0].nota");
    reject(session({ plan: [{ exerciseId: "press_banca", target: { ...target(), tempo: 3 } }] }), "plan[0].target.tempo");
    reject(session({ sets: [setOf({ extra: true })] }), "sets[0].extra");
  });

  test("ejercicio fuera del catálogo o fuera de plan", () => {
    reject(session({ sets: [setOf({ exerciseId: "no_existe" })] }), "sets[0].exerciseId");
    reject(session({ plan: [{ exerciseId: "no_existe", target: target() }] }), "plan[0].exerciseId");
    reject(session({ sets: [setOf({ exerciseId: "prensa" })] }), "sets[0].exerciseId");
  });

  test("peso, RIR y repeticiones fuera de rango o de paso", () => {
    reject(session({ sets: [setOf({ weightKg: 7.3 })] }), "sets[0].weightKg");
    reject(session({ sets: [setOf({ weightKg: -1 })] }), "sets[0].weightKg");
    reject(session({ sets: [setOf({ weightKg: 1000.25 })] }), "sets[0].weightKg");
    reject(session({ sets: [setOf({ rir: 10.5 })] }), "sets[0].rir");
    reject(session({ sets: [setOf({ rir: 1.2 })] }), "sets[0].rir");
    reject(session({ sets: [setOf({ reps: 0 })] }), "sets[0].reps");
    reject(session({ sets: [setOf({ reps: 31 })] }), "sets[0].reps");
    reject(session({ sets: [setOf({ reps: 8.5 })] }), "sets[0].reps");
    reject(session({ sets: [setOf({ reps: "8" })] }), "sets[0].reps");
    reject(session({ plan: [{ exerciseId: "press_banca", target: target({ restSec: 100 }) }] }), "plan[0].target.restSec");
    reject(session({ plan: [{ exerciseId: "press_banca", target: target({ sets: 0 }) }] }), "plan[0].target.sets");
  });

  test("0 kg, RIR 0 y los null son datos válidos y se conservan", () => {
    const s = parsed(session({ sets: [setOf({ weightKg: 0, rir: 0 }), setOf({ reps: null, weightKg: null, rir: null })] }));
    assert.strictEqual(s.sets[0].weightKg, 0);
    assert.strictEqual(s.sets[0].rir, 0);
    assert.deepEqual([s.sets[1].reps, s.sets[1].weightKg, s.sets[1].rir], [null, null, null]);
  });

  test("fechas y semana", () => {
    reject(session({ completedAt: "2026-12-03T09:00:00.000Z" }), "completedAt");
    reject(session({ weekMonday: "2026-12-07" }), "weekMonday");
    reject(session({ weekMonday: "2026-12-03" }), "weekMonday");
    reject(session({ weekMonday: "nope" }), "weekMonday");
    reject(session({ startedAt: "ayer" }), "startedAt");
    reject(session({ startedAt: "2026-02-30T10:00:00.000Z" }), "startedAt");
    reject(session({ sets: [setOf({ completedAt: "2026-12-03T09:00:00.000Z" })] }), "sets[0].completedAt");
    reject(session({ sets: [setOf({ completedAt: "2026-12-03T12:00:00.000Z" })] }), "sets[0].completedAt");
  });

  test("series y plan: 0 series, más de 20 por ejercicio, duplicados, límites del plan", () => {
    reject(session({ sets: [] }), "sets");
    reject(session({ sets: Array.from({ length: 21 }, () => setOf({})) }), "sets[20]");
    assert.equal(parseCompletedSession(session({ sets: Array.from({ length: 20 }, () => setOf({})) })).ok, true);
    reject(session({ plan: [{ exerciseId: "press_banca", target: target() }, { exerciseId: "press_banca", target: target() }] }), "plan[1].exerciseId");
    reject(session({ plan: [] }), "plan");
    const ids = ["press_banca", "dominadas", "fondos", "prensa", "zancadas", "curl_barra", "plancha", "hip_thrust", "face_pull", "remo_con_barra", "peso_muerto", "sentadilla", "press_militar", "jalon_al_pecho", "curl_femoral", "crunch_polea"];
    reject(session({ plan: ids.map((exerciseId) => ({ exerciseId, target: target() })) }), "plan");
    assert.equal(parseCompletedSession(session({ plan: ids.slice(0, 15).map((exerciseId) => ({ exerciseId, target: target() })) })).ok, true);
  });

  test("id que no es UUID v4", () => {
    for (const id of ["abc", "0B9F3C1E-6D3A-4F56-8A7E-2C1D9E4B7A10", "0b9f3c1e-6d3a-1f56-8a7e-2c1d9e4b7a10", "0b9f3c1e-6d3a-4f56-0a7e-2c1d9e4b7a10", 7, null]) {
      reject(session({ id }), "id");
    }
  });

  test("entradas raras no lanzan", () => {
    for (const raw of [null, undefined, 1, "x", [], {}, { id: ID_A }]) {
      assert.equal(parseCompletedSession(raw).ok, false);
      assert.equal(parseStoredSession(raw).ok, false);
    }
  });

  test("parseStoredSession exige un status válido", () => {
    assert.equal(parseStoredSession({ ...session(), status: "completed" }).ok, true);
    assert.equal(parseStoredSession({ ...session(), status: "voided" }).ok, true);
    const bad = parseStoredSession({ ...session(), status: "otro" });
    assert.equal(bad.ok, false);
    assert.equal((bad as { path: string }).path, "status");
    assert.equal(parseStoredSession(session()).ok, false);
  });

  test("canonicalSession no depende del orden de las claves", () => {
    const a = parsed(session());
    const reverseKeys = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map(reverseKeys)
        : value !== null && typeof value === "object"
          ? Object.fromEntries(Object.entries(value).reverse().map(([key, inner]) => [key, reverseKeys(inner)]))
          : value;
    const reversed = reverseKeys(a) as CompletedSession;
    assert.notEqual(JSON.stringify(reversed), JSON.stringify(a), "el orden de claves sí cambió");
    assert.equal(canonicalSession(reversed), canonicalSession(a));
    const other = parsed(session({ sets: [...(session().sets as unknown[]), (session().sets as unknown[])[0]] }));
    assert.notEqual(canonicalSession(other), canonicalSession(a));
    assert.doesNotThrow(() => canonicalSession(null as never));
  });
});

describe("P1-T6 · borrador", () => {
  test("startDraft: activo, sin ejercicios, con la semana de Madrid", () => {
    const draft = startDraft({ id: ID_A, scope: "u:abc-123", now: new Date("2026-12-06T22:30:00Z") });
    assert.deepEqual(draft, {
      version: 1, id: ID_A, scope: "u:abc-123", weekMonday: "2026-11-30", startedAt: "2026-12-06T22:30:00.000Z",
      plan: [], sets: [], rest: null, status: "active", frozen: null,
    });
    const rare = startDraft({ id: "malo", scope: "local", now: "no es fecha" });
    assert.match(rare.id, /^[0-9a-f-]{36}$/);
    assert.notEqual(rare.weekMonday, null);
  });

  test("parseLiveDraft es todo o nada y aguanta el viaje por JSON", () => {
    let draft = draftWith(["press_banca"], ["dominadas", { weightKg: null }]);
    draft = ok(recordSet(draft, "press_banca", { reps: 8, weightKg: 70, rir: 2 }, t(5)));
    assert.deepEqual(parseLiveDraft(JSON.parse(JSON.stringify(draft))), draft);
    assert.deepEqual(parseLiveDraft(JSON.stringify(draft)), draft);
    const frozen = ok(freezeDraft(draft, t(30)));
    assert.deepEqual(parseLiveDraft(JSON.parse(JSON.stringify(frozen))), frozen);

    const broken: Array<(d: Record<string, any>) => void> = [ // eslint-disable-line @typescript-eslint/no-explicit-any
      (d) => { d.version = 2; },
      (d) => { d.id = "x"; },
      (d) => { d.scope = "u:ana@correo.com"; },
      (d) => { d.scope = "otro"; },
      (d) => { d.weekMonday = "2026-12-07"; },
      (d) => { d.extra = 1; },
      (d) => { delete d.frozen; },
      (d) => { d.status = "done"; },
      (d) => { d.status = "finishing"; },
      (d) => { d.frozen = {}; },
      (d) => { d.plan[0].target.sets = 0; },
      (d) => { d.plan[0].exerciseId = "no_existe"; },
      (d) => { d.sets[0].weightKg = 7.3; },
      (d) => { d.sets[0].exerciseId = "prensa"; },
      (d) => { d.sets[0].completedAt = "2020-01-01T00:00:00.000Z"; },
      (d) => { d.rest = { exerciseId: "prensa", endsAt: START }; },
      (d) => { d.rest = { exerciseId: "press_banca", endsAt: "ayer" }; },
      (d) => { d.plan.push(d.plan[0]); },
    ];
    for (const [index, mutate] of broken.entries()) {
      const copy = JSON.parse(JSON.stringify(draft));
      mutate(copy);
      assert.equal(parseLiveDraft(copy), null, `caso ${index}`);
    }
    // Un finishing cuya carga no es la suya.
    const mismatched = JSON.parse(JSON.stringify(frozen));
    mismatched.frozen.id = ID_B;
    assert.equal(parseLiveDraft(mismatched), null);
    for (const raw of [null, undefined, 3, "{", "texto", [], {}]) assert.equal(parseLiveDraft(raw), null);
  });

  test("nextSetValues arrastra los retoques de la serie anterior y deja el null en null", () => {
    let draft = draftWith(["press_banca", { reps: 10, weightKg: 60, rir: 3 }], ["dominadas", { reps: null, weightKg: null, rir: null }]);
    assert.deepEqual(nextSetValues(draft, "press_banca"), { reps: 10, weightKg: 60, rir: 3 });
    draft = ok(recordSet(draft, "press_banca", { reps: 9, weightKg: 62.5, rir: 1.5 }, t(5)));
    assert.deepEqual(nextSetValues(draft, "press_banca"), { reps: 9, weightKg: 62.5, rir: 1.5 });
    assert.deepEqual(nextSetValues(draft, "dominadas"), { reps: null, weightKg: null, rir: null });
    draft = ok(recordSet(draft, "press_banca", { reps: null, weightKg: 0, rir: null }, t(6)));
    assert.deepEqual(nextSetValues(draft, "press_banca"), { reps: null, weightKg: 0, rir: null });
    assert.deepEqual(nextSetValues(draft, "prensa"), { reps: null, weightKg: null, rir: null });
  });

  test("pendingPlannedSets con ejercicios a medias y que superan el objetivo", () => {
    let draft = draftWith(["press_banca", { sets: 3 }], ["dominadas", { sets: 2 }], ["fondos", { sets: 4 }]);
    assert.equal(pendingPlannedSets(draft), 9);
    const v: SetValues = { reps: 8, weightKg: 70, rir: 2 };
    draft = ok(recordSet(draft, "press_banca", v, t(1))); // 1 de 3
    for (let i = 0; i < 4; i += 1) draft = ok(recordSet(draft, "dominadas", v, t(2 + i))); // 4 de 2: supera
    assert.equal(pendingPlannedSets(draft), 2 + 0 + 4);
    const done = ok(completeAsPlanned(draft, t(20)));
    assert.equal(pendingPlannedSets(done), 0);
    assert.equal(done.sets.filter((s) => s.exerciseId === "dominadas").length, 4, "no añade a lo que ya supera su objetivo");
    assert.equal(done.sets.filter((s) => s.exerciseId === "press_banca").length, 3);
    assert.equal(done.sets.filter((s) => s.source === "plan").length, 6);
    assert.equal(pendingPlannedSets(startDraft({ id: ID_A, scope: "local", now: START })), 0);
  });

  test("añadir, quitar y cambiar objetivos: duplicados, límites y series hechas", () => {
    let draft = draftWith(["press_banca"]);
    assert.equal(addExercise(draft, "press_banca").ok, false, "duplicado");
    assert.equal(addExercise(draft, "no_existe" as never).ok, false);
    assert.equal(addExercise(draft, "dominadas", { ...target(), sets: 99 }).ok, false);
    draft = ok(addExercise(draft, "dominadas")); // objetivo por defecto
    assert.deepEqual(draft.plan[1].target, DEFAULT_TARGET);
    assert.notStrictEqual(draft.plan[1].target, DEFAULT_TARGET);
    draft = ok(setTarget(draft, "dominadas", target({ sets: 5 })));
    assert.equal(draft.plan[1].target.sets, 5);
    assert.equal(setTarget(draft, "prensa", target()).ok, false);
    draft = ok(recordSet(draft, "press_banca", { reps: 8, weightKg: 70, rir: 2 }, t(1)));
    assert.equal(removeExercise(draft, "press_banca").ok, false, "ya tiene series");
    assert.deepEqual(ok(removeExercise(draft, "dominadas")).plan.map((p) => p.exerciseId), ["press_banca"]);
    assert.equal(removeExercise(draft, "prensa").ok, false);

    const ids = ["press_banca", "dominadas", "fondos", "prensa", "zancadas", "curl_barra", "plancha", "hip_thrust", "face_pull", "remo_con_barra", "peso_muerto", "sentadilla", "press_militar", "jalon_al_pecho", "curl_femoral", "crunch_polea"];
    let full = startDraft({ id: ID_A, scope: "local", now: START });
    for (const id of ids.slice(0, 15)) full = ok(addExercise(full, id as never));
    assert.equal(addExercise(full, "crunch_polea").ok, false, "más de 15");
    assert.equal(full.plan.length, 15);
  });

  test("no más de 20 series por ejercicio, y removeSet", () => {
    let draft = draftWith(["press_banca"]);
    const v: SetValues = { reps: 8, weightKg: 70, rir: 2 };
    for (let i = 0; i < 20; i += 1) draft = ok(recordSet(draft, "press_banca", v, t(i)));
    assert.equal(recordSet(draft, "press_banca", v, t(30)).ok, false);
    const fewer = ok(removeSet(draft, 3));
    assert.equal(fewer.sets.length, 19);
    assert.equal(removeSet(draft, 20).ok, false);
    assert.equal(removeSet(draft, -1).ok, false);
    assert.equal(removeSet(draft, 1.5).ok, false);
    assert.equal(draft.sets.length, 20, "no muta");
  });

  test("las series y el cierre nunca retroceden en el tiempo aunque el reloj lo haga", () => {
    let draft = draftWith(["press_banca"]);
    draft = ok(recordSet(draft, "press_banca", { reps: 8, weightKg: 70, rir: 2 }, t(10)));
    draft = ok(recordSet(draft, "press_banca", { reps: 8, weightKg: 70, rir: 2 }, t(5))); // reloj atrás
    assert.equal(draft.sets[1].completedAt, t(10));
    const early = ok(recordSet(draftWith(["press_banca"]), "press_banca", { reps: 8, weightKg: 70, rir: 2 }, t(-30)));
    assert.equal(early.sets[0].completedAt, START, "no antes del inicio");
    const frozen = ok(freezeDraft(draft, t(1))).frozen;
    assert.equal(frozen?.completedAt, t(10));
    assert.equal(parseCompletedSession(frozen).ok, true);
  });

  test("freezeDraft congela, exige series y unfreezeDraft devuelve a active", () => {
    const empty = draftWith(["press_banca"]);
    assert.equal(freezeDraft(empty, t(5)).ok, false);
    let draft = ok(recordSet(empty, "press_banca", { reps: 8, weightKg: 70, rir: 2 }, t(1)));
    const frozenDraft = ok(freezeDraft(draft, t(30)));
    assert.equal(frozenDraft.status, "finishing");
    assert.equal(frozenDraft.rest, null);
    assert.equal(frozenDraft.frozen?.completedAt, t(30));
    assert.equal(parseCompletedSession(frozenDraft.frozen).ok, true);
    assert.equal(draft.status, "active", "no muta");
    // Congelado: nada se edita.
    assert.equal(addExercise(frozenDraft, "dominadas").ok, false);
    assert.equal(recordSet(frozenDraft, "press_banca", { reps: 8, weightKg: 70, rir: 2 }, t(31)).ok, false);
    assert.equal(removeSet(frozenDraft, 0).ok, false);
    assert.equal(completeAsPlanned(frozenDraft, t(31)).ok, false);
    assert.equal(freezeDraft(frozenDraft, t(31)).ok, false);
    draft = ok(unfreezeDraft(frozenDraft));
    assert.equal(draft.status, "active");
    assert.equal(draft.frozen, null);
    assert.equal(unfreezeDraft(draft).ok, false);
  });
});

describe("P1-T7 · descanso", () => {
  const withRest = (restSec: number | null) =>
    ok(recordSet(draftWith(["press_banca", { restSec }]), "press_banca", { reps: 8, weightKg: 70, rir: 2 }, START));

  test("recordSet arranca el descanso con restSec > 0; con 0 o null no hay temporizador", () => {
    const draft = withRest(90);
    assert.deepEqual(draft.rest, { exerciseId: "press_banca", endsAt: "2026-12-03T10:01:30.000Z" });
    assert.equal(withRest(0).rest, null);
    assert.equal(withRest(null).rest, null);
    assert.equal(restRemainingMs(withRest(0), START), 0);
    assert.equal(restRemainingMs(withRest(null), START), 0);
  });

  test("restRemainingMs se calcula con marcas absolutas y nunca es negativo", () => {
    const draft = withRest(90);
    assert.equal(restRemainingMs(draft, START), 90_000);
    assert.equal(restRemainingMs(draft, "2026-12-03T10:01:00.000Z"), 30_000);
    assert.equal(restRemainingMs(draft, "2026-12-03T10:01:30.000Z"), 0);
    assert.equal(restRemainingMs(draft, "2026-12-03T12:00:00.000Z"), 0);
    assert.equal(restRemainingMs(draft, new Date("2026-12-03T10:00:30Z")), 60_000);
    assert.equal(restRemainingMs(draft, Date.parse(START) + 10_000), 80_000);
    for (const garbage of [Number.NaN, "x", null, undefined]) {
      const value = restRemainingMs(draft, garbage as never);
      assert.ok(Number.isFinite(value) && value >= 0);
    }
  });

  test("extendRest suma 15 s y skipRest lo quita, sin mutar", () => {
    const draft = withRest(90);
    const longer = extendRest(draft, "2026-12-03T10:01:00.000Z");
    assert.equal(restRemainingMs(longer, "2026-12-03T10:01:00.000Z"), 45_000);
    assert.equal(restRemainingMs(draft, "2026-12-03T10:01:00.000Z"), 30_000, "no muta");
    assert.equal(restRemainingMs(extendRest(draft, "2026-12-03T10:01:00.000Z", 30), "2026-12-03T10:01:00.000Z"), 60_000);
    // Con el descanso ya acabado se cuenta desde ahora.
    const late = "2026-12-03T10:05:00.000Z";
    assert.equal(restRemainingMs(extendRest(draft, late), late), 15_000);
    assert.equal(extendRest(draft, late, -5), draft);
    const skipped = skipRest(draft);
    assert.equal(skipped.rest, null);
    assert.equal(restRemainingMs(skipped, START), 0);
    const none = withRest(0);
    assert.equal(extendRest(none, START), none);
    assert.equal(skipRest(none), none);
  });

  test("quitar la última serie cancela el descanso; quitar otra no", () => {
    let draft = draftWith(["press_banca"]);
    draft = ok(recordSet(draft, "press_banca", { reps: 8, weightKg: 70, rir: 2 }, t(1)));
    draft = ok(recordSet(draft, "press_banca", { reps: 8, weightKg: 70, rir: 2 }, t(2)));
    assert.notEqual(draft.rest, null);
    assert.notEqual(ok(removeSet(draft, 0)).rest, null);
    assert.equal(ok(removeSet(draft, 1)).rest, null);
  });
});

describe("P1-T8 · UUID", () => {
  const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  test("sin randomUUID da un v4 válido con getRandomValues", () => {
    let calls = 0;
    const fake = {
      getRandomValues: (array: Uint8Array) => {
        calls += 1;
        for (let i = 0; i < array.length; i += 1) array[i] = 0xff; // peor caso para los bits de versión
        return array;
      },
    };
    const id = newSessionId(fake);
    assert.match(id, V4);
    assert.equal(calls, 1);
    assert.equal(id, "ffffffff-ffff-4fff-bfff-ffffffffffff");
    const zeros = newSessionId({ getRandomValues: (a) => a.fill(0) });
    assert.equal(zeros, "00000000-0000-4000-8000-000000000000");
    assert.equal(parseCompletedSession(session({ id })).ok, true);
  });

  test("usa randomUUID si existe, y cae al siguiente método si falla o devuelve algo raro", () => {
    assert.equal(newSessionId({ randomUUID: () => ID_A }), ID_A);
    assert.equal(newSessionId({ randomUUID: () => ID_A.toUpperCase() }), ID_A);
    assert.match(newSessionId({ randomUUID: () => "no-es-uuid", getRandomValues: (a) => a.fill(7) }), V4);
    assert.match(newSessionId({ randomUUID: () => { throw new Error("sin contexto seguro"); } }), V4);
    assert.match(newSessionId({}), V4);
    assert.match(newSessionId(null), V4);
    assert.match(newSessionId(), V4);
    assert.notEqual(newSessionId(), newSessionId());
  });
});

describe("marcas", () => {
  const sessionAt = (id: string, completedAt: string, exerciseId: string, reps: number, weightKg: number | null, rir: number | null, extra: Record<string, unknown> = {}) =>
    ({
      ...parsed(session({
        id,
        completedAt,
        plan: [{ exerciseId, target: target() }],
        sets: [{ exerciseId, reps, weightKg, rir, completedAt: t(5), source: "tap" }],
      })),
      ...extra,
    });

  test("lastMarks toma la última sesión completada por ejercicio, desempata por id y salta las anuladas", () => {
    const old = sessionAt(ID_A, "2026-12-03T11:00:00.000Z", "press_banca", 8, 70, 2);
    const recent = sessionAt(ID_B, "2026-12-03T12:00:00.000Z", "press_banca", 5, 80, 1);
    assert.equal(lastMarks([old, recent]).press_banca?.sessionId, ID_B);
    assert.equal(lastMarks([recent, old]).press_banca?.sessionId, ID_B);
    assert.equal(lastMarks([old, { ...recent, status: "voided" }]).press_banca?.sessionId, ID_A);
    assert.equal(lastMarks([old, { ...recent, status: "completed" }]).press_banca?.sessionId, ID_B);
    // Mismo instante: gana el id mayor, sea cual sea el orden de entrada.
    const tieA = sessionAt(ID_A, "2026-12-03T12:00:00.000Z", "press_banca", 8, 70, 2);
    assert.equal(lastMarks([tieA, recent]).press_banca?.sessionId, ID_B);
    assert.equal(lastMarks([recent, tieA]).press_banca?.sessionId, ID_B);
    assert.deepEqual(lastMarks([]), {});
  });

  test("la marca lleva las series, el objetivo y el mejor e1RM", () => {
    const mark = lastMarks([parsed(session())]);
    assert.deepEqual(Object.keys(mark).sort(), ["dominadas", "press_banca"]);
    assert.deepEqual(mark.press_banca?.sets, [
      { reps: 8, weightKg: 70, rir: 2, source: "tap" },
      { reps: 8, weightKg: 70, rir: 2, source: "tap" },
    ]);
    assert.deepEqual(mark.press_banca?.target, target());
    assert.equal(mark.press_banca?.completedAt, END);
    assert.equal(mark.press_banca?.bestE1rmKg, estimateOneRepMax(70, 8, 2));
    assert.equal(mark.dominadas?.bestE1rmKg, null, "0 kg: sin carga, sin e1RM");
    assert.strictEqual(mark.dominadas?.sets[0].weightKg, 0);
  });

  test("un ejercicio del plan sin series no tiene marca", () => {
    const s = parsed(session({ plan: [{ exerciseId: "press_banca", target: target() }, { exerciseId: "prensa", target: target() }] , sets: [{ exerciseId: "press_banca", reps: 8, weightKg: 70, rir: 2, completedAt: t(5), source: "tap" }] }));
    assert.deepEqual(Object.keys(lastMarks([s])), ["press_banca"]);
  });

  test("mergeMarks sustituye solo si la sesión es igual o posterior, y no muta", () => {
    const old = sessionAt(ID_A, "2026-12-03T11:00:00.000Z", "press_banca", 8, 70, 2);
    const recent = sessionAt(ID_B, "2026-12-03T12:00:00.000Z", "press_banca", 5, 80, 1);
    const base = lastMarks([recent]);
    const snapshot = JSON.stringify(base);
    const merged = mergeMarks(base, old);
    assert.equal(merged.press_banca?.sessionId, ID_B, "una sesión más antigua no pisa la marca");
    assert.equal(JSON.stringify(base), snapshot);
    const newer = sessionAt(ID_A, "2026-12-04T09:00:00.000Z", "press_banca", 6, 75, 2);
    assert.equal(mergeMarks(base, newer).press_banca?.sessionId, ID_A);
    assert.equal(JSON.stringify(base), snapshot);
    assert.deepEqual(mergeMarks(base, { ...newer, status: "voided" }), base);
    assert.deepEqual(mergeMarks({}, recent), lastMarks([recent]));
    // Misma sesión dos veces: idempotente.
    assert.deepEqual(mergeMarks(mergeMarks({}, recent), recent), lastMarks([recent]));
  });
});
