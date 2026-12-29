import assert from "node:assert/strict";
import { test } from "node:test";

import { materializeAgenda, normalizePlanSchedule } from "./agenda.ts";
import type { AgendaInput } from "./agenda.ts";
import { OCCURRENCE_STATUSES } from "./contracts.ts";
import type { InterviewSchedule, PlanDay, PlanDraft, PlanSlot, PlanVersion } from "./contracts.ts";
import {
  acceptDraft, blankDay, copyDay, editDay, editSlot, manualPlan, recommendPlan, reorderSlots, restoreVersion,
} from "./plan.ts";
import { applyPlanReview, buildPlanReview } from "./review.ts";
import { habitDateAt, validateCurrentPlanRead, validateOperationData } from "./validation.ts";

const friday = "2027-01-01";
const acceptedAt = "2026-12-31T23:30:00Z";
const budget = { declaredMinutes: 60, changingRoomMinutes: 15 };
const slot: PlanSlot = {
  slotId: "remo", ordinal: 1, kind: "work", variant: "remo_con_barra", unit: "reps", loadMode: "total",
  target: { reps: 8, weightKg: 40, rir: 2, seconds: null, restSec: 90 },
};
const a = editSlot(blankDay("a", "Tirón", 1), slot);
const b = copyDay(a, "b", "Otro", 5);
const initial = { ...manualPlan("plan", 0, 2), timeBudget: budget, days: [a, b] };
const base = acceptDraft(initial, 0, acceptedAt)!;
const versionOp = "POST /plans/{planId}/versions";
const draftOp = "PUT /plans/{planId}/draft";
const flexible = [{ dayId: "a" }, { dayId: "b" }, { dayId: "c" }];

test("viernes local · tres sugerencias civiles por ciclo, sin horas, IDs de cita ni frecuencia inferida", () => {
  assert.equal(habitDateAt(acceptedAt, "Europe/Madrid"), friday);
  const input = { days: flexible, weeklyFrequency: 3 };
  const rows = materializeAgenda(friday, input);
  assert.equal(rows.length, 12);
  for (let cycle = 0; cycle < 4; cycle++) {
    assert.deepEqual(rows.slice(cycle * 3, cycle * 3 + 3), flexible.map(({ dayId }, index) => ({
      dayId, cycle, weekday: null, date: "2027-01-" + String(cycle * 7 + 1 + index * 2).padStart(2, "0"),
    })));
  }
  assert.deepEqual(materializeAgenda(friday, { days: flexible, weeklyFrequency: 7 }), rows);
  assert.deepEqual(materializeAgenda(friday, { days: flexible }), rows);
  assert.deepEqual(materializeAgenda(friday, structuredClone(input)), rows);
});

test("mezcla · reservar fijos primero, usar el índice del plan completo y buscar hueco al principio", () => {
  const mixed: AgendaInput = { days: [{ dayId: "x" }, { dayId: "lunes", weekday: 1 }, { dayId: "y", weekday: null }] };
  assert.deepEqual(materializeAgenda(friday, mixed).slice(0, 3), [
    { dayId: "x", cycle: 0, weekday: null, date: friday },
    { dayId: "lunes", cycle: 0, weekday: 1, date: "2027-01-04" },
    { dayId: "y", cycle: 0, weekday: null, date: "2027-01-05" },
  ]);
  const circular: AgendaInput = { days: [
    { dayId: "domingo", weekday: 7 }, { dayId: "martes", weekday: 2 }, { dayId: "miércoles", weekday: 3 },
    { dayId: "libre" }, { dayId: "jueves", weekday: 4 },
  ] };
  // La sugerencia de libre empieza en martes. Martes, miércoles y jueves ya están ocupados.
  assert.deepEqual(materializeAgenda(friday, circular).slice(0, 5).map(r => r.date), [
    "2027-01-03", "2027-01-05", "2027-01-06", friday, "2027-01-07",
  ]);
  const full = materializeAgenda(friday, { days: Array.from({ length: 7 }, (_, i) => ({ dayId: String(i) })) });
  assert.equal(new Set(full.map(row => row.date)).size, 28);
});

test("año, bisiesto y ambos cambios de hora en Madrid · siete fechas civiles entre ciclos", () => {
  const cases = [
    ["2026-12-24T23:05:00Z", ["2026-12-25", "2027-01-01", "2027-01-08", "2027-01-15"]],
    ["2028-02-21T23:05:00Z", ["2028-02-22", "2028-02-29", "2028-03-07", "2028-03-14"]],
    ["2027-03-20T23:30:00Z", ["2027-03-21", "2027-03-28", "2027-04-04", "2027-04-11"]],
    ["2027-10-23T22:30:00Z", ["2027-10-24", "2027-10-31", "2027-11-07", "2027-11-14"]],
  ] as const;
  for (const [instant, dates] of cases) {
    const anchor = habitDateAt(instant, "Europe/Madrid");
    assert.equal(anchor, dates[0]);
    const rows = materializeAgenda(anchor, { days: [{ dayId: "rutina" }] });
    assert.deepEqual(rows.map(row => row.date), dates);
  }
});

test("un calendario imposible falla completo, sin mover un fijo ni descartar días", () => {
  for (const date of ["2027-02-29", "2027-01-01T00:00:00Z", "01/01/2027", "2200-12-31"]) {
    assert.throws(() => materializeAgenda(date, initial), RangeError);
  }
  const conflict = { ...initial, days: [a, { ...b, weekday: a.weekday }] };
  assert.ok(validateOperationData(draftOp, conflict));
  assert.equal(acceptDraft(conflict, 0, acceptedAt), null);
  const invalid: AgendaInput[] = [
    conflict, { days: [] }, { days: [a, a] }, { days: [{ dayId: "" }] },
    { days: Array.from({ length: 8 }, (_, i) => ({ dayId: String(i) })) },
    { days: [a], weeklyFrequency: 1.5 },
  ];
  for (const input of invalid) assert.throws(() => materializeAgenda(friday, input), RangeError);
});

function recommend(schedule: InterviewSchedule) {
  return recommendPlan({
    planId: "propuesta", profileRev: 3,
    profile: { level: "advanced", detail: "simple", timeBudget: budget, equipment: ["barra", "polea"] },
    interview: { step: "done", answers: {
      goals: { state: "answered", value: ["strength"] }, schedule: { state: "answered", value: schedule },
    } },
  });
}

test("recomendación y aceptación · repetible y semanal flexible conservan su diferencia con fechas iguales", () => {
  const repeat = recommend({ kind: "when_possible", sessionsPerWeek: null });
  const weekly = recommend({ kind: "variable_shifts", sessionsPerWeek: 1 });
  const fixed = recommend({ kind: "fixed_days", weekdays: [5, 1, 3] });
  for (const suggestion of [repeat, weekly, fixed]) {
    assert.ok(suggestion.feasible);
    assert.deepEqual(suggestion.draft.days.map(d => d.weekday), suggestion.days.map(d => d.weekday));
    assert.deepEqual(acceptDraft(suggestion.draft, 0, acceptedAt)?.days, suggestion.draft.days);
  }
  assert.deepEqual(fixed.draft.days.map(d => d.weekday), [1, 3, 5]);
  assert.equal(fixed.draft.weeklyFrequency, 3);
  assert.equal(acceptDraft(repeat.draft, 0, acceptedAt)?.weeklyFrequency, null);
  assert.equal(acceptDraft(weekly.draft, 0, acceptedAt)?.weeklyFrequency, 1);
  assert.deepEqual(materializeAgenda(friday, weekly.draft), materializeAgenda(friday, repeat.draft));
  assert.deepEqual(materializeAgenda(friday, repeat.draft).map(d => d.date), [
    friday, "2027-01-08", "2027-01-15", "2027-01-22",
  ]);
});

test("reducir la propuesta a 25 minutos conserva la distribución y el día de cada movimiento", () => {
  const proposal = recommendPlan({
    planId: "corta", profileRev: 3, profile: { level: "advanced", detail: "simple", equipment: ["barra", "polea"],
      timeBudget: { declaredMinutes: 25, changingRoomMinutes: 0 } },
    timing: { warmupSec: 180, warmupSetSec: 20, workSetSec: 30, stationChangeSec: 20, openRestSec: 45 },
    interview: { step: "done", answers: {
      goals: { state: "answered", value: ["strength"] },
      priorities: { state: "answered", value: { muscles: ["triceps"], variants: ["press_banca"] } },
      schedule: { state: "answered", value: { kind: "fixed_days", weekdays: [5, 1, 3] } },
    } },
  });
  assert.ok(proposal.shorter);
  assert.equal(proposal.shorter.weeklyFrequency, 3);
  assert.deepEqual(materializeAgenda(friday, proposal.shorter), materializeAgenda(friday, proposal.draft));
});

function withoutWeekday(day: PlanDay): PlanDay {
  return { dayId: day.dayId, name: day.name, slots: day.slots };
}

test("editor · cambiar, mover, copiar y sustituir conserva el día y crea una copia independiente", () => {
  const extra = editSlot(a, { ...slot, slotId: "otra", ordinal: 2 });
  const moved = reorderSlots(extra, ["otra", "remo"]);
  const changed = editSlot(moved, { ...moved.slots[0], variant: "remo_en_polea" });
  assert.equal(changed.dayId, a.dayId);
  assert.equal(changed.weekday, 1);
  assert.deepEqual(changed.slots.map(s => s.slotId), ["otra", "remo"]);
  const copy = copyDay(changed, "nueva", "Copia");
  assert.equal(copy.weekday, undefined);
  assert.notEqual(copy.slots[0].slotId, changed.slots[0].slotId);
  assert.notEqual(copy.slots[0].target, changed.slots[0].target);
  assert.throws(() => copyDay(changed, "a", "Repetida"), RangeError);
  const updated = editDay(initial, withoutWeekday(changed));
  assert.deepEqual(updated.days[0], changed);
  assert.equal(editDay(updated, { ...changed, weekday: null }).days[0].weekday, null);
  assert.deepEqual(initial.days[0], a);
  assert.equal(initial.days[0].slots.length, 1);
});

test("borrador antiguo · herencia por dayId al reordenar, sin apropiarse del horario de un día retirado", () => {
  const legacy: PlanDraft = { ...manualPlan("plan", 1), timeBudget: budget, days: [withoutWeekday(b), withoutWeekday(a)] };
  const draft = normalizePlanSchedule(legacy, base);
  assert.equal(draft.weeklyFrequency, 2);
  assert.deepEqual(draft.days.map(d => d.weekday), [5, 1]);
  assert.equal(legacy.weeklyFrequency, undefined);
  assert.equal(legacy.days[0].weekday, undefined);
  assert.notEqual(draft.days[0].slots[0].target, legacy.days[0].slots[0].target);
  const version = acceptDraft(legacy, base, acceptedAt)!;
  assert.deepEqual(version, acceptDraft(draft, 1, acceptedAt));
  assert.deepEqual(version.timeBudget, budget);
  assert.deepEqual(version.days, [b, a]);
  const rows = materializeAgenda(friday, version);
  const original = materializeAgenda(friday, base);
  assert.deepEqual(original.slice(0, 2).map(d => d.date), ["2027-01-04", friday]);
  assert.deepEqual(rows.slice(0, 2).map(d => d.date), [friday, "2027-01-04"]);
  for (const row of rows) assert.deepEqual(row, original.find(d => d.dayId === row.dayId && d.cycle === row.cycle));
  const other = { ...legacy, planId: "otro" };
  assert.throws(() => normalizePlanSchedule(other, base), RangeError);
  assert.equal(acceptDraft(other, base, acceptedAt), null);
  assert.equal(acceptDraft(legacy, version, acceptedAt), null);
  const fresh = copyDay(a, "nueva", "Sin preferencia");
  const mixed = normalizePlanSchedule({ ...legacy, days: [fresh, { ...a, weekday: null }], weeklyFrequency: null }, base);
  assert.equal(mixed.weeklyFrequency, null);
  assert.equal(mixed.days[0].weekday, undefined);
  assert.equal(mixed.days[1].weekday, null);
  assert.equal(normalizePlanSchedule(legacy).weeklyFrequency, undefined);
  const collides = { ...legacy, days: [withoutWeekday(a), { ...b, weekday: 1 as const }] };
  assert.equal(acceptDraft(collides, base, acceptedAt), null);
});

test("restaurar · la preferencia explícita manda y una versión heredada puede carecer de campos", () => {
  const old: PlanVersion = {
    plan: base.plan, acceptedAt, parentVersion: 0, timeBudget: budget, origin: base.origin,
    catalogVersion: base.catalogVersion, rulesVersion: base.rulesVersion, reasons: [], profileRev: null,
    days: [withoutWeekday(a), { ...b, weekday: null }],
  };
  const current = { ...base, plan: { planId: "plan", version: 2 }, days: [b, a] };
  const restored = restoreVersion(old, current, 2, acceptedAt)!;
  assert.equal(restored.weeklyFrequency, 2);
  assert.deepEqual(restored.days.map(d => d.weekday), [1, null]);
  assert.equal(restored.parentVersion, 1);
  assert.equal(restored.plan.version, 3);
  assert.deepEqual(restored.timeBudget, budget);
  assert.deepEqual(restored.days[0].slots, a.slots);
  assert.equal(restoreVersion({ ...old, weeklyFrequency: null }, current, 2, acceptedAt)?.weeklyFrequency, null);
  assert.equal(restoreVersion(old, current, 1, acceptedAt), null);
  assert.equal(old.days[0].weekday, undefined);
});

test("revisión parcial · solo las decisiones elegidas, sin cambio oculto de calendario, presupuesto o esfuerzo", () => {
  const calendarOnly: PlanDraft = {
    ...initial, baseVersion: 1, weeklyFrequency: null, days: [{ ...a, weekday: null }, { ...b, weekday: 7 }],
  };
  assert.deepEqual(buildPlanReview(base, calendarOnly, 3, "p").proposal.changes, []);
  const draft: PlanDraft = {
    ...calendarOnly, timeBudget: { ...budget, declaredMinutes: 45 },
    days: [
      { ...calendarOnly.days[1], name: "Viernes" },
      { ...calendarOnly.days[0], slots: [{ ...slot, variant: "remo_en_polea" }] },
      copyDay(a, "nuevo", "Tercero", 3),
    ],
  };
  const review = buildPlanReview(base, draft, 3, "p");
  const changes = Object.values(review.changes);
  assert.deepEqual(changes.map(c => c.kind).sort(), ["day", "name", "order", "slots", "time"]);
  const result = applyPlanReview(base, draft, 3, review, {
    base: base.plan, proposalId: "p",
    decisions: changes.map(c => ({ changeId: c.changeId, decision: c.kind === "time" ? "rejected" : "accepted" })),
  }, acceptedAt)?.version;
  assert.ok(result);
  assert.equal(result.weeklyFrequency, 2);
  assert.deepEqual(result.days.map(d => [d.dayId, d.weekday]), [["b", 5], ["a", 1], ["nuevo", undefined]]);
  assert.deepEqual(result.timeBudget, budget);
  assert.equal(result.days[1].slots[0].variant, "remo_en_polea");
  assert.deepEqual(result.days[1].slots[0].target, slot.target);
  assert.deepEqual(base.days, [a, b]);
  const accepted = acceptDraft(draft, base, acceptedAt)!;
  assert.equal(accepted.weeklyFrequency, null);
  assert.deepEqual(accepted.days.map(d => d.weekday), [7, null, 3]);
});

test("operaciones · campos opcionales, valores nulos y límites distintos de datos mal formados", () => {
  for (const value of [null, 1, 7]) {
    assert.ok(validateOperationData(draftOp, { ...initial, weeklyFrequency: value, days: [{ ...a, weekday: value }] }));
  }
  for (const value of [undefined, 0, 8, -1, 1.1, "1", false, {}, [], NaN, Infinity]) {
    assert.equal(validateOperationData(draftOp, { ...initial, weeklyFrequency: value }), false);
    assert.equal(validateOperationData(draftOp, { ...initial, days: [{ ...a, weekday: value }] }), false);
  }
  assert.equal(validateOperationData(draftOp, { ...initial, days: [{ ...a, hour: "08:00" }] }), false);
  assert.equal(validateOperationData(draftOp, { ...initial, renewBlock: true }), false);
});

test("renovar requiere true expreso sobre una base existente y solo al aceptar", () => {
  const ordinary = { action: "accept", baseVersion: 1, draftRev: 3 };
  assert.ok(validateOperationData(versionOp, ordinary));
  assert.ok(validateOperationData(versionOp, { ...ordinary, baseVersion: 0 }));
  assert.ok(validateOperationData(versionOp, { ...ordinary, renewBlock: true }));
  assert.equal(validateOperationData(versionOp, { ...ordinary, baseVersion: 0, renewBlock: true }), false);
  assert.equal(validateOperationData(versionOp, { ...ordinary, draftRev: 0, renewBlock: true }), false);
  assert.equal(validateOperationData(versionOp, { ...ordinary, action: "continue", renewBlock: true }), false);
  for (const value of [false, null, undefined, "true", 1, {}, []]) {
    assert.equal(validateOperationData(versionOp, { ...ordinary, renewBlock: value }), false);
  }
  const restore = { action: "restore", baseVersion: 2, restoreVersion: 1 };
  assert.ok(validateOperationData(versionOp, restore));
  assert.equal(validateOperationData(versionOp, { ...restore, renewBlock: true }), false);
  const dates = materializeAgenda(friday, base);
  assert.equal(dates.filter(d => d.dayId === "a").length, 4);
  const same = acceptDraft({ ...initial, baseVersion: 1 }, base, acceptedAt)!;
  assert.deepEqual(materializeAgenda(friday, same), dates);
  assert.equal(Object.hasOwn(same, "renewBlock"), false);
});

test("lectura vigente · una situación por identidad aunque cambie el orden, sin aceptar datos parciales", () => {
  const occurrences = materializeAgenda(friday, base).map(({ dayId, date }, index) => ({
    occurrenceId: "cita-" + index, plan: base.plan, dayId, date,
  }));
  const states = occurrences.map(({ occurrenceId }, index) => ({
    occurrenceId, status: OCCURRENCE_STATUSES[index % OCCURRENCE_STATUSES.length],
  })).reverse();
  const agenda = { anchorDate: friday, states };
  const full = { rev: 5, data: base, occurrences, agenda };
  const empty = { rev: 0, data: null, occurrences: [], agenda: null };
  assert.ok(validateCurrentPlanRead(full));
  assert.ok(validateCurrentPlanRead(empty));
  const [first, ...others] = states;
  for (const invalid of [
    others, [...others, others[0]], [...states, first],
    [...others, { ...first, occurrenceId: "ajena" }], [...others, { ...first, status: "pending" }],
  ]) assert.equal(validateCurrentPlanRead({ ...full, agenda: { ...agenda, states: invalid } }), false);
  for (const invalid of [
    { ...empty, occurrences }, { ...empty, rev: 1 }, { ...full, agenda: null }, { ...full, rev: 0 },
    { ...full, data: { ...base, weeklyFrequency: 8 } }, { ...full, agenda: { ...agenda, anchorDate: "2027-02-29" } },
    { ...full, occurrences: [occurrences[1], ...occurrences.slice(1)] },
    { ...full, occurrences: [{ ...occurrences[0], dayId: "ajeno" }, ...occurrences.slice(1)] },
    { ...full, occurrences: [{ ...occurrences[0], plan: { ...base.plan, version: 2 } }, ...occurrences.slice(1)] },
  ]) assert.equal(validateCurrentPlanRead(invalid), false);
});
