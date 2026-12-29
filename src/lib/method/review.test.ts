import assert from "node:assert/strict";
import { test } from "node:test";

import { CATALOG_VERSION } from "./contracts.ts";
import type { PlanDraft, PlanSlot, PlanVersion, ProposalDecisions } from "./contracts.ts";
import { RULES_VERSION } from "./rules.ts";
import { applyPlanReview, buildPlanReview } from "./review.ts";

const at = "2026-12-29T11:00:00Z";
const row: PlanSlot = {
  slotId: "remo", ordinal: 1, kind: "work", variant: "remo_con_barra", unit: "reps", loadMode: "total",
  target: { reps: 8, weightKg: 40, rir: 2, seconds: null, restSec: 90 },
};
const arms: PlanSlot = { ...row, slotId: "brazo", ordinal: 2, variant: "curl_barra", target: { ...row.target, weightKg: 10 } };
const day = { dayId: "a", name: "Día A", slots: [row] };
const content = {
  origin: "manual", rulesVersion: RULES_VERSION, catalogVersion: CATALOG_VERSION, profileRev: null, reasons: [],
} as const;
const base: PlanVersion = {
  ...content, plan: { planId: "plan", version: 1 }, parentVersion: 0, acceptedAt: at, days: [day],
  timeBudget: { declaredMinutes: 60, changingRoomMinutes: 15 },
};
const draft: PlanDraft = {
  ...content, planId: "plan", baseVersion: 1, timeBudget: { declaredMinutes: 40, changingRoomMinutes: 15 },
  days: [{ ...day, slots: [{ ...row, variant: "remo_en_polea" }, arms] }],
};

const review = buildPlanReview(base, draft, 7, "propuesta");
const choices: ProposalDecisions = {
  proposalId: "propuesta", base: base.plan,
  decisions: Object.values(review.changes).reverse().map(c => ({ changeId: c.changeId, decision: c.kind === "time" ? "rejected" : "accepted" })),
};

test("T-06 · aceptar brazos y remo, mantener 60 minutos y el original", () => {
  const prior = structuredClone(base);
  const result = applyPlanReview(base, draft, 7, review, choices, at);
  assert.ok(result?.version);
  assert.equal(result.version.plan.version, 2);
  assert.equal(result.version.parentVersion, 1);
  assert.deepEqual(result.version.days, draft.days);
  assert.deepEqual(result.version.timeBudget, base.timeBudget);
  assert.equal(result.proposal.changes.find(c => c.changeId === "time")?.decision, "rejected");
  assert.deepEqual(prior, base);
  assert.equal(review.proposal.changes.length, 3);
  assert.ok(review.proposal.changes.every(c => c.decision === "pending"));
  const rejected = choices.decisions.map(c => ({ ...c, decision: "rejected" as const }));
  assert.equal(applyPlanReview(base, draft, 7, review, { ...choices, decisions: rejected }, at)?.version, null);
  const noTime = buildPlanReview(base, { ...draft, timeBudget: null }, 7, "otra");
  assert.equal(noTime.changes.time, undefined);
});

test("T-06 · un borrador concurrente, versión antigua, parte manipulada o desconocida no se aplican", () => {
  assert.equal(applyPlanReview(base, draft, 8, review, choices, at), null);
  assert.equal(applyPlanReview({ ...base, plan: { ...base.plan, version: 2 } }, draft, 7, review, choices, at), null);
  assert.equal(applyPlanReview(base, { ...draft, days: [] }, 7, review, choices, at), null);
  const tampered = structuredClone(review);
  tampered.changes.time.summary = "Otra cosa";
  assert.equal(applyPlanReview(base, draft, 7, tampered, choices, at), null);
  assert.equal(applyPlanReview(base, draft, 7, review, { ...choices, decisions: [{ changeId: "falso", decision: "accepted" }] }, at), null);
});

test("el orden se decide por IDs con dependencias explícitas", () => {
  const original = { ...base, days: [{ ...day, slots: [row, arms] }] };
  const modified = { ...draft, days: [{ ...day, slots: [
    { ...arms, ordinal: 1 }, { ...row, ordinal: 2 }, { ...arms, ordinal: 3, slotId: "extra" },
  ] }] };
  const next = buildPlanReview(original, modified, 8, "propuesta");
  const order = Object.values(next.changes).find(c => c.kind === "order")!;
  assert.equal(order.dependsOn.length, 1);
  const onlyOrder = { ...choices, decisions: [{ changeId: order.changeId, decision: "accepted" as const }] };
  assert.equal(applyPlanReview(original, modified, 8, next, onlyOrder, at), null);
  const all = { ...choices, decisions: next.proposal.changes.map(c => ({ changeId: c.changeId, decision: "accepted" as const })) };
  const result = applyPlanReview(original, modified, 8, next, all, at);
  assert.deepEqual(result?.version?.days[0].slots.map(s => s.slotId), ["brazo", "remo", "extra"]);
});
