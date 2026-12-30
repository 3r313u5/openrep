import { test } from "node:test";
import assert from "node:assert/strict";
import type { Interview, PlanDay, PlanSlot } from "../../lib/method/contracts.ts";
import { acceptDraft, blankDay, copyDay, editDay, editSlot, manualPlan } from "../../lib/method/plan.ts";
import { applyPlanReview, buildPlanReview } from "../../lib/method/review.ts";
import type { CurrentPlan } from "../../lib/method-client/types.ts";
import { EXERCISES } from "../../lib/training-exercises.ts";
import { asDraft, budgetText, changeCaption, changeIntent, formatDate, groups, homeAgenda, moveBlock, positionName, priorSteps,
  replaceExercise, restrictions, sameData, setCounts, validAgenda } from "./model.ts";

const time = { declaredMinutes: 60, changingRoomMinutes: 15 };
const at = "2027-01-01T10:00:00Z";
function slot(variant: PlanSlot["variant"], ordinal: number): PlanSlot {
  return { slotId: "slot-" + ordinal, ordinal, kind: "work", variant, unit: "reps", loadMode: "total",
    target: { weightKg: 20, reps: 8, rir: null, seconds: null, restSec: 90 } };
}

test("Entrevista · al volver omite preguntas que perdieron su motivo", () => {
  const interview: Interview = { step: "schedule", answers: {
    level: { state: "answered", value: "beginner" },
    goals: { state: "answered", value: ["habit"] },
    priorities: { state: "invalidated", value: { muscles: ["biceps"], variants: [] } },
    equipment: { state: "answered", value: ["barra"] },
    preferences: { state: "skipped" },
    avoid: { state: "answered", value: [] },
    references: { state: "invalidated", value: ["id"] },
  } };
  assert.deepEqual(priorSteps(interview), ["level", "goals", "equipment", "preferences", "avoid"]);
  const profile = { level: "beginner", detail: "simple", timeBudget: null, equipment: ["peso_corporal"] } as const;
  assert.equal(restrictions(interview.answers, profile), interview.answers);
  assert.deepEqual(restrictions({}, profile).equipment, { state: "answered", value: ["peso_corporal"] });
});

test("Editor · subir y arrastrar mueven el bloque entero con sus aproximaciones e identidades", () => {
  const day: PlanDay = { ...blankDay("base", "Torso"), slots: [
    { ...slot("press_banca", 1), kind: "warmup" }, slot("press_banca", 2),
    slot("remo_en_polea", 3), slot("remo_en_polea", 4), slot("curl_barra", 5),
  ] };
  const clone = copyDay(day, "otro", "Independiente");
  const next = moveBlock(clone, clone.slots[2].slotId, clone.slots[0].slotId);
  assert.deepEqual(next.slots.map(s => s.slotId), [2, 3, 0, 1, 4].map(i => clone.slots[i].slotId));
  assert.deepEqual(next.slots.map(s => s.ordinal), [1, 2, 3, 4, 5]);
  assert.deepEqual(groups(next).map(block => block.length), [2, 2, 1]);
  assert.equal(next.slots[2].kind, "warmup");
  assert.ok(next.slots.every(row => !day.slots.some(s => s.slotId === row.slotId)));
  assert.equal(moveBlock(day, "missing", "slot-1"), day);
  assert.equal(day.slots[0].ordinal, 1);
});

test("Editor · sustituye el bloque por ID sin validar una variante transitoria número 16", () => {
  const press = Array.from({ length: 20 }, (_, i) => slot("press_banca", i + 1));
  press[0].kind = "warmup";
  press[1].target.restSec = null;
  const other = EXERCISES.filter(e => !["press_banca", "curl_martillo", "plancha"].includes(e.id))
    .slice(0, 14).map((e, i) => slot(e.id, i + 21));
  const day = { ...blankDay("a", "Día 1"), slots: [...press, ...other] };
  const draft = editDay(manualPlan("plan"), day);
  const original = structuredClone(day);
  const next = replaceExercise(day, [...press].reverse(), "curl_martillo", "unknown")!;
  const result = editDay(draft, next).days[0];
  assert.deepEqual(result.slots, [...press.map(p => ({ ...p, variant: "curl_martillo", loadMode: "unknown",
    target: { ...p.target, weightKg: null } })), ...other]);
  const partial = replaceExercise(day, press.slice(1), "curl_martillo", "total")!;
  assert.throws(() => editDay(draft, partial), RangeError);
  assert.deepEqual(day, original);
  assert.deepEqual(draft.days[0], original);
});

test("Editor · admite 20 series combinadas y rechaza 21 sin alterar la revisión mostrada", () => {
  for (const count of [19, 20]) {
    const press = Array.from({ length: count }, (_, i) => slot("press_banca", i + 1));
    const day = { ...blankDay("a", "Día 1"), slots: [...press, slot("curl_martillo", count + 1)] };
    const draft = editDay(manualPlan("plan"), day);
    const next = replaceExercise(day, press, "curl_martillo", "total")!;
    if (count === 20) assert.throws(() => editDay(draft, next), RangeError);
    else {
      const result = editDay(draft, next).days[0];
      assert.equal(groups(result).length, 1);
      assert.equal(result.slots.length, 20);
      assert.equal(result.slots.at(-1)?.target.weightKg, 20);
    }
    assert.deepEqual(day, draft.days[0]);
  }
});

test("Editor · no sustituye una selección duplicada, incompleta o cambiada", () => {
  const a = slot("press_banca", 1), b = slot("press_banca", 2);
  const day = { ...blankDay("a", "Día 1"), slots: [a, b] };
  for (const rows of [[], [a, a], [a, slot("press_banca", 3)], [a, { ...b, ordinal: 3 }]]) {
    assert.equal(replaceExercise(day, rows, "curl_martillo", "total"), null);
  }
});

test("Revisión · solo el tiempo elegido cambia, incluso con las decisiones en otro orden", () => {
  const day = editSlot(blankDay("a", "Torso"), slot("remo_con_barra", 1));
  const draft = { ...editDay(manualPlan("plan"), day), timeBudget: time };
  const base = acceptDraft(draft, 0, at)!;
  const edited = { ...asDraft(base), days: [editSlot(editSlot(day, slot("remo_en_polea", 1)), slot("curl_barra", 2))],
    timeBudget: { ...time, declaredMinutes: 50 } };
  const review = buildPlanReview(base, edited, 4, "prop");
  const changes = Object.values(review.changes);
  assert.equal(changes.length, 3);
  const movements = changes.filter(c => c.kind === "slots");
  assert.ok(movements.every(c => c.reasons.includes("selection.priorities")));
  assert.deepEqual(new Set(movements.map(c => changeIntent({ ...c, summary: "Mismo rótulo" }))), new Set([
    "cambiar Remo con barra por Remo en polea baja", "añadir 1 serie de Curl de bíceps con barra",
  ]));
  const decisions = changes.reverse().map(change => ({ changeId: change.changeId,
    decision: change.kind === "time" ? "accepted" as const : "rejected" as const }));
  const choice = { proposalId: "prop", base: base.plan, decisions };
  const result = applyPlanReview(base, edited, 4, review, choice, at)!;
  assert.equal(budgetText(result.version?.timeBudget), "50 min · 15 de vestuario · 35 útiles");
  assert.equal(budgetText(base.timeBudget), "60 min · 15 de vestuario · 45 útiles");
  assert.ok(sameData(result.version?.days, base.days));
  assert.equal(applyPlanReview(base, edited, 5, review, choice, at), null);
  assert.ok(!sameData(edited, asDraft(base)));
});

test("Hoy · las fechas eligen la próxima y solo una cita disponible sin reserva permite iniciar", () => {
  const days = [
    editSlot(blankDay("a", "Lunes", 1), slot("press_banca", 1)),
    editSlot(blankDay("b", "Viernes", 5), { ...slot("remo_con_barra", 1), slotId: "remo" }),
    editSlot(blankDay("c", "Flexible", null), { ...slot("curl_barra", 1), slotId: "curl" }),
  ];
  const data = acceptDraft({ ...manualPlan("plan", 0, 3), days }, 0, at)!;
  const read: CurrentPlan = {
    rev: 1, data, reservations: [],
    occurrences: [
      { occurrenceId: "lun", plan: data.plan, dayId: "a", date: "2027-01-04" },
      { occurrenceId: "vie", plan: data.plan, dayId: "b", date: "2027-01-01" },
      { occurrenceId: "flex", plan: data.plan, dayId: "c", date: "2027-01-05" },
    ],
    agenda: { anchorDate: "2027-01-01", states: [
      { occurrenceId: "flex", status: "available" },
      { occurrenceId: "lun", status: "available" },
      { occurrenceId: "vie", status: "available" },
    ] },
  };
  assert.ok(validAgenda(read));
  const today = homeAgenda(read, "2027-01-01");
  assert.equal(today.due?.occurrence.occurrenceId, "vie");
  assert.equal(today.next?.day.dayId, "a");
  for (const phase of ["pending", "active", "conflict"] as const) {
    const held = homeAgenda({ ...read, reservations: [{ occurrenceId: "vie", phase }] }, "2027-01-01");
    assert.equal(held.due, undefined);
    assert.equal(held.next?.day.dayId, "a");
  }
  for (const status of ["completed", "voided", "incomplete"] as const) {
    const states = read.agenda.states.map(row => row.occurrenceId === "vie" ? { ...row, status } : row);
    const held = homeAgenda({ ...read, agenda: { ...read.agenda, states } }, "2027-01-01");
    assert.equal(held.due, undefined);
    assert.equal(held.next?.day.dayId, "a");
  }
  assert.deepEqual(read.occurrences.map(o => o.occurrenceId), ["lun", "vie", "flex"]);
  assert.deepEqual(asDraft(data).days.map(d => d.weekday), [1, 5, null]);
  assert.equal(asDraft(data).weeklyFrequency, 3);
});

test("Hoy · las mismas sugerencias distinguen frecuencia uno y repetición sin cuota", () => {
  const day = editSlot(blankDay("a", "Flexible", null), slot("remo_con_barra", 1));
  for (const frequency of [null, 1]) {
    const data = acceptDraft(editDay(manualPlan("plan", 0, frequency), day), 0, at)!;
    const read: CurrentPlan = {
      data, rev: 1, reservations: [],
      occurrences: [{ occurrenceId: "siguiente", dayId: day.dayId, plan: data.plan, date: "2027-01-08" }],
      agenda: { anchorDate: "2027-01-01", states: [{ occurrenceId: "siguiente", status: "available" }] },
    };
    const saturday = homeAgenda(read, "2027-01-02");
    assert.equal(saturday.repeat, frequency === null);
    assert.equal(saturday.repeated, false);
    assert.equal(saturday.due?.occurrence.occurrenceId, frequency === null ? "siguiente" : undefined);
    assert.equal(homeAgenda(read, "2027-01-09").due?.occurrence.occurrenceId, "siguiente");
    assert.equal(homeAgenda(read, "2027-01-29").review, true);
    assert.equal(asDraft(data).weeklyFrequency, frequency);
    for (const status of ["incomplete", "completed", "voided"] as const) {
      const after: CurrentPlan = {
        ...read, occurrences: [...read.occurrences, { occurrenceId: "anterior", dayId: day.dayId,
          plan: data.plan, date: "2027-01-01" }],
        agenda: { ...read.agenda!, states: [{ occurrenceId: "anterior", status }, ...read.agenda!.states] },
      };
      assert.ok(validAgenda(after));
      const result = homeAgenda(after, "2027-01-02");
      assert.equal(result.repeated, status === "completed" && frequency === null);
      assert.equal(result.due?.occurrence.occurrenceId, frequency === null ? "siguiente" : undefined);
      const pending: CurrentPlan = { ...after, reservations: [{ occurrenceId: "anterior", phase: "pending" }] };
      assert.equal(homeAgenda(pending, "2027-01-02").repeated, false);
    }
  }
});

test("Plan · trabajo y aproximaciones conservan su unidad incluso sin objetivo de repeticiones", () => {
  const work = slot("press_banca", 1);
  const warmup = { ...work, kind: "warmup" as const };
  assert.equal(setCounts([]), "Sin series");
  assert.equal(setCounts([{ ...work, target: { ...work.target, reps: null } }]), "1 serie de trabajo");
  assert.equal(setCounts([warmup, work]), "1 serie de trabajo · 1 aproximación");
  assert.equal(setCounts(Array.from({ length: 4 }, () => [warmup, work, work]).flat()),
    "8 series de trabajo · 4 aproximaciones");
});

test("Comparación · una serie conserva la etiqueta del día completo de cada lado", () => {
  const approximation = { ...slot("press_banca", 1), kind: "warmup" as const };
  const work = slot("press_banca", 2);
  const day = { ...blankDay("a", "Torso"), slots: [approximation, work] };
  const base = acceptDraft(editDay(manualPlan("plan"), day), 0, at)!;
  const changed = { ...work, ordinal: 3, target: { ...work.target, weightKg: 25 } };
  const next = { ...day, slots: [approximation, { ...work, slotId: "nueva" }, changed] };
  const review = buildPlanReview(base, { ...asDraft(base), days: [next] }, 2, "p");
  const change = Object.values(review.changes).find(c => c.kind === "slots" && c.before.length)!;
  assert.equal(changeCaption(change, base), "Ajustar la serie 1 de Press de banca en Torso");
  assert.equal(positionName(day, approximation), "Aproximación 1");
  assert.equal(positionName(day, work), "Serie 1");
  assert.equal(positionName(next, changed), "Serie 2");
  assert.equal(positionName(day, { ...work, slotId: "sin-id" }), "Serie");
});

test("Hoy · el cierre pendiente conserva día, mes y año civiles", () => {
  assert.equal(formatDate("2026-12-31", true), "31 de diciembre de 2026");
  assert.equal(formatDate("2027-01-01", true), "1 de enero de 2027");
  assert.equal(formatDate("2027-01-01"), "1 de enero");
});
