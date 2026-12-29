import assert from "node:assert/strict";
import { test } from "node:test";

import { parseCompletedSession } from "../live-session.ts";
import type { PlanSlot, PlanVersion, SessionClosure, SessionRead, StrengthReference } from "./contracts.ts";
import { applyCorrection, effectiveSession, latestSessions, projectV1 } from "./history.ts";
import { REFERENCE_CASES as rc } from "./reference-cases.fixtures.ts";
import { applyPlanReview, buildPlanReview } from "./review.ts";
import { usefulMinutes } from "./plan.ts";
import {
  actualMap, estimateReference, exerciseHistory, habit, muscleMap, offerRirPractice, plannedMap, sessionTimes,
  sessionTotals, trainingWindows, volumeDisplay,
} from "./metrics.ts";
import {
  addPosition, adjustPosition, answerRir, closeSession, elapsedSeconds, extendRest, finishRest, nextAction,
  postponePosition, previewSet, proposePosition, registerSet, restSeconds, reviewClosure, setPositionState,
  startSession, substitutePosition, undoSet,
} from "./session.ts";
import { EXERCISES } from "../training-exercises.ts";
import { validateOperationData } from "./validation.ts";

function completed(closure: SessionClosure) {
  const read = effectiveSession({ provenance: "method", sessionId: closure.start.sessionId, rev: 1, closure });
  assert.equal(read.state, "completed");
  return read;
}

const partial = rc.partialClosure.input;
const sessionId = partial.start.sessionId;

test("RC-04 · presupuesto de la rutina", () => {
  const budget = structuredClone(rc.usefulTime.input);
  assert.equal(usefulMinutes(budget), rc.usefulTime.expected.usefulMinutes);
  assert.deepEqual(budget, rc.usefulTime.input);
  assert.equal(usefulMinutes({ ...budget, changingRoomMinutes: null }), null);
});

test("RC-05 a RC-10 y RC-19 · validar y proyectar solo lo representable en v1", () => {
  for (const c of [rc.partialClosure, rc.confirmedPending, rc.differentReps, rc.timedPlanks, rc.emptyClosure, rc.zeroKgStaysZero]) {
    const original = structuredClone(c.input);
    assert.ok(validateOperationData("POST /closures", c.input), c.id);
    const projection = projectV1(c.input);
    assert.equal(projection?.sets.length ?? 0, c.expected.v1Rows);
    if (projection) assert.ok(parseCompletedSession(projection).ok);
    assert.deepEqual(c.input, original);
  }
  assert.equal(projectV1(partial)?.plan[0].target.sets, 4);
});

test("RC-06 · la corrección por posición y ambas revisiones conserva el hecho y la hora", () => {
  const { correction, baseRev, closure } = rc.correction.input;
  const before = completed(closure);
  const updated = applyCorrection(before, baseRev, correction);
  assert.ok(updated?.state === "completed");
  const after = updated.data.closure.positions[0].done;
  assert.equal(after?.weightKg, 62.5);
  assert.equal(after?.rev, rc.correction.expected.setRev);
  assert.equal(after?.completedAt, rc.correction.expected.completedAt);
  assert.equal(updated.rev, rc.correction.expected.sessionRev);
  assert.equal(habit([before, updated]).count, Number(rc.correction.expected.countsHabitDay));
  assert.equal(projectV1(updated.data.closure)?.sets.length, rc.correction.expected.v1Rows);
  assert.equal(before.data.closure.positions[0].done?.weightKg, rc.correction.expected.previousWeightKg);
  assert.equal(applyCorrection(updated, 1, correction), null);
  assert.equal(applyCorrection(updated, 2, correction), null);
  assert.equal(applyCorrection(before, 1, { ...correction, changes: { seconds: 15 } }), null);
  assert.deepEqual(effectiveSession({ sessionId, provenance: "method", rev: 2, closure, corrections: [correction] }), updated);
});

test("T-INC y T-LIB · no degradar registros nuevos ni duplicar proyecciones y preservar el índice heredado", () => {
  const v1 = { ...projectV1(partial)!, status: "completed" as const };
  const method = { sessionId, rev: 1, provenance: "method", v1 } as const;
  assert.equal(effectiveSession(method).state, "incomplete");
  assert.equal(effectiveSession({ ...method, closure: partial, v1: null }).state, "incomplete");
  assert.equal(effectiveSession({ ...method, closure: partial, rev: 2 }).state, "incomplete");
  assert.equal(effectiveSession({ ...method, closure: partial, v1: { ...v1, sets: [{ ...v1.sets[0], reps: 2 }] } }).state, "incomplete");
  const read = effectiveSession({ ...method, closure: partial });
  assert.equal(read.state, "completed");
  const legacy = effectiveSession({ ...method, provenance: "legacy" });
  assert.equal(legacy.state, "completed");
  const [row] = legacy.data.closure.positions;
  assert.deepEqual([row.positionId, row.done?.v1Index, row.loadMode, row.target], ["v1:0", 0, "unknown", null]);
  assert.deepEqual(latestSessions([legacy, read, legacy]), [read]);
  assert.equal(latestSessions([effectiveSession(method), legacy])[0].state, "incomplete");
  const corrected = effectiveSession({ ...method, rev: 2, provenance: "legacy", legacyModes: ["total"],
    corrections: [{ ...rc.correction.input.correction, positionId: "v1:0" }] });
  assert.ok(corrected.state === "completed");
  assert.equal(corrected.data.closure.positions[0].loadMode, "total");
  assert.equal(corrected.data.closure.positions[0].done?.weightKg, 62.5);
  assert.equal(v1.sets[0].weightKg, 60);
});

test("RC-17 · acuse 1, baja 3 y lectura tardía 2, sin retroceso ni datos incompletos", () => {
  const { voidedLater, incompleteDetail } = rc.revisionNeverGoesBack.expected;
  const pointer = voidedLater.lookup.current!;
  const tombstone = effectiveSession({ sessionId, rev: 3, voided: true, provenance: "method", v1: null, closure: null });
  assert.deepEqual(tombstone, voidedLater.steps[1].read);
  assert.deepEqual(latestSessions([{ ...tombstone, rev: 2 }, tombstone]), [tombstone]);
  const reads: SessionRead[] = [completed(partial), voidedLater.steps[0].read];
  assert.deepEqual(latestSessions(reads, [pointer]), [voidedLater.steps[1].read]);
  assert.deepEqual(latestSessions([voidedLater.steps[1].read, ...reads]), [voidedLater.steps[1].read]);
  assert.equal(latestSessions(reads, [{ ...pointer, state: "completed" }])[0].state, "incomplete");
  assert.equal(latestSessions([incompleteDetail.steps[0].read])[0].data, null);
  assert.deepEqual(latestSessions(incompleteDetail.steps.map(s => s.read)), [completed(partial)]);
});

test("RC-20 · versiones, cinco escenarios y dos decisiones independientes por destino", () => {
  const { input, expected } = rc.draftReview;
  const { base, draft, draftRev, proposalId, profile } = input;
  const selected = (accepted: readonly string[], storedRev = draftRev, proposed = draft) => {
    const review = buildPlanReview(base, proposed, draftRev, proposalId);
    const { changes, ...identity } = review.proposal;
    assert.deepEqual(identity, expected.proposal);
    assert.equal(changes.length, proposed.timeBudget ? 3 : 2);
    const decisions = changes.map(({ changeId, dependsOn }) => {
      assert.deepEqual(dependsOn, []);
      const c = review.changes[changeId];
      const topic = c.kind === "time" ? "time" : c.kind === "slots" && c.after[0].slotId === "s2" ? "row" : "arms";
      return { changeId, decision: accepted.includes(topic) ? "accepted" as const : "rejected" as const };
    });
    return applyPlanReview(base, proposed, storedRev, review, { proposalId, base: base.plan, decisions }, partial.closedAt);
  };
  for (const scenario of [expected.acceptTwo, expected.acceptAll, expected.rejectAll, expected.draftChangedElsewhere]) {
    const result = selected(scenario.accepted, scenario.draftRevNow);
    assert.equal(result === null, scenario === expected.draftChangedElsewhere);
    assert.equal(result?.version?.plan.version ?? null, scenario.newVersion);
    assert.deepEqual((result?.version ?? base).timeBudget, scenario.timeBudget);
    assert.equal(usefulMinutes((result?.version ?? base).timeBudget!), scenario.usefulMinutes);
    assert.deepEqual((result?.version ?? base).days, scenario.days);
  }
  for (const without of input.draftsWithoutTime) {
    const next = selected(["arms", "row"], draftRev, without)?.version;
    assert.deepEqual(next?.timeBudget, expected.withoutOwnTime.outcome.timeBudget);
    assert.deepEqual(next?.days, expected.withoutOwnTime.outcome.days);
    assert.equal(next?.plan.version, expected.withoutOwnTime.outcome.newVersion);
    assert.equal(usefulMinutes(next!.timeBudget!), expected.withoutOwnTime.outcome.usefulMinutes);
  }
  const arms = selected(["arms"])!.version!;
  const row = selected(["row"])!.version!;
  assert.equal(arms.days[0].slots.length, 4);
  assert.deepEqual(arms.days[0].slots[1], base.days[0].slots[1]);
  assert.equal(row.days[0].slots.length, 3);
  assert.deepEqual(row.days[0].slots[1], draft.days[0].slots[1]);
  assert.deepEqual([arms.timeBudget, row.timeBudget], [base.timeBudget, base.timeBudget]);
  assert.deepEqual(profile, expected.profile);
  const reversed = { ...draft, days: draft.days.map(d => ({ ...d, slots: [...d.slots].reverse() })) };
  assert.deepEqual(buildPlanReview(base, reversed, draftRev, proposalId), buildPlanReview(base, draft, draftRev, proposalId));
});

const startedAt = partial.start.startedAt;
const at = (seconds: number) => new Date(Date.parse(startedAt) + seconds * 1000).toISOString();
const slots: PlanSlot[] = partial.positions.map(p => ({
  slotId: p.positionId, ordinal: p.ordinal, kind: p.kind, variant: p.variant, unit: p.unit, loadMode: p.loadMode, target: p.target!,
}));
const version: PlanVersion = { ...rc.draftReview.input.base, days: [{ dayId: "a", name: "Torso", slots }] };
const routine = (plan = version) => startSession({ sessionId, startedAt, plan, dayId: "a", occurrenceId: "cita" });
const free = () => startSession({ sessionId, startedAt });

test("RC-05 a 10, RC-19 · totales efectivos, cobertura y hábito del catálogo congelado", () => {
  for (const c of [rc.partialClosure, rc.confirmedPending, rc.differentReps, rc.timedPlanks, rc.emptyClosure, rc.zeroKgStaysZero]) {
    const read = completed(c.input);
    assert.deepEqual(sessionTotals(read.data), c.expected.totals, c.id);
    assert.equal(habit([read, read]).count, Number(c.expected.countsHabitDay));
  }
  const corrected = applyCorrection(completed(partial), 1, rc.correction.input.correction);
  assert.ok(corrected?.state === "completed");
  assert.deepEqual(sessionTotals(corrected.data), rc.correction.expected.totals);
  assert.equal(actualMap([completed(partial), corrected]).physicalSets, 1);
});

test("T-03, T-04 · registrar, guardar solo lo hecho, confirmar nueve, variar repeticiones o registrar una a una", () => {
  const draft = routine();
  const first = registerSet(draft, "p1", at(5), false);
  const review = reviewClosure(first);
  assert.equal(review.done.length, 1);
  assert.equal(review.pending.length, 9);
  const justOne = completed(closeSession(first, { closedAt: at(10) }));
  assert.deepEqual(sessionTotals(justOne.data), rc.partialClosure.expected.totals);
  const confirmed = completed(closeSession(first, { closedAt: at(50), confirm: review.pending.map(p => p.positionId) }));
  assert.deepEqual(sessionTotals(confirmed.data), rc.confirmedPending.expected.totals);
  assert.deepEqual(sessionTimes(confirmed.data), { totalSec: 50, includesBulk: true, intervalsSec: [] });
  assert.equal(confirmed.data.closure.positions[1].done?.source, "plan");
  const quick = closeSession(draft, { closedAt: at(50), confirm: draft.positions.map(p => p.positionId) });
  assert.deepEqual(sessionTotals(completed(quick).data), rc.confirmedPending.expected.totals);
  assert.deepEqual(quick.positions.map(p => p.variant), slots.map(p => p.variant));
  let individual = draft;
  for (const p of draft.positions) individual = registerSet(individual, p.positionId, at(p.ordinal * 30), false);
  assert.deepEqual(sessionTotals(completed(closeSession(individual, { closedAt: at(350) })).data), rc.confirmedPending.expected.totals);
  let varied = registerSet(adjustPosition(first, "p3", { reps: "9" }), "p3", at(12), false);
  varied = registerSet(adjustPosition(varied, "p4", { reps: "8" }), "p4", at(14), false);
  const real = closeSession(varied, { closedAt: at(50), confirm: reviewClosure(varied).pending.map(p => p.positionId) });
  assert.deepEqual(sessionTotals(completed(real).data), rc.differentReps.expected.totals);
  assert.equal(first.positions[0].done?.v1Index, null);
  assert.equal(nextAction(individual, "p10").action, "review");
});

test("T-SES · navegar con texto incompleto, deshacer por ID, descanso y control de avance", () => {
  const edited = adjustPosition(routine(), "p1", { weightKg: "62,5", reps: "8" });
  const first = registerSet(edited, "p1", at(15), false);
  const second = adjustPosition(first, "p2", { weightKg: "62," });
  const restored = undoSet(structuredClone(second), "p1");
  assert.equal(restored.positions[1].adjustment?.weightKg, "62,");
  assert.equal(restored.positions[0].adjustment?.weightKg, "62,5");
  assert.equal(restored.positions[0].adjustment?.reps, "8");
  assert.throws(() => registerSet(second, "p2", at(30), false));
  assert.throws(() => closeSession(second, { closedAt: at(50) }));
  assert.throws(() => closeSession(second, { closedAt: at(50), excludeEdits: ["p2"], confirm: ["p2"] }));
  assert.equal(closeSession(second, { closedAt: at(50), excludeEdits: ["p2"] }).positions[1].done, null);
  assert.equal(restSeconds(second, at(30)), 75);
  assert.equal(restSeconds(extendRest(second, at(30)), at(30)), 90);
  assert.equal(restSeconds(second, at(110)), 0);
  assert.deepEqual(finishRest(second).positions, second.positions);
  assert.equal(elapsedSeconds(first, "p1", at(60)), 45);
  const next = registerSet(first, "p2", at(16), false);
  assert.equal(reviewClosure(next).done.length, 2);
  assert.throws(() => registerSet(next, "p2", at(20), false));
  assert.equal(nextAction(registerSet(registerSet(next, "p3", at(20), false), "p4", at(25), false), "p4").action, "next");
});

test("RC-12 · una omitida no se rellena. Posponer, quitar, recuperar, sustituir y añadir no renumeran", () => {
  const { input, expected } = rc.skippedStaysSkipped;
  const draft = { ...routine(), start: { ...routine().start, plannedAtStart: ["p1", "p2", "p3"] }, positions: input.positions };
  const skipped = closeSession(draft, { closedAt: at(600), confirm: ["p3"] });
  assert.deepEqual(skipped.positions.map(p => p.ordinal), expected.ordinals);
  assert.deepEqual(skipped.positions.map(p => p.state), expected.states);
  assert.deepEqual(sessionTotals(completed(skipped).data).compliance, expected.compliance);
  assert.throws(() => closeSession(draft, { closedAt: at(600), confirm: ["p2"] }));
  let result = setPositionState(routine(), "p2", "skipped");
  result = setPositionState(setPositionState(result, "p3", "removed"), "p3", "pending");
  result = postponePosition(result, "p1");
  assert.equal(result.positions.at(-1)?.ordinal, 1);
  result = substitutePosition(result, "p3", { variant: "press_pecho_maquina", unit: "reps", loadMode: "total", target: slots[0].target });
  result = registerSet(result, "p3", at(10), false);
  assert.throws(() => substitutePosition(result, "p3", { ...slots[0] }));
  result = addPosition(result, { ...slots[0], slotId: "extra" });
  result = proposePosition(result, "extra", { weightKg: 55, reps: 12, rir: null, seconds: null });
  const closure = closeSession(result, { closedAt: at(20), confirm: ["extra"] });
  const totals = sessionTotals(completed(closure).data);
  assert.deepEqual(totals, { ...rc.partialClosure.expected.totals, workSets: 2, extras: 1, tonnageCoverage: { counted: 2, of: 2 }, tonnageKg: 1260 });
  assert.equal(closure.positions.find(p => p.positionId === "p3")!.plannedVariant, "press_banca");
  assert.equal(closure.positions.find(p => p.positionId === "p3")!.variant, "press_pecho_maquina");
  assert.equal(closure.positions.at(-1)?.ordinal, 11);
});

test("T-LIB, T-ISO · dos planchas, aproximación, carga por lado, desconocido y cero explícito", () => {
  const plank: PlanSlot = { ...slots[0], slotId: "iso1", variant: "plancha", unit: "seconds", loadMode: "bodyweight",
    target: { weightKg: null, reps: null, seconds: 30, restSec: null, rir: null } };
  let draft = addPosition(addPosition(free(), plank), { ...plank, slotId: "iso2" });
  draft = registerSet(registerSet(draft, "iso1", at(30), false), "iso2", at(90), false);
  const timed = closeSession(draft, { closedAt: at(120) });
  assert.equal(projectV1(timed), null);
  assert.deepEqual(sessionTotals(completed(timed).data), { ...rc.timedPlanks.expected.totals, compliance: null, extras: 2 });
  const wrong = adjustPosition(addPosition(free(), plank), "iso1", { seconds: "3601" });
  assert.throws(() => registerSet(wrong, "iso1", at(1), false));
  let mixed = addPosition(draft, { ...slots[0], slotId: "warm", kind: "warmup" });
  mixed = addPosition(mixed, { ...slots[0], slotId: "side", loadMode: "per_side" });
  mixed = addPosition(mixed, { ...slots[0], slotId: "zero", target: { ...slots[0].target, weightKg: 0 } });
  mixed = addPosition(mixed, { ...slots[0], slotId: "missing", target: { ...slots[0].target, weightKg: null } });
  const closure = closeSession(mixed, { closedAt: at(600), confirm: ["warm", "side", "zero", "missing"] });
  assert.deepEqual(sessionTotals(completed(closure).data), {
    workSets: 5, tonnageKg: 0, tonnageCoverage: { counted: 1, of: 5 }, workSeconds: 60, compliance: null, extras: 5,
  });
  assert.equal(projectV1(closure)?.sets.length, 3);
  assert.equal(actualMap([completed(closure)]).physicalSets, 5);
  assert.equal(exerciseHistory([completed(closure)]).flatMap(g => g.series).length, 5);
});

test("T-LIM · 15 ejercicios incluida sustitución, 20 series, sin convertir registrar en deshacer", () => {
  let draft = free();
  for (const [i, exercise] of EXERCISES.slice(0, 15).entries()) {
    draft = addPosition(draft, { ...slots[0], slotId: String(i), variant: exercise.id });
  }
  assert.throws(() => addPosition(draft, { ...slots[0], slotId: "16", variant: EXERCISES[15].id }));
  const mapped = routine({ ...version, days: [{ dayId: "a", name: "B", slots: EXERCISES.slice(0, 14).map((e, i) => ({
    ...slots[0], variant: e.id, ordinal: i + 1, slotId: String(i),
  })) }] });
  const fifteenth = substitutePosition(mapped, "0", { variant: EXERCISES[14].id, unit: "reps", loadMode: "total", target: slots[0].target });
  assert.throws(() => substitutePosition(fifteenth, "1", { variant: EXERCISES[15].id, unit: "reps", loadMode: "total", target: slots[0].target }));
  let twenty = free();
  for (let i = 1; i <= 20; i++) {
    twenty = addPosition(twenty, { ...slots[0], slotId: String(i) });
    twenty = registerSet(twenty, String(i), at(i), false);
  }
  assert.equal(reviewClosure(twenty).done.length, 20);
  assert.throws(() => addPosition(twenty, { ...slots[0], slotId: "21" }));
  assert.equal(reviewClosure(undoSet(twenty, "20")).done.length, 19);
});

test("T-RIR, RC-01, RC-11, RC-15 · el objetivo y la percepción no suplen al RIR visible", () => {
  const ref = rc.estimatedMax.input;
  const tested: StrengthReference = { ...ref, kind: "tested_max", referenceId: "probado",
    figures: { ...ref.figures, weightKg: 77.5, reps: 1, rir: null } };
  const draft = addPosition(free(), { ...slots[0], target: { ...slots[0].target, ...ref.figures } });
  assert.equal(estimateReference(ref)?.valueKg, 80);
  const [history] = exerciseHistory([], [ref, tested]);
  assert.equal(history.series.length, 0);
  assert.equal(history.testedMax?.figures.weightKg, 77.5);
  assert.deepEqual(history.bestEstimate?.from, { kind: "reference", referenceId: ref.referenceId });
  assert.equal(previewSet(draft.positions[0], true).rir, null);
  for (const [i, source] of rc.bulkTargetRir.input.entries()) {
    const visible = source.rirSource === "visible";
    const logged = visible ? registerSet(adjustPosition(draft, "p1", { rir: "2" }), "p1", at(5), true) : draft;
    const c = closeSession(logged, { closedAt: at(10), confirm: visible ? [] : ["p1"] });
    const [group] = exerciseHistory([completed(c)]);
    assert.equal(group.bestEstimate?.valueKg ?? null, rc.bulkTargetRir.expected[i].oneRepMaxKg);
    assert.equal(group.series[0].done.rirSource, source.rirSource);
    assert.equal(group.lastMark !== null, visible);
    assert.equal(!!group.bestEstimate, rc.bulkTargetRir.expected[i].feedsEstimate);
  }
  for (const sample of rc.rirAbsentIsNotZero.expected) {
    const edited = sample.confirmedRir === null ? draft : adjustPosition(draft, "p1", { rir: String(sample.confirmedRir) });
    let logged = registerSet(edited, "p1", at(10), true);
    if (sample.perceived) logged = answerRir(logged, "p1", sample.perceived);
    const c = closeSession(logged, { closedAt: at(600) });
    assert.equal(c.positions[0].done?.rir, sample.confirmedRir);
    assert.deepEqual(c.positions[0].perceived, sample.perceived);
    assert.equal(exerciseHistory([completed(c)])[0].bestEstimate?.valueKg ?? null, sample.oneRepMaxKg);
  }
});

test("T-HAB, T-CERO, T-05 · fecha local, medianoche, año, dos cierres y día 24 solo al confirmar", () => {
  const empty = (id: string, start: string, startZone?: string) => {
    const draft = startSession({ sessionId: id, startedAt: start, startZone });
    return completed(closeSession(draft, { closedAt: new Date(Date.parse(start) + 3600000).toISOString(), confirmEmpty: true }));
  };
  assert.throws(() => closeSession(free(), { closedAt: at(1) }));
  const withPlan = completed(closeSession(routine(), { closedAt: at(1), confirmEmpty: true }));
  assert.deepEqual(sessionTotals(withPlan.data), rc.emptyClosure.expected.totals);
  assert.deepEqual(exerciseHistory([withPlan]), []);
  const a = empty("a", "2026-12-31T22:40:00Z");
  const b = empty("b", "2026-12-31T09:00:00Z");
  const voided = (sessionId: string): SessionRead => ({ sessionId, rev: 2, state: "voided", data: null });
  assert.deepEqual(habit([a, b, b, voided("a")]), { dates: ["2026-12-31"], count: 1 });
  assert.deepEqual(habit([a, b, voided("a"), voided("b")]), { dates: [], count: 0 });
  assert.equal(sessionTotals(a.data).compliance, null);
  assert.equal(empty("c", "2026-12-31T23:40:00Z").data.closure.start.habitDate, "2027-01-01");
  assert.equal(empty("d", "2026-12-31T23:40:00Z", "America/New_York").data.closure.start.habitDate, "2026-12-31");
  const repeatedHour = [empty("e", "2026-10-25T00:30:00Z"), empty("f", "2026-10-25T01:30:00Z")];
  assert.equal(habit(repeatedHour).count, 1);
  const before = Array.from({ length: 23 }, (_, i) => empty("old" + i, new Date(Date.UTC(2026, 10, i + 1)).toISOString()));
  assert.ok(offerRirPractice(before, a, false));
  assert.ok(!offerRirPractice(before, a, true));
  assert.ok(!offerRirPractice([...before, a], b, false));
  assert.ok(!offerRirPractice(before, voided("a"), false));
  assert.equal(habit(before).count, 23);
});

test("T-REG · trabajo indirecto, cada factor y la ausencia de clasificación", () => {
  for (const c of rc.pressContributions.expected) {
    const variants = Array.from({ length: c.physicalSets }, (_, i) => i < 4 ? "press_banca" as const : "extension_triceps_polea" as const);
    const map = muscleMap(variants);
    assert.equal(map.physicalSets, c.physicalSets);
    assert.equal(map.twelfths.pectoral, c.twelfths.pectoral);
    assert.equal(map.twelfths.triceps, c.twelfths.triceps);
  }
  assert.deepEqual(plannedMap(version.days), actualMap([completed(rc.confirmedPending.input)]));
  const map = muscleMap(["press_banca", "press_banca", "press_banca"], {
    press_banca: { pectoral: 12, triceps: 8, deltoides: 6, biceps: 3, abs: 0 },
  });
  assert.deepEqual([map.twelfths.pectoral, map.twelfths.triceps, map.twelfths.deltoides,
    map.twelfths.biceps, map.twelfths.abs, map.twelfths.lumbares], [36, 24, 18, 9, 0, null]);
  assert.equal(map.byVariant.press_banca?.twelfths.triceps, 24);
  assert.notEqual(volumeDisplay(5 * 12).intensity, volumeDisplay(16 * 12).intensity);
});

test("domingo y lunes se separan de los siete días y de las horas reales entre estímulos", () => {
  const workout = (id: string, date: string) => {
    const start = date + "T18:00:00Z";
    let draft = startSession({ sessionId: id, startedAt: start, plan: version, dayId: "a" });
    for (const slot of slots.slice(0, 4)) draft = registerSet(draft, slot.slotId, start, false);
    return completed(closeSession(draft, { closedAt: date + "T19:00:00Z" }));
  };
  const windows = trainingWindows([workout("s", "2026-12-06"), workout("m", "2026-12-08")], "2026-12-08");
  assert.equal(windows.agenda.monday, "2026-12-07");
  assert.equal(windows.agenda.physicalSets, 4);
  assert.equal(windows.lastSeven.physicalSets, 8);
  assert.equal(windows.frequency.triceps?.[1].hoursSincePrevious, 48);
  assert.equal(windows.frequency.biceps, undefined);
});

test("lecturas de RC-16 y RC-18 · conciliar B antes de A, la baja prevalece sobre un detalle tardío", () => {
  const { input, expected } = rc.pendingsOutOfOrder;
  const active = structuredClone(input.active);
  const rest = restSeconds(active, at(360));
  const [b, a] = expected.steps;
  const first = latestSessions([b.read], [b.lookup.current!]);
  assert.equal(actualMap(first).physicalSets, 1);
  const second = latestSessions([...first, a.read, b.read], [a.lookup.current!]);
  assert.deepEqual(habit(second).dates, expected.habitDates);
  assert.deepEqual(second.filter(s => s.state === "completed").map(s => s.sessionId), expected.countedSessions);
  const late = rc.readableNotEnabled.expected.lateResponse.find(s => s.event === "read")!.read!;
  assert.equal(actualMap(latestSessions([...second, late])).physicalSets, 1);
  assert.deepEqual(active, input.active);
  assert.equal(restSeconds(active, at(360)), rest);
  assert.equal(reviewClosure(active).edited[0].adjustment?.weightKg, "62,");
});
