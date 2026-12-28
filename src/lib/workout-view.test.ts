import assert from "node:assert/strict";
import { test } from "node:test";

import { routineLabel, seriesReading, setsForExercise } from "../components/live/workout-view.ts";
import { DEFAULT_TARGET, LIVE_LIMITS, startDraft } from "./live-session.ts";
import type { PerformedSet, PlannedExercise } from "./live-session.ts";
import type { ExerciseId } from "./training-exercises.ts";

const moment = "2026-12-24T11:00:00.000Z";
const entry = (exerciseId: ExerciseId, sets = 3): PlannedExercise => ({
  exerciseId,
  target: { ...DEFAULT_TARGET, sets },
});
const set = (exerciseId: ExerciseId, weightKg: number | null): PerformedSet => ({
  exerciseId, weightKg, reps: 8, rir: null, completedAt: moment, source: "tap",
});
const draft = startDraft({ id: "14a4bc87-36c7-4098-90fb-41d00991e406", scope: "local", now: moment });

test("La etiqueta describe el plan completo, sin inventar una rutina para una sesión mixta", () => {
  assert.equal(routineLabel([]), "Sesión libre");
  assert.equal(routineLabel([entry("press_banca"), entry("press_militar")]), "Empuje");
  assert.equal(routineLabel([entry("dominadas"), entry("remo_con_barra")]), "Tirón");
  assert.equal(routineLabel([entry("sentadilla"), entry("prensa")]), "Pierna");
  assert.equal(routineLabel([entry("sentadilla"), entry("press_banca")]), "Sesión libre");
});

test("Al alternar ejercicios, Deshacer usa el índice real y cada ejercicio mantiene su objetivo", () => {
  const plan = [entry("press_banca", 1), entry("dominadas", 5)];
  const sets = [set("dominadas", null), set("press_banca", 62.5), set("dominadas", 0)];
  const state = { ...draft, plan, sets };
  const bench = setsForExercise(state, plan[0]);
  const pull = setsForExercise(state, plan[1]);
  assert.deepEqual(bench.done.map(({ index }) => index), [1]);
  assert.equal(bench.extra, true);
  assert.deepEqual(pull.done.map(({ index }) => index), [0, 2]);
  assert.equal(pull.number, 3);
  assert.equal(pull.extra, false);
  assert.deepEqual(state.sets, sets);
});

test("La tira y la marca distinguen peso vacío, cero, cuartos de kilo y repeticiones sin dato", () => {
  assert.equal(seriesReading(set("press_banca", null)), "— × 8");
  assert.equal(seriesReading(set("press_banca", 0), true), "0 kg × 8");
  assert.equal(seriesReading(set("press_banca", 62.25), true), "62,25 kg × 8");
  assert.equal(seriesReading({ weightKg: 80, reps: null, rir: 0 }), "80 × —");
});

test("La presentación refleja objetivos entre una serie y el máximo permitido", () => {
  for (const n of [1, 2, 6, LIVE_LIMITS.targetSetsMax]) {
    const plan = [entry("press_banca", n)];
    const sets = Array.from({ length: n - 1 }, () => set("press_banca", 42.5));
    const view = setsForExercise({ ...draft, plan, sets }, plan[0]);
    assert.equal(view.number, n);
    assert.equal(view.extra, false);
    assert.equal(view.done.length, n - 1);
  }
});
