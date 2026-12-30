import assert from "node:assert/strict";
import test from "node:test";
import type { MethodState, Operation } from "../../lib/method-client/types.ts";
import { addPosition, adjustPosition, closeSession, postponePosition, registerSet, setPositionState,
  startSession, undoSet } from "../../lib/method/session.ts";
import { closureDestination, endsPracticeExercise, fieldText, lastRegistered, mayRetry, pendingClosure, practiceVariant,
  progressText, reviewWork, validateFields } from "./method-session.ts";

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
