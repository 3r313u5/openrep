import assert from "node:assert/strict";
import { test } from "node:test";

import { isRepeatedTap } from "../components/live/session-tap.ts";
import type { SessionTap } from "../components/live/session-tap.ts";

const tap = (control: SessionTap["control"], at: number, x = 225): SessionTap =>
  ({ control, at, point: { x, y: 800 } });

test("Al cambiar el botón bajo el dedo, la sesión filtra el rebote hasta los 600 ms", () => {
  for (const [from, to] of [
    ["entry", "set"], ["entry", "skip"], ["entry", "extend"], ["remove", "remove"],
    ["back", "set"], ["skip", "set"], ["set", "skip"], ["set", "extend"],
  ] as const) {
    const first = tap(from, 0);
    assert.equal(isRepeatedTap(null, first), false);
    for (const ms of [40, 100, 150, 250, 400, 599]) {
      assert.equal(isRepeatedTap(first, tap(to, ms, 228)), true, `${from} → ${to} en ${ms} ms`);
    }
    assert.equal(isRepeatedTap(first, tap(to, 600)), false);
  }
});

test("El mismo botón principal conserva la protección incluso al registrar sin descanso", () => {
  assert.equal(isRepeatedTap(tap("set", 200), tap("set", 350, 50)), true);
  assert.equal(isRepeatedTap(tap("set", 200), tap("set", 800)), false);
});

test("Se permiten acciones rápidas en otros controles, extensiones repetidas y activaciones sin puntero", () => {
  assert.equal(isRepeatedTap(tap("entry", 0), tap("set", 150, 260)), false);
  assert.equal(isRepeatedTap({ ...tap("entry", 0), point: null }, tap("set", 150)), false);
  assert.equal(isRepeatedTap(tap("entry", 0), { ...tap("set", 150), point: null }), false);
  assert.equal(isRepeatedTap(tap("set", 0), tap("skip", 150, 320)), false);
  assert.equal(isRepeatedTap(tap("set", 0), tap("undo", 150, 110)), false);
  assert.equal(isRepeatedTap(tap("extend", 0), tap("extend", 150)), false);
  assert.equal(isRepeatedTap({ ...tap("skip", 0), point: null }, tap("set", 150)), false);
  assert.equal(isRepeatedTap(tap("back", 0), { ...tap("set", 150), point: null }), false);
});
