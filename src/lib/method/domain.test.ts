import assert from "node:assert/strict";
import { test } from "node:test";

import { parseCompletedSession } from "../live-session.ts";
import type { SessionClosure, SessionRead } from "./contracts.ts";
import { applyCorrection, effectiveSession, latestSessions, projectV1 } from "./history.ts";
import { REFERENCE_CASES as rc } from "./reference-cases.test.ts";
import { applyPlanReview, buildPlanReview } from "./review.ts";
import { validateOperationData } from "./validation.ts";

function completed(closure: SessionClosure) {
  const read = effectiveSession({ provenance: "method", sessionId: closure.start.sessionId, rev: 1, closure });
  assert.equal(read.state, "completed");
  return read;
}

const partial = rc.partialClosure.input;
const sessionId = partial.start.sessionId;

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
    assert.deepEqual((result?.version ?? base).days, scenario.days);
  }
  for (const without of input.draftsWithoutTime) {
    const next = selected(["arms", "row"], draftRev, without)?.version;
    assert.deepEqual(next?.timeBudget, expected.withoutOwnTime.outcome.timeBudget);
    assert.deepEqual(next?.days, draft.days);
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
