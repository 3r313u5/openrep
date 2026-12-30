import assert from "node:assert/strict";
import { test } from "node:test";
import type { Interview, PlanVersion } from "../../lib/method/contracts.ts";
import { manualPlan } from "../../lib/method/plan.ts";
import { attemptTitle, changedAnswers, importedConflict, isPlanConflict, manualCopy, revisitAnswers, sameBase,
  withCurrentProfile } from "./conflicts.ts";
import { firstPlan } from "./model.ts";

test("La actualización solo vincula el perfil. Elegir manual conserva posiciones y deja atrás los motivos", () => {
  const draft = { ...manualPlan("p", 1, null), origin: "method", profileRev: 1,
    reasons: ["level.beginnerWithoutRir"], timeBudget: { declaredMinutes: 60, changingRoomMinutes: 15 },
    days: [{ dayId: "a", weekday: null, name: "Día 1", slots: [
      { slotId: "militar-5", ordinal: 5, variant: "press_militar", kind: "work", unit: "reps", loadMode: "total",
        target: { weightKg: 17.5, reps: 7, restSec: 75, seconds: null, rir: null } },
    ] }] } as const;
  const next = withCurrentProfile(draft, 2);
  assert.deepEqual(next, { ...draft, profileRev: 2 });
  assert.equal(draft.profileRev, 1);
  assert.deepEqual(manualCopy(draft), { ...manualPlan("p", 1, null), days: draft.days, timeBudget: draft.timeBudget });
  assert.throws(() => withCurrentProfile(manualCopy(draft), 2));
  assert.throws(() => withCurrentProfile(draft, 0));
  assert.throws(() => withCurrentProfile(next, 1));
});

test("La referencia se conserva al volver y distingue dos propuestas incluso si coincide su código corto", () => {
  const first = { opId: "intento-Aa", rev: 2, state: "conflict", resourceId: "p", canRetry: false,
    kind: "POST /plans/{planId}/proposals" } as const;
  const second = { ...first, opId: "intento-BB" };
  const other = { ...first, opId: "otro-intento" };
  const title = attemptTitle(first, [first, other]);
  assert.equal(title, attemptTitle(first, [first]));
  assert(!title.includes(first.opId));
  assert.notEqual(attemptTitle(first, [first, second]), attemptTitle(second, [second, first]));
  assert.equal(attemptTitle(first, [first, second]), attemptTitle(first, [second, first]));
  assert.equal(attemptTitle(second, [second]), attemptTitle(second, [first, second]));
  const a = { ...first, opId: "pendiente-6aq" };
  const b = { ...first, opId: "pendiente-6c7" };
  assert.equal(attemptTitle(a, [a]), attemptTitle(b, [b]));
  assert.notEqual(attemptTitle(a, [a, b]), attemptTitle(b, [a, b]));
  assert.equal(attemptTitle(b, [a, b]), attemptTitle(b, [b, a]));
});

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
