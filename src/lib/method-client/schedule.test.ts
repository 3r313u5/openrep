import assert from "node:assert/strict";
import test from "node:test";
import type { CurrentPlanRead, PlanVersion } from "../method/contracts.ts";
import { requireCalendar, sameCalendar } from "./schedule.ts";

function current(): CurrentPlanRead {
  const data: PlanVersion = {
    plan: { planId: "p", version: 1 }, acceptedAt: "2027-01-01T10:00:00Z", parentVersion: 0,
    rulesVersion: "reglas@2", catalogVersion: "catalogo@1", origin: "manual", profileRev: null, reasons: [],
    weeklyFrequency: null, days: [{ dayId: "día", weekday: null, name: "Torso", slots: [
      { slotId: "serie", kind: "work", ordinal: 1, unit: "reps", loadMode: "total", variant: "press_banca",
        target: { weightKg: 0, reps: 10, seconds: null, rir: null, restSec: null } },
    ] }],
  };
  const occurrences = ["01", "09", "15", "22"].map((day, i) => ({
    occurrenceId: "cita-" + i, plan: data.plan, dayId: "día", date: "2027-01-" + day,
  }));
  const states = occurrences.map(o => ({ occurrenceId: o.occurrenceId, status: "available" as const })).reverse();
  return { rev: 1, data, occurrences, agenda: { anchorDate: "2027-01-01", states } };
}

test("el almacén exige un bloque íntegro, admite reprogramación y conserva la frecuencia sin fijar", () => {
  const doc = current();
  assert.ok(doc.data);
  requireCalendar(doc);
  assert.equal(doc.data.weeklyFrequency, null);
  assert.equal(doc.occurrences[1].date, "2027-01-09");
  const shortened = { ...doc, occurrences: doc.occurrences.slice(1),
    agenda: { ...doc.agenda, states: doc.agenda.states.slice(0, -1) } };
  assert.throws(() => requireCalendar(shortened));
  assert.throws(() => requireCalendar({ ...doc, reservations: [] }));
  assert.throws(() => requireCalendar({ ...doc, data: { ...doc.data, weeklyFrequency: 8 } }));
});

test("sin plan se exige la respuesta vacía completa sin una baja ficticia", () => {
  const empty = { rev: 0, data: null, occurrences: [], agenda: null };
  requireCalendar(empty);
  assert.throws(() => requireCalendar({ ...empty, deleted: true }));
  assert.throws(() => requireCalendar({ rev: 0, data: null, occurrences: [] }));
});

test("una lectura concurrente solo equivale al mismo plan con las mismas citas, fechas y estados", () => {
  const doc = current();
  assert.ok(doc.data);
  const shuffled = { ...doc, occurrences: [...doc.occurrences].reverse(),
    agenda: { ...doc.agenda, states: structuredClone([...doc.agenda.states]).reverse() } };
  assert.equal(sameCalendar(doc, shuffled), true);
  assert.equal(sameCalendar(undefined, shuffled), false);
  assert.equal(sameCalendar(doc, { ...shuffled, rev: 2 }), false);
  shuffled.agenda.states[0].status = "voided";
  assert.equal(sameCalendar(doc, shuffled), false);
  const changed = structuredClone(doc);
  changed.data.days[0].name = "Otra";
  assert.equal(sameCalendar(doc, changed), false);
  const moved = structuredClone(doc);
  moved.occurrences[0].date = "2027-01-03";
  assert.equal(sameCalendar(doc, moved), false);
});
