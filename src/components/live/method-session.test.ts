import assert from "node:assert/strict";
import test from "node:test";
import type { MethodState, Operation } from "../../lib/method-client/types.ts";
import { addPosition, adjustPosition, closeSession, postponePosition, registerSet, setPositionState,
  startSession, undoSet } from "../../lib/method/session.ts";
import { closureDestination, endsPracticeExercise, fieldText, lastRegistered, mayRetry, practiceVariant,
  validateFields } from "./method-session.ts";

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
