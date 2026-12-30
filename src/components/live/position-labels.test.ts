import assert from "node:assert/strict";
import test from "node:test";
import type { PlanSlot, SessionPosition } from "../../lib/method/contracts.ts";
import { addPosition, closeSession, postponePosition, registerSet, setPositionState, startSession,
  substitutePosition } from "../../lib/method/session.ts";
import { planPositionLabel, sessionPositionLabel } from "./position-labels.ts";

const time = "2026-12-29T18:00:00Z";
const start = { sessionId: "bbbbbbbb-1111-4000-8000-000000000000", startedAt: time };
const slots: PlanSlot[] = [4, 1, 3, 2].map(ordinal => ({
  ordinal, slotId: "p" + ordinal, kind: ordinal % 2 ? "warmup" : "work",
  variant: ordinal < 3 ? "press_banca" : "remo_con_barra", unit: "reps", loadMode: "total",
  target: { weightKg: ordinal % 2 ? 20 : 60, reps: 10, seconds: null, rir: null, restSec: 90 },
}));
const expected = ["Aproximación 1", "Serie 1", "Aproximación 2", "Serie 2"];

function session() {
  return startSession({ ...start, dayId: "a", plan: {
    origin: "manual", plan: { planId: "plan", version: 1 }, parentVersion: 0, acceptedAt: time, profileRev: null,
    rulesVersion: "reglas@2", catalogVersion: "catalogo@1", reasons: [],
    days: [{ dayId: "a", name: "Día A", slots }],
  } });
}

test("el día completo conserva las dos secuencias por ordinal aunque cambie el ejercicio", () => {
  const before = structuredClone(slots);
  assert.deepEqual(expected.map((_, i) => planPositionLabel(slots, "p" + (i + 1))), expected);
  assert.deepEqual(slots, before);
});

test("el borrador y el cierre conservan la numeración al apartar, omitir, quitar, sustituir y añadir", () => {
  let draft = postponePosition(session(), "p1");
  draft = setPositionState(draft, "p1", "removed");
  draft = setPositionState(draft, "p2", "skipped");
  draft = substitutePosition(draft, "p4", { ...slots[0], variant: "curl_barra" });
  draft = registerSet(draft, "p4", time, false);
  draft = addPosition(draft, { ...slots[0], slotId: "x" });
  const closure = closeSession(draft, { closedAt: time });
  for (const positions of [draft.positions, [...closure.positions].reverse()]) {
    const before = structuredClone(positions);
    assert.deepEqual(["p1", "p2", "p3", "p4", "x"].map(id => sessionPositionLabel(positions, id)),
      [...expected, "Extra 1"]);
    assert.deepEqual(positions, before);
  }
});

test("una sesión libre distingue sus extras y una fila heredada carece de número de plan", () => {
  const free = addPosition(startSession(start), slots[0]);
  const more = addPosition(free, slots[3]);
  assert.equal(sessionPositionLabel(more.positions, "p2"), "Extra 2");
  const legacy: SessionPosition = { ...free.positions[0], positionId: "v1:0", target: null, proposal: null };
  assert.equal(sessionPositionLabel([legacy], "v1:0"), null);
});

test("una referencia ausente, repetida o sin orden inequívoco no recibe un número", () => {
  const { positions } = session();
  assert.equal(sessionPositionLabel(positions, "otra"), null);
  assert.equal(sessionPositionLabel([...positions, positions[0]], "p1"), null);
  assert.equal(sessionPositionLabel([{ ...positions[0], slotId: null }], "p1"), null);
  assert.equal(planPositionLabel(slots, ""), null);
  assert.equal(planPositionLabel([...slots, { ...slots[0], slotId: "otra" }], "p4"), null);
});
