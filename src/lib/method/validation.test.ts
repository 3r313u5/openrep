import assert from "node:assert/strict";
import { test } from "node:test";

import { CATALOG_VERSION, OPERATION_KINDS } from "./contracts.ts";
import type { OperationData, OperationKind, SessionClosure } from "./contracts.ts";
import { RULES_VERSION } from "./rules.ts";
import { validateOperationData, validateSessionRead } from "./validation.ts";

const figures = { weightKg: 60, reps: 10, seconds: null, rir: null };
const slot = {
  slotId: "s1", ordinal: 1, kind: "work", variant: "press_banca", unit: "reps",
  loadMode: "total", target: { ...figures, restSec: 90 },
} as const;
const day = { dayId: "d", name: "Día A", slots: [slot] };
const base = { planId: "rutina", version: 1 };
const start = {
  sessionId: "2b778304-2aaa-42df-8a8a-281d54de9714", occurrenceId: "cita",
  startedAt: "2026-10-25T00:30:00Z", startZone: "Europe/Madrid", habitDate: "2026-10-25",
  origin: { kind: "routine", plan: base, dayId: "d" }, rulesVersion: RULES_VERSION,
  catalogVersion: CATALOG_VERSION, plannedAtStart: ["p1"],
} as const;
const done = {
  ...figures, rev: 1, completedAt: "2026-10-25T00:35:00Z", source: "tap", rirSource: null, v1Index: 0,
} as const;
const row = {
  ...slot, positionId: "p1", origin: "planned", plannedVariant: slot.variant, proposal: figures,
  adjustment: null, state: "done", done, perceived: null,
} as const;
const closure: SessionClosure = { start, closedAt: done.completedAt, mode: "complete", positions: [row], endReason: null };
const change = { changeId: "a", summary: "Ampliar", reasons: ["selection.order"], dependsOn: [], decision: "pending" } as const;
const proposal = { proposalId: "propuesta", base, draftRev: 3, changes: [change] };
const facts = {
  "PUT /profile": { level: "beginner", detail: "simple", timeBudget: { declaredMinutes: 45, changingRoomMinutes: 0 }, equipment: ["barra"] },
  "PUT /interview": { step: "time", answers: {
    level: { state: "answered", value: "advanced" }, references: { state: "invalidated", value: ["ref"] },
    priorities: { state: "skipped" }, preferences: { state: "unknown" },
    schedule: { state: "answered", value: { kind: "fixed_days", weekdays: [1, 3] } },
  } },
  "PUT /plans/{planId}/draft": { planId: "rutina", baseVersion: 1, origin: "manual", rulesVersion: RULES_VERSION,
    catalogVersion: CATALOG_VERSION, profileRev: null, reasons: [], days: [day] },
  "POST /plans/{planId}/versions": { action: "accept", baseVersion: 0, draftRev: 3 },
  "POST /plans/{planId}/proposals": proposal,
  "POST /plans/{planId}/decisions": { proposalId: "propuesta", base, decisions: [{ changeId: "a", decision: "accepted" }] },
  "POST /closures": closure,
  "POST /sessions/{sessionId}/corrections": { sessionId: start.sessionId, positionId: "p1", baseSetRev: 1,
    correctedAt: done.completedAt, changes: { weightKg: 62.5 } },
  "POST /sessions/{sessionId}/void": null,
  "PUT /references/{id}": { referenceId: "ref", kind: "recent_set", variant: slot.variant, loadMode: "total",
    date: start.habitDate, figures },
  "DELETE /references/{id}": null,
  "PUT /measures/{id}": { measureId: "m", type: "waist", measuredOn: start.habitDate, unit: "cm", value: 80, origin: "manual" },
  "DELETE /measures/{id}": null,
} satisfies OperationData;

test("las trece órdenes aceptan su dato y rechazan titulares, revisiones y valores sin forma", () => {
  for (const kind of OPERATION_KINDS) {
    const data = facts[kind];
    assert.equal(validateOperationData(kind, data), true, kind);
    for (const invalid of [[], false, undefined, { ...data, owner: "local" }, { ...data, rev: 1 }]) {
      assert.equal(validateOperationData(kind, invalid), false, kind);
    }
    assert.equal(validateOperationData(kind, null), data === null);
  }
  assert.equal(validateOperationData("constructor" as OperationKind, {}), false);
});

test("rechaza datos anómalos en profundidad sin convertir ni truncar", () => {
  for (const patch of [
    { ...row, state: "removed" }, { ...row, adjustment: { weightKg: "62," } }, { ...row, plannedVariant: null },
    { ...row, proposal: null, done: { ...done, source: "plan" } },
    { ...row, proposal: { ...figures, rir: 2 }, done: { ...done, source: "plan" } },
    { ...row, perceived: { answer: "unknown", rir: 0, answeredAt: done.completedAt } },
    { ...row, target: { ...row.target, owner: "local" } }, { ...row, target: { ...row.target, restSec: 17 } },
    { ...row, proposal: { ...figures, weightKg: Infinity } }, { ...row, unit: "seconds" },
    ...[{ rev: 2 }, { weightKg: "60" }, { rir: 0 }, { seconds: 5 }, { rirSource: "visible" },
      { completedAt: start.startedAt.replace("25T", "24T") }, { weightKg: 0.1 }, { v1Index: 1 },
      { rir: 2, rirSource: "legacy" }, { rir: 2, rirSource: "bulk_target", source: "plan" },
    ].map(p => ({ ...row, done: { ...done, ...p } })),
  ]) assert.equal(validateOperationData("POST /closures", { ...closure, positions: [patch] }), false);
  for (const patch of [
    { mode: "empty" }, { mode: "partial" }, { positions: [row, row] }, { positions: [, row] },
    { closedAt: "2026-02-31T12:00:00Z" }, { closedAt: "2026-10-25T00:32:00Z" },
    ...[{ habitDate: "2026-10-24" }, { plannedAtStart: ["p1", "p2"] }, { startZone: "No/Existe" },
      { rulesVersion: null }, { occurrenceId: "" }].map(p => ({ start: { ...start, ...p } })),
  ]) assert.equal(validateOperationData("POST /closures", { ...closure, ...patch }), false);
  const c = facts["POST /sessions/{sessionId}/corrections"];
  for (const changes of [{}, { reps: 0 }, { weightKg: NaN }, { seconds: 3601 }, { seconds: 30, reps: null }, { variant: "fondos" }]) {
    assert.equal(validateOperationData("POST /sessions/{sessionId}/corrections", { ...c, changes }), false);
  }
  const read = { rev: 1, sessionId: start.sessionId, state: "completed", data: { provenance: "method", closure } };
  assert.ok(validateSessionRead(read));
  assert.ok(!validateSessionRead({ ...read, state: "voided" }));
  assert.ok(!validateSessionRead({ ...read, sessionId: "otra" }));
});

test("la entrevista parcial conserva desconocidos y el borrador en blanco es válido", () => {
  const valid = validateOperationData;
  assert.ok(valid("PUT /interview", { step: "level", answers: {} }));
  for (const value of [
    { kind: "fixed_days", weekdays: [2, 2] }, { kind: "fixed_days", weekdays: [8] },
    { kind: "variable_shifts", sessionsPerWeek: 0 }, { kind: "when_possible", sessionsPerWeek: null, hour: 10 },
  ]) assert.ok(!valid("PUT /interview", { step: "schedule", answers: { schedule: { state: "answered", value } } }));
  const draft = facts["PUT /plans/{planId}/draft"];
  assert.ok(valid("PUT /plans/{planId}/draft", { ...draft, days: [{ ...day, slots: [] }] }));
  assert.ok(!valid("PUT /plans/{planId}/draft", { ...draft, days: [day, { ...day, dayId: "b" }] }));
  assert.ok(!valid("PUT /plans/{planId}/draft", { ...draft, timeBudget: { declaredMinutes: 10, changingRoomMinutes: 20 } }));
  assert.ok(!valid("PUT /measures/{id}", { ...facts["PUT /measures/{id}"], unit: "kg" }));
  assert.ok(!valid("PUT /references/{id}", { ...facts["PUT /references/{id}"], kind: "tested_max" }));
  const p = "POST /plans/{planId}/proposals";
  assert.ok(!valid(p, { ...proposal, draftRev: 0 }));
  assert.ok(!valid(p, { ...proposal, changes: [{ ...change, dependsOn: ["b"] }, { ...change, changeId: "b", dependsOn: ["a"] }] }));
  assert.ok(!valid(p, { ...proposal, changes: [{ ...change, dependsOn: ["no-existe"] }] }));
  assert.ok(valid(p, { ...proposal, changes: [{ ...change, dependsOn: ["b"] }, { ...change, changeId: "b" }] }));
});
