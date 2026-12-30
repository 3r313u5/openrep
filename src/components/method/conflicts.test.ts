import assert from "node:assert/strict";
import { test } from "node:test";
import type { Interview, PlanVersion } from "../../lib/method/contracts.ts";
import { manualPlan } from "../../lib/method/plan.ts";
import { changedAnswers, importedConflict, isPlanConflict, revisitAnswers, sameBase } from "./conflicts.ts";
import { firstPlan } from "./model.ts";

test("Revisar la entrevista vuelve a la diferencia pertinente sin trasladar respuestas", () => {
  const account: Interview = { step: "equipment", answers: {
    level: { state: "answered", value: "beginner" },
    goals: { state: "answered", value: ["habit"] },
  } };
  const sent: Interview = { step: "goals", answers: { level: { state: "answered", value: "advanced" } } };
  assert.deepEqual(changedAnswers(account, sent), ["level", "goals"]);
  const reopened = revisitAnswers(account, sent);
  assert.equal(reopened.step, "level");
  assert.equal(reopened.answers, account.answers);
  const old: Interview = { step: "equipment", answers: {
    ...account.answers, priorities: { state: "answered", value: { muscles: ["biceps"], variants: [] } },
  } };
  assert.equal(revisitAnswers(account, old).step, "equipment");
  assert.equal(revisitAnswers({ step: "level", answers: {} }, old).step, "level");
});

test("Comparar conserva la distinción entre ausencia, omisión y respuesta invalidada", () => {
  const sent: Interview = { step: "schedule", answers: { references: { state: "skipped" } } };
  assert.deepEqual(changedAnswers(null, sent), ["references"]);
  assert.deepEqual(changedAnswers({ step: "schedule", answers: {
    references: { state: "invalidated", value: null },
  } }, sent), ["references"]);
  assert.deepEqual(changedAnswers(sent, sent), []);
});

test("Solo se revisa el contenido de un borrador de la misma rutina y versión", () => {
  const draft = manualPlan(firstPlan.manual, 0, null);
  const current: PlanVersion = { ...draft, plan: { planId: draft.planId, version: 1 },
    parentVersion: 0, acceptedAt: "2026-12-29T13:00:00Z" };
  assert(sameBase(draft, null));
  assert(!sameBase({ ...draft, planId: "otra" }, null));
  assert(!sameBase(draft, current));
  assert(sameBase({ ...draft, baseVersion: 1 }, current));
  assert(!sameBase({ ...draft, planId: "otra", baseVersion: 1 }, current));
});

test("Plan conserva separados los cierres, perfiles y operaciones sin confirmar", () => {
  const key = { rev: 2, opId: "op", resourceId: "self", state: "conflict", canRetry: false } as const;
  assert(isPlanConflict({ ...key, kind: "PUT /interview" }));
  assert(!isPlanConflict({ ...key, kind: "PUT /profile" }));
  assert(!isPlanConflict({ ...key, kind: "POST /closures" }));
  assert(!isPlanConflict({ ...key, kind: "POST /plans/{planId}/versions", state: "acknowledged" }));
  const imported = { ...key, kind: "PUT /interview", imported: true } as const;
  assert(!isPlanConflict(imported));
  assert(importedConflict(imported));
  assert(!importedConflict({ ...imported, state: "uncertain" }));
  assert(!importedConflict({ ...key, kind: "POST /closures" }));
});
