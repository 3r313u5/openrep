import assert from "node:assert/strict";
import test from "node:test";
import type { ActiveSession, CurrentPlan, MethodState, Operation } from "../../lib/method-client/types.ts";
import { createMethodClient } from "../../lib/method-client/client.ts";
import { addPosition, adjustPosition, closeSession, postponePosition, registerSet, setPositionState,
  startOccurrence, startSession, undoSet } from "../../lib/method/session.ts";
import { closureDestination, endsPracticeExercise, fieldText, lastRegistered, mayRetry, pendingClosure, positionLabel, practiceVariant,
  progressText, recordedText, reservedDate, reviewWork, showEffort, validateFields } from "./method-session.ts";
import { editGeneration, forgetEdit, hasPendingEdit, includesInput, matchesBase, pendingEdit, purgeEdit, rememberEdit,
  type Input } from "./session-edit.ts";

const time = "2026-12-29T18:00:00Z";
const id = "bbbbbbbb-1111-4000-8000-000000000000";

function sample() {
  let draft = startSession({ sessionId: id, startedAt: time });
  for (const [index, variant] of (["press_banca", "press_banca", "remo_con_barra", "curl_barra"] as const).entries()) {
    draft = addPosition(draft, { slotId: "s" + index, ordinal: index + 1, kind: "work", variant, unit: "reps",
      loadMode: "total", target: { reps: 8, seconds: null, weightKg: 60, rir: 2, restSec: 90 } });
  }
  return draft;
}

test("el objetivo no rellena RIR y el ajuste literal de la siguiente sigue presente al deshacer", () => {
  const draft = sample();
  const first = draft.positions[0];
  assert.equal(fieldText(first, "rir"), "");
  assert.equal(validateFields(first, true).values?.rir, null);
  const started = registerSet(draft, "s0", time, true);
  const next = adjustPosition(started, "s1", { weightKg: "62," });
  assert.equal(lastRegistered(next)?.positionId, "s0");
  const restored = undoSet(next, "s0");
  assert.equal(fieldText(restored.positions[0], "weightKg"), "60");
  assert.equal(fieldText(restored.positions[1], "weightKg"), "62,");
  assert.equal(validateFields(restored.positions[1], true).field, "weightKg");
});

test("la práctica rota por variante y espera a la última serie realizada aunque se posponga la primera", () => {
  const draft = postponePosition(sample(), "s0");
  const first = practiceVariant(draft.positions);
  assert.equal(first, "press_banca");
  assert.equal(practiceVariant(draft.positions, first), "remo_con_barra");
  assert.equal(practiceVariant(draft.positions, "curl_barra"), first);
  const partial = registerSet(draft, "s1", time, false);
  assert.equal(endsPracticeExercise(partial, "s1", first), false);
  assert.equal(endsPracticeExercise(registerSet(partial, "s0", time, false), "s0", first), true);
  const skipped = setPositionState(setPositionState(draft, "s0", "removed"), "s1", "skipped");
  assert.equal(practiceVariant(skipped.positions), "remo_con_barra");
  const bulk = closeSession(draft, { closedAt: time, confirm: ["s0", "s1"] });
  assert.equal(endsPracticeExercise({ ...draft, positions: bulk.positions }, "s1", first), false);
});

const operation: Operation = { opId: "one", resourceId: id, rev: 1, state: "uncertain", kind: "POST /closures", canRetry: true };
const initialRevisions = { agendaRevision: 0, activityRevision: 0 };
const state: MethodState = {
  ...initialRevisions,
  status: "ready", guest: false, writable: true, readable: true, active: null, summaries: [], pending: [operation],
  preferences: { practice: false, achievements: true, challenges: true },
};

function pausedEditor() {
  const selection = { positionId: "s1", field: "weightKg", start: 1, end: 2 } as const;
  const active: ActiveSession = { rev: 4, selection, openRestAfter: null,
    draft: adjustPosition(registerSet(sample(), "s0", time, false), "s1", { weightKg: "62," }) };
  const snapshot = { ...state, active, writable: false };
  const client = { current: () => true, getSnapshot: () => snapshot };
  const input: Input = { adjustment: { weightKg: "63," }, selection };
  const edit = rememberEdit(client, active, input);
  assert.ok(edit);
  return { active, snapshot, client, edit, input };
}

test("al salir solo avisa del texto de esta visita que no consta en la copia", () => {
  const { active, input, snapshot } = pausedEditor();
  let live = true;
  let published: MethodState = snapshot;
  const client = createMethodClient({
    owner: "local", generation: 1, current: () => live, legacyBlocked: () => false, invalidate() {},
  });
  client.getSnapshot = () => published;
  assert.equal(hasPendingEdit(client), false);
  const edit = rememberEdit(client, active, input);
  assert.ok(edit);
  assert.equal(hasPendingEdit(client), true);
  assert.equal(hasPendingEdit({ ...client }), false);
  published = { ...snapshot, readable: false, failure: { ok: false, reason: "uncertain" } };
  assert.equal(hasPendingEdit(client), true);
  published = { ...snapshot, active: { ...active, rev: 5, selection: null,
    draft: adjustPosition(active.draft, "s1", input.adjustment) } };
  assert.equal(hasPendingEdit(client), false);
  published = { ...snapshot, active: { ...active, rev: 6 } };
  assert.equal(hasPendingEdit(client), true);
  live = false;
  purgeEdit(client, published);
  live = true;
  assert.equal(hasPendingEdit(client), false);
  published = { ...state, pending: [{ ...operation, state: "conflict" }] };
  assert.equal(hasPendingEdit(client), false);
});

test("una pausa o lectura incierta conserva el ajuste sin autorizarlo para otra revisión", () => {
  const { active, snapshot, client, edit, input } = pausedEditor();
  for (const publication of [
    snapshot, { ...state, status: "loading", readable: false },
    { ...snapshot, status: "blocked", readable: false, failure: { ok: false, reason: "unavailable" } },
    { ...snapshot, readable: false, failure: { ok: false, reason: "uncertain" } },
    { ...snapshot, readable: false, failure: { ok: false, reason: "blocked", code: "dedup_unavailable" } },
    { ...snapshot, active: { ...active, rev: 5 } },
  ] satisfies MethodState[]) purgeEdit(client, publication);
  assert.equal(pendingEdit(client, active), edit);
  assert.equal(pendingEdit({ ...client }, active), undefined);
  assert.equal(matchesBase(edit, active), true);
  assert.equal(matchesBase(edit, { ...active, rev: 5 }), false);
  assert.equal(matchesBase(edit, { ...active, selection: null }), false);
  const adjusted = { ...active, draft: adjustPosition(active.draft, "s1", input.adjustment) };
  assert.equal(matchesBase(edit, adjusted), false);
  assert.equal(includesInput(active, input), false);
  assert.equal(includesInput(adjusted, input), true);
  assert.equal(includesInput({ ...adjusted, selection: null }, input), false);
});

test("la baja, el cambio de sesión o la pérdida de acceso purgan solo la edición de esa visita", () => {
  const other = pausedEditor();
  for (const publication of [
    state, { ...state, readable: false },
    { ...state, readable: false, failure: { ok: false, reason: "blocked" } },
    { ...state, active: { ...other.active, draft: startSession({ sessionId: "otra", startedAt: time }) } },
  ] satisfies MethodState[]) {
    const { client, active } = pausedEditor();
    purgeEdit(client, publication);
    purgeEdit(client, publication);
    assert.equal(pendingEdit(client, active), undefined);
    assert.equal(editGeneration(client), 1);
    assert.equal(active.draft.positions[1].adjustment?.weightKg, "62,");
  }
  assert.equal(pendingEdit(other.client, other.active), other.edit);
  other.client.current = () => false;
  purgeEdit(other.client, other.snapshot);
  assert.equal(editGeneration(other.client), 1);
});

test("un resultado tardío no retira una edición posterior de la misma sesión", () => {
  const { active, client, input, edit } = pausedEditor();
  const newer = rememberEdit(client, active, { ...input, adjustment: { weightKg: "64," } });
  assert.ok(newer);
  forgetEdit(client, edit);
  assert.equal(pendingEdit(client, active), newer);
  forgetEdit(client, newer);
  assert.equal(pendingEdit(client, active), undefined);
});

test("una aproximación no adelanta el trabajo previsto y una libre no tiene denominador", () => {
  const target = { reps: 8, seconds: null, weightKg: 60, rir: null, restSec: 90 };
  const initial = startSession({ sessionId: id, startedAt: time, dayId: "a", plan: {
    origin: "manual", plan: { planId: "plan", version: 1 }, parentVersion: 0, acceptedAt: time, profileRev: null,
    rulesVersion: "reglas@2", catalogVersion: "catalogo@1", reasons: [],
    days: [{ dayId: "a", name: "Día A", slots: Array.from({ length: 12 }, (_, i) => ({
      slotId: "p" + i, ordinal: i + 1, kind: i % 3 ? "work" : "warmup", variant: "press_banca",
      unit: "reps", loadMode: "total", target,
    })) }],
  } });
  const warm = registerSet(initial, "p0", time, false);
  assert.equal(progressText(initial, initial.positions[0]), "Aproximación · 0 de 8 series hechas");
  assert.equal(progressText(warm, warm.positions[1]), "Trabajo · 0 de 8 series hechas");
  assert.equal(reviewWork(undoSet(warm, "p0")).covered, 0);
  const partial = setPositionState(registerSet(warm, "p1", time, false), "p2", "skipped");
  assert.equal(progressText(partial, partial.positions[3]), "Aproximación · 1 de 8 series hechas");
  const free = registerSet(sample(), "s0", time, true);
  assert.equal(progressText(free, free.positions[1]), "Trabajo · 1 serie hecha");
});

test("la acción y el pendiente usan el inicio de la libre y conservan el tipo sin número en legado", () => {
  const draft = registerSet(sample(), "s1", time, false);
  const closure = closeSession(draft, { closedAt: time });
  const row = closure.positions[1];
  assert.equal(positionLabel(draft, row, true), "serie 2");
  assert.equal(positionLabel(closure, row), "Serie 2");
  assert.equal(positionLabel({ ...closure, start: { ...closure.start, rulesVersion: null } }, row), "Serie");
});

test("la fecha del cierre exige la reserva activa de la misma cita, versión y día", () => {
  const plan = { planId: "plan", version: 1 };
  const reserved = { occurrenceId: "segunda", plan, dayId: "a", date: "2027-01-06" };
  const next = { ...reserved, occurrenceId: "tercera", date: "2027-01-13" };
  const current: CurrentPlan = {
    rev: 1, data: {
      origin: "manual", plan, parentVersion: 0, acceptedAt: time, profileRev: null,
      rulesVersion: "reglas@2", catalogVersion: "catalogo@1", reasons: [],
      days: [{ dayId: "a", name: "Día A", slots: [{
        slotId: "s1", ordinal: 1, kind: "work", variant: "press_banca", unit: "reps", loadMode: "total",
        target: { reps: 8, seconds: null, weightKg: 60, rir: null, restSec: 90 },
      }] }],
    },
    occurrences: [next, reserved],
    agenda: { anchorDate: "2026-12-30", states: [
      { occurrenceId: "segunda", status: "available" }, { occurrenceId: "tercera", status: "available" },
    ] },
    reservations: [{ occurrenceId: "segunda", phase: "active" }],
  };
  const { start } = startOccurrence(reserved, current.data, { sessionId: id, startedAt: "2026-12-29T23:05:00Z" });
  assert.equal(start.habitDate, "2026-12-30");
  assert.equal(reservedDate(start, current), "2027-01-06");
  assert.equal(reservedDate(sample().start, current), null);
  assert.equal(reservedDate(start, { ...current, occurrences: [next] }), null);
  assert.equal(reservedDate(start, { ...current, reservations: [{ occurrenceId: "segunda", phase: "pending" }] }), null);
  assert.equal(reservedDate(start, { ...current, agenda: { ...current.agenda,
    states: [{ occurrenceId: "segunda", status: "completed" }] } }), null);
  for (const other of [{ dayId: "b" }, { plan: { ...plan, version: 2 } }, { plan: { ...plan, planId: "otro" } }]) {
    assert.equal(reservedDate(start, { ...current, occurrences: [{ ...reserved, ...other }] }), null);
  }
});

test("el esfuerzo visible distingue cero, falta de dato, práctica y objetivo confirmado en bloque", () => {
  const draft = sample();
  const first = draft.positions[0];
  assert.equal(showEffort(first, false), false);
  assert.equal(showEffort(first, true), true);
  assert.equal(showEffort({ ...first, unit: "seconds", target: null, proposal: null }, true), false);
  const cleared = registerSet(adjustPosition(draft, "s0", { rir: "" }), "s0", time, true);
  assert.match(recordedText(cleared.positions[0]), /Objetivo RIR 2 · RIR percibido sin dato/);
  const zero = registerSet(adjustPosition(cleared, "s1", { rir: "0" }), "s1", time, true);
  const text = recordedText({ ...zero.positions[1], perceived: { answer: "at_least", rir: 4, answeredAt: time } });
  assert.match(text, /RIR percibido 0 · Objetivo RIR 2 · Práctica · 4 o más/);
  const bulk = closeSession(zero, { closedAt: time, confirm: ["s2"] });
  const target = recordedText(bulk.positions[2]);
  assert.match(target, /Objetivo RIR 2 · confirmado en bloque/);
  assert.doesNotMatch(target, /informado|percibido/);
});

test("elegir un cierre por su ID con otra sesión activa solo permite consultar la copia correspondiente", () => {
  const frozen = closeSession(sample(), { closedAt: time, confirm: ["s1"] });
  const other = startSession({ sessionId: "active", startedAt: time });
  const active = { rev: 1, draft: other, openRestAfter: null, selection: null };
  const selected = { ...operation, frozen };
  const current = { ...state, active, pending: [{ ...operation, opId: "different" }, selected] };
  assert.equal(pendingClosure(current, "one"), selected);
  assert.equal(mayRetry(current, selected), false);
  assert.equal(pendingClosure(current, "unknown"), undefined);
  assert.equal(pendingClosure({ ...current, readable: false }, "one"), undefined);
  assert.equal(pendingClosure({ ...current, pending: [{ ...selected, resourceId: "foreign" }] }, "one"), undefined);
  assert.equal(pendingClosure({ ...current, pending: [], summaries: [selected] }, "one"), undefined);
});

test("el acuse sin lectura efectiva nunca es un resumen y el reintento exige permiso sobre la misma revisión", () => {
  assert.equal(mayRetry(state, operation), true);
  assert.equal(mayRetry(state, { ...operation, rev: 2 }), false);
  assert.equal(mayRetry({ ...state, writable: false }, operation), false);
  const ack: Operation = { ...operation, state: "acknowledged" };
  const received = { ...state, pending: [ack] };
  assert.equal(mayRetry(received, ack), false);
  assert.equal(closureDestination(received, ack, id), "pending");
  assert.equal(closureDestination(received, { ...ack, opId: "other" }, id), null);
  assert.equal(closureDestination(received, { ...ack, rev: 2 }, id), null);
  const completed: Operation = { ...ack, state: "confirmed", current: { sessionId: id, rev: 1, state: "completed",
    data: { provenance: "method", closure: closeSession(sample(), { closedAt: time, confirm: ["s1"] }) } } };
  const confirmed = { ...state, pending: [], summaries: [completed] };
  assert.equal(closureDestination(confirmed, completed, id), "summary");
  assert.equal(closureDestination({ ...confirmed, active: { rev: 1, draft: sample(), openRestAfter: null, selection: null } },
    completed, id), null);
  const voided: Operation = { ...completed, current: { sessionId: id, rev: 2, state: "voided", data: null } };
  assert.equal(closureDestination({ ...confirmed, summaries: [voided] }, voided, id), null);
});
