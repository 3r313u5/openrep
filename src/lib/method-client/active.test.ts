import assert from "node:assert/strict";
import test from "node:test";
import { addPosition, adjustPosition, registerSet, startSession } from "../method/session.ts";
import { correctActiveSet, freeze } from "./active.ts";
import type { ActiveSession } from "./types.ts";

const startedAt = "2026-12-29T22:58:00Z";
const at = "2026-12-29T23:10:00Z";

function active(): ActiveSession {
  const draft = startSession({ sessionId: "cafecafe-0000-4000-8000-000000000001", startedAt });
  const first = addPosition(draft, { slotId: "p1", ordinal: 1, kind: "work", variant: "press_banca",
    unit: "reps", loadMode: "total", target: { weightKg: 0, reps: 10, seconds: null, rir: 2, restSec: 60 } });
  return { draft: first, rev: 1, selection: null, openRestAfter: null };
}

test("corregir sin editar RIR conserva el visible, la hora y el descanso sin tocar el original", () => {
  const draft = registerSet(adjustPosition(active().draft, "p1", { rir: "1" }), "p1", at, true);
  const edit = { type: "correct", id: "p1", adjustment: { weightKg: "62,5" }, rirVisible: false } as const;
  const next = correctActiveSet(draft, edit);
  assert.deepEqual(next.positions[0].done, { ...draft.positions[0].done, weightKg: 62.5 });
  assert.deepEqual(next.rest, draft.rest);
  assert.throws(() => correctActiveSet(draft, { ...edit, adjustment: { weightKg: "62," } }));
  assert.equal(draft.positions[0].done?.weightKg, 0);
});

test("un cierre parcial no acepta texto sin registrar ni lo convierte en confirmación", () => {
  const saved = active();
  const draft = adjustPosition(saved.draft, "p1", { weightKg: "62," });
  const editing = { ...saved, draft };
  assert.throws(() => freeze(editing, { confirmEmpty: true }, at));
  assert.throws(() => freeze(editing, { confirm: ["p1"], excludeEdits: ["p1"] }, at));
  assert.throws(() => freeze(editing, { excludeEdits: ["p1"] }, at));
  const closure = freeze(editing, { excludeEdits: ["p1"], confirmEmpty: true }, at);
  assert.equal(closure.mode, "empty");
  assert.equal(closure.positions[0].done, null);
  assert.deepEqual(editing.draft.positions[0].adjustment, { weightKg: "62," });
});

test("separar conserva el cero y la fecha inicial, sin copiar el RIR como percepción", () => {
  const saved = active();
  const draft = registerSet(saved.draft, "p1", at, false);
  const individual = freeze({ ...saved, draft }, {}, at);
  assert.equal(individual.start.habitDate, "2026-12-29");
  assert.equal(individual.positions[0].done?.weightKg, 0);
  assert.equal(individual.positions[0].done?.rir, null);
  assert.equal(individual.positions[0].perceived, null);
  const inBulk = freeze(saved, { confirm: ["p1"] }, at);
  assert.equal(inBulk.positions[0].done?.rirSource, "bulk_target");
  assert.equal(inBulk.positions[0].perceived, null);
});
