import assert from "node:assert/strict";
import { test } from "node:test";

import type { Interview, InterviewAnswers, PlanSlot, StrengthReference } from "./contracts.ts";
import { actualMap, plannedMap } from "./metrics.ts";
import {
  acceptDraft, answerStep, blankDay, copyDay, dayTiming, editDay, editSlot, manualPlan, nextStep,
  recommendPlan, removeSlots, reorderSlots, restoreVersion, usefulMinutes,
} from "./plan.ts";
import type { PlanRequest } from "./plan.ts";
import { canGroupManually, proposeLoad, proposeNextSet, reviewReasons } from "./progression.ts";
import { adjustPosition, prepareOccurrence, registerSet, startOccurrence, startSession } from "./session.ts";

const time = { declaredMinutes: 60, changingRoomMinutes: 15 };
const at = "2026-07-14T16:30:00Z";
const ref: StrengthReference = { variant: "press_banca", loadMode: "total", kind: "recent_set",
  referenceId: "referencia", date: "2026-07-01", figures: { weightKg: 60, reps: 8, rir: 2, seconds: null } };
const manual: PlanSlot = { variant: "press_banca", slotId: "primera", unit: "reps", loadMode: "total", ordinal: 1,
  kind: "work", target: { ...ref.figures, restSec: 90 } };
const answers: InterviewAnswers = {
  level: { state: "answered", value: "advanced" }, goals: { state: "answered", value: ["strength"] },
  priorities: { state: "answered", value: { muscles: ["triceps"], variants: ["press_banca"] } },
  equipment: { state: "answered", value: ["barra", "polea"] }, preferences: { state: "skipped" },
  avoid: { state: "answered", value: [] }, references: { state: "answered", value: ["referencia"] },
  schedule: { state: "answered", value: { kind: "fixed_days", weekdays: [5, 1, 3] } },
  time: { state: "answered", value: time },
};
const request: PlanRequest = {
  planId: "rutina", profileRev: 3, profile: { level: "advanced", detail: "simple", timeBudget: time, equipment: ["barra", "polea"] },
  interview: { step: "done", answers }, references: [ref], material: { press_banca: { loadMode: "total", stepKg: 2.5 } },
};
function withAnswers(over: InterviewAnswers): PlanRequest {
  return { ...request, interview: { step: "done", answers: { ...answers, ...over } } };
}

test("T-01 · el perfil principiante prepara días editables sin carga ni RIR y el avanzado utiliza solo referencias elegidas", () => {
  const beginner = recommendPlan(withAnswers({ level: { state: "answered", value: "beginner" } }));
  assert.ok(beginner.feasible);
  assert.ok(beginner.draft.days.every(d => d.slots.length && d.slots.every(s => s.target.rir === null && s.target.weightKg === null)));
  assert.equal(beginner.days[0].weekday, 1);
  assert.ok(beginner.draft.reasons.includes("level.beginnerWithoutRir"));
  const plan = recommendPlan(request);
  assert.deepEqual(plan, recommendPlan(structuredClone(request)));
  assert.ok(plan.feasible);
  assert.deepEqual(plan.days.map(d => d.weekday), [1, 3, 5]);
  assert.equal(plan.usefulMinutes, 45);
  assert.equal(plan.fit, "unknown");
  assert.ok(plan.days[0].timing.missing.includes("openRestSec"));
  assert.equal(plan.days[0].timing.estimatedSec, null);
  const press = plan.draft.days[0].slots.find(s => s.variant === "press_banca" && s.kind === "work")!;
  assert.deepEqual(press.target, { reps: 6, weightKg: 62.5, rir: 2, seconds: null, restSec: null });
  assert.equal(plan.days[0].decisions.find(d => d.variant === "press_banca")?.referenceId, ref.referenceId);
  assert.ok(plan.provisional.includes("estimation.formula"));
  assert.ok(plan.provisional.includes("contribution.byVariant"));
  assert.equal(actualMap([]).physicalSets, 0);
  const skipped = recommendPlan(withAnswers({ references: { state: "skipped" } }));
  assert.ok(skipped.draft.days[0].slots.every(s => s.target.weightKg === null));
  assert.deepEqual(plannedMap(skipped.draft.days), plannedMap(plan.draft.days));
  const noRef = recommendPlan(withAnswers({ references: { state: "answered", value: ["inexistente"] } }));
  assert.ok(noRef.unmet.some(s => s.includes("referencia")));
  assert.ok(noRef.draft.days[0].slots.every(s => s.target.weightKg === null));
  const habitual = recommendPlan(withAnswers({ goals: { state: "answered", value: ["habit"] } }));
  assert.ok(habitual.draft.days[0].slots.some(s => s.kind === "work" && s.target.rir === 2));
  assert.ok(habitual.draft.days[0].slots.every(s => s.target.weightKg === null));
});

test("T-02 · día en blanco, copiar, mover, quitar, aceptar y empezar sin mutar el original", () => {
  const empty = manualPlan("manual");
  const a = editSlot(blankDay("a", "Original"), manual);
  const first = editDay(empty, a);
  const copy = copyDay(a, "b", "Copia");
  assert.notEqual(copy.slots[0].slotId, a.slots[0].slotId);
  const b = editSlot(copy, { ...copy.slots[0], target: { ...manual.target, reps: 5 } });
  const third = editSlot(b, { ...manual, slotId: "otra", ordinal: 2 });
  const moved = reorderSlots(third, ["otra", b.slots[0].slotId]);
  assert.equal(moved.slots[0].slotId, "otra");
  assert.equal(removeSlots(moved, ["otra"]).slots[0].ordinal, 1);
  const full = editDay(first, moved);
  assert.equal(full.days[1].slots[1].target.reps, 5);
  assert.equal(full.days[0].slots[0].target.reps, 8);
  assert.equal(empty.days.length, 0);
  assert.equal(acceptDraft(empty, 0, at), null);
  assert.equal(acceptDraft(full, 1, at), null);
  const accepted = acceptDraft(full, 0, at)!;
  const started = startSession({ sessionId: "uno", plan: accepted, dayId: "a", startedAt: at });
  accepted.days[0].slots[0].target.weightKg = 200;
  assert.equal(started.positions[0].target?.weightKg, 60);
  assert.equal(full.days[0].slots[0].target.weightKg, 60);
  assert.equal(acceptDraft(full, 0, at, { answers: { avoid: { state: "answered", value: ["press_banca"] } } }), null);
  assert.throws(() => editSlot(a, { ...manual, variant: "plancha", unit: "seconds" }));
});

test("entrevista · saltos pertinentes, respuestas reutilizables y dependencias sin invalidaciones ajenas", () => {
  const start: Interview = { step: "level", answers: {} };
  assert.equal(nextStep(start.answers), "level");
  const novice = answerStep(start, "level", { state: "answered", value: "beginner" });
  const habit = answerStep(novice, "goals", { state: "answered", value: ["habit"] });
  assert.equal(habit.step, "equipment");
  assert.equal(nextStep({ ...answers, level: { state: "answered", value: "beginner" }, references: undefined }), "done");
  const prior = structuredClone(request.interview);
  const changed = answerStep(prior, "equipment", { state: "answered", value: ["peso_corporal"] });
  assert.equal(changed.answers.priorities?.state, "invalidated");
  assert.deepEqual(changed.answers.references, { state: "invalidated", value: ["referencia"] });
  assert.deepEqual(changed.answers.time, prior.answers.time);
  assert.deepEqual(changed.answers.schedule, prior.answers.schedule);
  assert.deepEqual(prior, request.interview);
  const unrelated = answerStep(prior, "time", { state: "answered", value: { declaredMinutes: 25, changingRoomMinutes: 0 } });
  assert.deepEqual(unrelated.answers.references, prior.answers.references);
  assert.equal(unrelated.step, "done");
  assert.equal(recommendPlan({ ...request, interview: unrelated }).usefulMinutes, 25);
  assert.deepEqual(manualPlan("independiente").days, []);
  assert.deepEqual(prior.answers.references, answers.references);
  const noBar = answerStep(prior, "equipment", { state: "answered", value: ["maquina", "polea"] }, [ref]);
  assert.deepEqual(noBar.answers.references, { state: "invalidated", value: ["referencia"] });
});

test("una cita reprogramada mantiene identidad y la restauración no altera lo iniciado", () => {
  const first = acceptDraft(editDay(manualPlan("rutina"), editSlot(blankDay("d", "Original"), manual)), 0, at)!;
  const initial = prepareOccurrence("cita", first, "d", "2026-07-12");
  const started = startOccurrence(initial, first, { sessionId: "sesion", startedAt: at });
  const revised = { ...first, plan: { ...first.plan, version: 2 }, days: [{ ...first.days[0], name: "Otra" }] };
  const moved = prepareOccurrence(initial.occurrenceId, revised, "d", "2026-07-15");
  assert.equal(moved.occurrenceId, started.start.occurrenceId);
  assert.equal(started.start.habitDate, "2026-07-14");
  assert.throws(() => startOccurrence(initial, revised, { sessionId: "nueva", startedAt: at }));
  assert.equal(restoreVersion(first, revised, 1, at), null);
  const restored = restoreVersion(first, revised, 2, at)!;
  assert.equal(restored.plan.version, 3);
  assert.equal(restored.days[0].name, "Original");
  assert.equal(started.start.origin.kind === "routine" && started.start.origin.plan.version, 1);
});

test("RC-04 · mínimo conocido, tiempos personales, vestuario una vez y descanso abierto", () => {
  assert.equal(usefulMinutes(time), 45);
  assert.equal(usefulMinutes({ declaredMinutes: 25, changingRoomMinutes: 0 }), 25);
  assert.equal(usefulMinutes({ declaredMinutes: 25, changingRoomMinutes: null }), null);
  const warmup = { ...manual, kind: "warmup" as const, slotId: "calentar", ordinal: 1, target: { ...manual.target, restSec: null } };
  const day = { dayId: "ejemplo", name: "Ejemplo", slots: [
    warmup, { ...manual, ordinal: 2 }, { ...manual, slotId: "plancha", ordinal: 3, variant: "plancha" as const, unit: "seconds" as const,
      target: { seconds: 30, weightKg: null, reps: null, rir: null, restSec: 90 } },
  ] };
  const unknown = dayTiming(day, time);
  assert.equal(unknown.fit, "unknown");
  assert.equal(unknown.minimumSec, 120);
  assert.equal(unknown.maxMarginSec, 45 * 60 - 120);
  assert.equal(unknown.estimatedSec, null);
  const measured = dayTiming(day, time, { warmupSec: 300, warmupSetSec: 25, workSetSec: 45, stationChangeSec: 15, openRestSec: 120 });
  assert.deepEqual(measured.parts, { warmupSec: 300, warmupSetSec: 25, workSetSec: 45 + 30, stationChangeSec: 15, restSec: 210 });
  assert.equal(measured.estimatedSec, 625);
  assert.equal(measured.fit, "fits");
});

test("45 minutos, alternativa a 25 y caso imposible incluso con básicos", () => {
  const timing = { warmupSec: 180, warmupSetSec: 20, workSetSec: 30, stationChangeSec: 20, openRestSec: 60 };
  const enough = recommendPlan({ ...request, timing });
  assert.equal(enough.fit, "fits");
  assert.equal(enough.shorter, null);
  const reduced = withAnswers({ time: { state: "answered", value: { declaredMinutes: 25, changingRoomMinutes: 0 } } });
  const short = recommendPlan({ ...reduced, timing: { ...timing, openRestSec: 45 } });
  assert.equal(short.fit, "over");
  assert.equal(short.feasible, false);
  assert.ok(short.shorter);
  assert.ok(short.draft.days[0].slots.some(s => s.variant === "press_frances" || s.variant === "extension_triceps_polea"));
  assert.ok(short.shorter.days[0].slots.some(s => s.variant === "press_banca"));
  assert.ok(short.shorter.days[0].slots.length < short.draft.days[0].slots.length);
  assert.ok(short.unmet.some(s => s.includes("mover")));
  assert.equal(acceptDraft(short.draft, 0, at, { timing: { ...timing, openRestSec: 45 } }), null);
  const impossible = recommendPlan({ ...reduced, timing: { ...timing, warmupSec: 1800 } });
  assert.equal(impossible.shorter, null);
  const noMinutes = recommendPlan(withAnswers({
    time: { state: "answered", value: { declaredMinutes: 15, changingRoomMinutes: 15 } },
  }));
  assert.equal(noMinutes.fit, "over");
  assert.equal(noMinutes.usefulMinutes, 0);
  assert.equal(impossible.feasible, false);
  assert.ok(impossible.unmet.some(s => s.includes("Ni los básicos")));
  assert.equal(recommendPlan(withAnswers({ time: { state: "answered", value: { declaredMinutes: 1, changingRoomMinutes: 0 } },
    goals: { state: "answered", value: ["hypertrophy"] } })).fit, "over");
});

test("material, restricciones, disponibilidad y orden de la aproximación tras trabajo indirecto", () => {
  const conflict = recommendPlan(withAnswers({
    preferences: { state: "answered", value: ["press_banca"] },
    avoid: { state: "answered", value: ["press_banca"] },
    schedule: { state: "answered", value: { kind: "variable_shifts", sessionsPerWeek: 2 } },
  }));
  assert.ok(conflict.unmet.some(s => s.includes("Press de banca")));
  assert.ok(conflict.draft.days.every(d => d.slots.every(s => s.variant !== "press_banca")));
  assert.deepEqual(conflict.days.map(d => d.weekday), [null, null]);
  const free = recommendPlan(withAnswers({
    schedule: { state: "answered", value: { kind: "when_possible", sessionsPerWeek: null } },
    goals: { state: "answered", value: ["hypertrophy"] },
    priorities: { state: "answered", value: { variants: ["press_banca", "press_militar"], muscles: ["triceps"] } },
  }));
  assert.equal(free.days.length, 1);
  assert.equal(free.days[0].weekday, null);
  const rows = free.draft.days[0].slots;
  assert.equal(rows[0].kind, "warmup");
  assert.equal(rows.filter(s => s.kind === "warmup" && s.variant === "press_militar").length, 1);
  assert.equal(rows.filter(s => s.kind === "warmup" && s.variant === "extension_triceps_polea").length, 0);
  assert.ok(rows.findIndex(s => s.variant === "press_banca") < rows.findIndex(s => s.variant === "extension_triceps_polea"));
  assert.ok(!recommendPlan(withAnswers({ equipment: { state: "answered", value: [] } })).feasible);
  const consecutive = recommendPlan(withAnswers({
    schedule: { state: "answered", value: { kind: "fixed_days", weekdays: [1, 2, 4, 5] } },
  }));
  const [upper, lower] = consecutive.draft.days;
  assert.ok(upper.slots.some(s => s.variant === "press_banca"));
  assert.ok(lower.slots.some(s => s.variant === "sentadilla"));
  assert.ok(lower.slots.every(s => !upper.slots.some(row => row.variant === s.variant)));
});

test("progresión por serie solo con margen declarado y técnica, sin automatizar extremos ni diagnósticos", () => {
  const goal = { variant: "press_banca", loadMode: "total", reps: 6, rir: 2, goal: "strength", stepKg: 2.5 } as const;
  assert.equal(proposeLoad(ref, goal)?.weightKg, 62.5);
  assert.equal(proposeLoad(ref, { ...goal, rir: 0 }), null);
  assert.equal(proposeLoad(ref, { ...goal, loadMode: "per_side" }), null);
  assert.equal(proposeLoad(ref, { ...goal, reps: 1 }), null);
  assert.equal(proposeLoad(ref, { ...goal, stepKg: 0.1 }), null);
  assert.equal(proposeLoad({ ...ref, figures: { ...ref.figures, rir: null } }, goal), null);
  const version = acceptDraft(editDay(manualPlan("a"), editSlot(blankDay("d", "Día"), manual)), 0, at)!;
  const start = startSession({ sessionId: "s", startedAt: at, plan: version, dayId: "d" });
  const record = (reps: string, rir?: string) => registerSet(adjustPosition(start, "primera", { reps, ...(rir ? { rir } : {}) }),
    "primera", at, true).positions[0];
  const input = { previous: record("12", "2"), next: manual, level: "advanced", techniqueConfirmed: true, incrementKg: 2.5 } as const;
  assert.equal(proposeNextSet(input)?.values.weightKg, 62.5);
  assert.equal(proposeNextSet(input)?.values.reps, 8);
  assert.equal(proposeNextSet({ ...input, previous: record("7", "1") })?.values.weightKg, 57.5);
  assert.equal(proposeNextSet({ ...input, previous: record("12") }), null);
  assert.equal(proposeNextSet({ ...input, techniqueConfirmed: false }), null);
  assert.equal(proposeNextSet({ ...input, incrementKg: undefined }), null);
  assert.equal(proposeNextSet({ ...input, knownMaxKg: 65 }), null);
  assert.equal(manual.target.weightKg, 60);
  assert.deepEqual(reviewReasons({ sessions: [] }), []);
  assert.ok(reviewReasons({ elapsedWeeks: 4, fatigue: "general", techniqueConcern: true }).length >= 3);
  assert.ok(canGroupManually("advanced", [manual, { ...manual, slotId: "b" }], 15, 90));
  assert.ok(!canGroupManually("advanced", [manual, { ...manual, slotId: "b", unit: "seconds" }], 15, 90));
  assert.ok(!canGroupManually("advanced", [manual, { ...manual, slotId: "b" }], 15, 120));
  assert.ok(!canGroupManually("beginner", [manual, { ...manual, slotId: "b" }], 15, 90));
});
