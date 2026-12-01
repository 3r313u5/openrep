import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  EXERCISES,
  EXERCISE_SETS_MAX,
  estimateOneRepMax,
  exerciseById,
  fractionOfOneRepMax,
  loadForReps,
  repsToFailure,
  roundLoadDown,
  rpeFromRir,
} from "./training-exercises.ts";
import {
  MUSCLES,
  SECONDARY_WEIGHT,
  addExerciseSets,
  demoWeek,
  emptyWeek,
  muscleAccounts,
  normalizeWeekReport,
  setExerciseSets,
  volumeFor,
  volumeSummary,
} from "./training-model.ts";
import { loadTraining, saveTraining } from "./storage.ts";

const close = (actual: number | null, expected: number, message?: string) => {
  assert.ok(actual !== null && Math.abs(actual - expected) < 1e-9, message ?? `${actual} ≈ ${expected}`);
};

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  };
}

describe("catálogo de ejercicios", () => {
  const groups = new Set<string>(MUSCLES.map((muscle) => muscle.id));

  test("identificadores únicos y estables, con nombre", () => {
    assert.equal(new Set(EXERCISES.map((exercise) => exercise.id)).size, EXERCISES.length);
    for (const exercise of EXERCISES) {
      assert.match(exercise.id, /^[a-z]+(_[a-z]+)*$/, exercise.id);
      assert.ok(exercise.name.length > 2, exercise.id);
    }
    assert.equal(exerciseById("press_banca")?.name, "Press de banca");
    assert.equal(exerciseById("inventado"), null);
    assert.equal(exerciseById(42), null);
  });

  test("un grupo principal y cero o más secundarios, todos de los 15 grupos y sin repetir", () => {
    for (const exercise of EXERCISES) {
      assert.ok(groups.has(exercise.primaryGroup), `${exercise.id}: principal desconocido`);
      for (const group of exercise.secondaryGroups) {
        assert.ok(groups.has(group), `${exercise.id}: secundario desconocido ${group}`);
        assert.notEqual(group, exercise.primaryGroup, `${exercise.id}: el principal no es secundario`);
      }
      assert.equal(new Set(exercise.secondaryGroups).size, exercise.secondaryGroups.length, exercise.id);
    }
  });

  test("cada uno de los 15 grupos tiene al menos un ejercicio que lo trabaja de principal", () => {
    const covered = new Set(EXERCISES.map((exercise) => exercise.primaryGroup));
    for (const muscle of MUSCLES) assert.ok(covered.has(muscle.id), `sin ejercicio para ${muscle.id}`);
  });
});

describe("registro de ejercicios de la semana", () => {
  test("solo guarda enteros positivos; quitar series devuelve el ejercicio a «sin registrar»", () => {
    let log = setExerciseSets({}, "press_banca", 4);
    assert.deepEqual(log, { press_banca: 4 });
    log = addExerciseSets(log, "press_banca", 2);
    assert.deepEqual(log, { press_banca: 6 });
    assert.deepEqual(addExerciseSets(log, "press_banca", 0), log, "sumar 0 no cambia nada");
    assert.deepEqual(addExerciseSets(log, "press_banca", 1.5), log, "ni medias series");
    assert.deepEqual(addExerciseSets(log, "press_banca", 1000), log, "ni un valor fuera de rango");
    assert.deepEqual(addExerciseSets({ press_banca: 59 }, "press_banca", 5), {
      press_banca: EXERCISE_SETS_MAX,
    });

    for (const gone of [0, null, -1, 2.5]) {
      assert.deepEqual(setExerciseSets(log, "press_banca", gone), {}, `${gone} lo quita`);
      assert.equal("press_banca" in setExerciseSets(log, "press_banca", gone), false, "no queda un 0");
    }
    assert.deepEqual(log, { press_banca: 6 }, "no muta la entrada");
  });

  test("normalizar descarta ejercicios desconocidos y valores no válidos, incluido el 0", () => {
    const { week, discarded } = normalizeWeekReport({
      volume: { pectoral: 2 },
      exercises: { press_banca: 4, sentadilla: "3", dominadas: 0, prensa: 2.5, curl_barra: -1, inventado: 3, plancha: null },
    });
    assert.deepEqual(week.exercises, { press_banca: 4, sentadilla: 3 });
    assert.equal(discarded, 4, "0, 2.5, -1 e «inventado»; null es simplemente «sin registrar»");
    assert.equal(normalizeWeekReport({ exercises: "muchos" }).discarded, 1);
    assert.deepEqual(normalizeWeekReport({ volume: {} }).week.exercises, {}, "sin la clave, registro vacío");
  });

  test("se guarda y se vuelve a leer igual; una semana sin ejercicios sigue siendo válida", () => {
    const storage = memoryStorage();
    const week = emptyWeek();
    week.volume.abs = 0;
    week.exercises = { press_banca: 4, dominadas: 3 };
    assert.equal(saveTraining(storage, { "2026-11-30": week, "2026-12-07": emptyWeek() }), true);

    const loaded = loadTraining(storage);
    assert.equal(loaded.corrupt, false);
    assert.deepEqual(loaded.weeks["2026-11-30"], week);
    assert.deepEqual(loaded.weeks["2026-12-07"].exercises, {});

    // Lo que escribía la versión sin ejercicios (sin la clave `exercises`) se lee sin avisos.
    storage.setItem(
      "openrep.v2",
      JSON.stringify({ version: 2, weeks: { "2026-11-30": { volume: { abs: 0 }, goals: {} } } }),
    );
    const older = loadTraining(storage);
    assert.deepEqual({ corrupt: older.corrupt, warning: older.warning }, { corrupt: false, warning: "" });
    assert.deepEqual(older.weeks["2026-11-30"].exercises, {});
  });
});

describe("contabilidad por grupo: Directo / Total contable (1 + 0,5)", () => {
  test("sin datos todo es null: «sin registrar» no es 0", () => {
    const accounts = muscleAccounts(emptyWeek());
    for (const { id } of MUSCLES) {
      assert.deepEqual(accounts[id], {
        manual: null, primary: null, direct: null, secondary: null, countable: null,
      });
    }
    assert.deepEqual(volumeSummary(volumeFor(emptyWeek(), "countable")).total, null);
  });

  test("principal cuenta 1, secundario 0,5 y el desglose va por separado", () => {
    const week = emptyWeek();
    week.exercises = { press_banca: 4 }; // pectoral; secundarios: tríceps y deltoides
    const accounts = muscleAccounts(week);

    assert.deepEqual(accounts.pectoral, {
      manual: null, primary: 4, direct: 4, secondary: null, countable: 4,
    });
    assert.deepEqual(accounts.triceps, {
      manual: null, primary: null, direct: null, secondary: 4, countable: 2,
    });
    assert.equal(accounts.triceps.direct, null, "trabajar de secundario no inventa series directas");
    assert.equal(accounts.biceps.countable, null, "un grupo que no interviene sigue sin dato");
    assert.equal(SECONDARY_WEIGHT, 0.5);
  });

  test("lo anotado a mano se suma a lo registrado por ejercicio, y el 0 explícito se respeta", () => {
    const week = emptyWeek();
    week.volume.pectoral = 2.5;
    week.volume.aductores = 0;
    week.volume.triceps = 3;
    week.exercises = { press_banca: 4, fondos: 3, sentadilla: 5 };
    const accounts = muscleAccounts(week);

    assert.deepEqual(accounts.pectoral, {
      manual: 2.5, primary: 7, direct: 9.5, secondary: null, countable: 9.5,
    });
    assert.deepEqual(accounts.triceps, {
      manual: 3, primary: null, direct: 3, secondary: 7, countable: 6.5,
    });
    // Aductores: 0 anotado a mano y secundario en la sentadilla.
    assert.deepEqual(accounts.aductores, {
      manual: 0, primary: null, direct: 0, secondary: 5, countable: 2.5,
    });
    assert.strictEqual(volumeFor(week, "direct").aductores, 0, "en Directo sigue siendo descanso explícito");
    assert.strictEqual(volumeFor(week, "direct").abductores, null);
  });

  test("cada serie física cuenta una sola vez en el total, se mire como se mire", () => {
    const week = demoWeek();
    const manual = volumeSummary(week.volume).total ?? 0;
    const logged = Object.values(week.exercises).reduce((sum, sets) => sum + (sets ?? 0), 0);
    assert.ok(logged > 0, "la demo trae ejercicios");

    // El total físico es la suma de directas: no depende de cuántos secundarios tenga un ejercicio.
    assert.equal(volumeSummary(volumeFor(week, "direct")).total, manual + logged);

    // El total contable añade exactamente 0,5 por cada pareja serie–grupo secundario.
    const secondaryPairs = EXERCISES.reduce(
      (sum, exercise) => sum + (week.exercises[exercise.id] ?? 0) * exercise.secondaryGroups.length,
      0,
    );
    assert.equal(
      volumeSummary(volumeFor(week, "countable")).total,
      manual + logged + SECONDARY_WEIGHT * secondaryPairs,
    );
  });

  test("no muta la semana", () => {
    const week = demoWeek();
    const before = JSON.stringify(week);
    muscleAccounts(week);
    volumeFor(week, "countable");
    assert.equal(JSON.stringify(week), before);
  });
});

describe("intensidades: e1RM, RIR y RPE", () => {
  test("repeticiones hasta el fallo = repeticiones + RIR, con validación estricta", () => {
    assert.equal(repsToFailure(8, 2), 10);
    assert.equal(repsToFailure(5), 5);
    assert.equal(repsToFailure(6, 1.5), 7.5);
    for (const [reps, rir] of [[0, 0], [31, 0], [2.5, 0], [-1, 0], [8, -1], [8, 11], [8, 0.3], ["8", 2], [8, "2"], [NaN, 0]]) {
      assert.equal(repsToFailure(reps, rir), null, `${String(reps)} reps, RIR ${String(rir)}`);
    }
    assert.equal(rpeFromRir(0), 10);
    assert.equal(rpeFromRir(2), 8);
    assert.equal(rpeFromRir(1.5), 8.5);
    assert.equal(rpeFromRir(-1), null);
  });

  test("e1RM por Epley con el RIR incluido", () => {
    close(estimateOneRepMax(100, 5), 100 * (1 + 5 / 30));
    close(estimateOneRepMax(70, 8, 2), 70 * (1 + 10 / 30));
    // Mismas repeticiones hasta el fallo, mismo 1RM: 8 con RIR 2 equivale a 10 al fallo.
    close(estimateOneRepMax(70, 8, 2), estimateOneRepMax(70, 10, 0) as number);
    assert.equal(estimateOneRepMax(100, 1), 100, "una repetición al fallo es el 1RM");
    assert.ok((estimateOneRepMax(100, 1, 1) as number) > 100, "una con una en reserva queda por debajo del 1RM");
  });

  test("un dato no válido devuelve null, nunca 0", () => {
    for (const weight of [0, -20, NaN, Infinity, 1001, "70", null, undefined]) {
      assert.equal(estimateOneRepMax(weight, 8, 2), null, `peso ${String(weight)}`);
    }
    assert.equal(estimateOneRepMax(70, 0, 2), null);
    assert.equal(estimateOneRepMax(70, 8, 12), null);
    assert.equal(loadForReps(0, 8, 2), null);
    assert.equal(loadForReps(null, 8, 2), null);
    assert.equal(loadForReps(100, 40, 0), null);
    assert.equal(fractionOfOneRepMax(8, -1), null);
  });

  test("la carga para un objetivo es la inversa exacta del e1RM", () => {
    for (const [weight, reps, rir] of [[100, 5, 0], [70, 8, 2], [42.5, 12, 3], [140, 1, 0], [60, 15, 1.5]]) {
      const oneRepMax = estimateOneRepMax(weight, reps, rir) as number;
      close(loadForReps(oneRepMax, reps, rir), weight);
    }
    assert.equal(fractionOfOneRepMax(1), 1);
    close(fractionOfOneRepMax(10), 0.75);
    // Más repeticiones o más reserva piden siempre menos carga.
    const loads = [1, 3, 5, 8, 10, 12].map((reps) => loadForReps(120, reps, 2) as number);
    for (let i = 1; i < loads.length; i += 1) assert.ok(loads[i] < loads[i - 1]);
    assert.ok((loadForReps(120, 8, 3) as number) < (loadForReps(120, 8, 1) as number));
  });

  test("el redondeo de carga es siempre hacia abajo", () => {
    assert.equal(roundLoadDown(93.3), 92.5);
    assert.equal(roundLoadDown(92.5), 92.5);
    assert.equal(roundLoadDown(94.99), 92.5);
    assert.equal(roundLoadDown(1.9), 0);
    assert.equal(roundLoadDown(93.3, 1), 93);
    assert.equal(roundLoadDown(93.3, 0), 93.3, "un paso no válido no toca la carga");
  });
});
