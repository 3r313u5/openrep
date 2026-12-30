import assert from "node:assert/strict";
import { test } from "node:test";
import type { MethodClient, MethodState } from "../../lib/method-client/types.ts";
import { manualPlan } from "../../lib/method/plan.ts";
import { currentPlanEdit, hasPendingPlanEdit, observePendingPlanEdit, purgePlanEdit, replacePlanEdit } from "./plan-edit.ts";

function visit() {
  const state: MethodState = {
    status: "ready", guest: false, readable: true, writable: true, activityRevision: 0, agendaRevision: 0,
    active: null, pending: [], summaries: [], preferences: { practice: false, achievements: true, challenges: true },
  };
  let live = true;
  const client = { getSnapshot: () => state, current: () => live } as MethodClient;
  return { client, state, leave: () => { live = false; purgePlanEdit(client, state); } };
}

const origin = manualPlan("p", 1, null);
const first = { origin, draft: { ...origin, weeklyFrequency: 2 } };
const second = { origin, draft: { ...origin, weeklyFrequency: 3 } };

test("Solo notifica al cambiar de edición, nunca expone datos y una decisión anterior no la retira", () => {
  const { client } = visit();
  const events: boolean[] = [];
  const off = observePendingPlanEdit(client, (...args) => {
    assert.equal(args.length, 0);
    events.push(hasPendingPlanEdit(client));
  });
  assert(replacePlanEdit(client, undefined, first));
  assert(replacePlanEdit(client, first, first));
  assert(replacePlanEdit(client, first, second));
  assert(!replacePlanEdit(client, first));
  assert.equal(currentPlanEdit(client), second);
  assert(replacePlanEdit(client, second));
  off();
  assert(replacePlanEdit(client, undefined, first));
  assert.deepEqual(events, [true, true, false]);
});

test("Espera y consulta conservan la edición. Revocar lectura o cambiar de visita la invalida", () => {
  const { client, state, leave } = visit();
  assert(replacePlanEdit(client, undefined, first));
  state.status = "loading";
  state.readable = state.writable = false;
  purgePlanEdit(client, state);
  assert(hasPendingPlanEdit(client));
  assert.equal(currentPlanEdit(client), undefined);
  state.status = "ready";
  state.readable = true;
  purgePlanEdit(client, state);
  assert.equal(currentPlanEdit(client), first);
  state.readable = false;
  purgePlanEdit(client, state);
  state.readable = true;
  assert(!hasPendingPlanEdit(client));
  assert(replacePlanEdit(client, undefined, second));
  leave();
  assert(!hasPendingPlanEdit(client));
  assert(!replacePlanEdit(client, undefined, first));
  assert(!hasPendingPlanEdit(visit().client));
});

test("Una lectura interrumpida no borra el contenido. La caducidad lo purga una sola vez", () => {
  const { client, state } = visit();
  const other = visit();
  let changes = 0;
  assert(replacePlanEdit(client, undefined, first));
  assert(replacePlanEdit(other.client, undefined, second));
  const stop = observePendingPlanEdit(client, () => { changes++; });
  state.readable = false;
  state.failure = { ok: false, reason: "uncertain" };
  purgePlanEdit(client, state);
  assert.equal(currentPlanEdit(client), undefined);
  assert(hasPendingPlanEdit(client));
  assert(!replacePlanEdit(client, first));
  assert.equal(changes, 0);
  state.failure = { ok: false, reason: "unauthorized" };
  purgePlanEdit(client, state);
  purgePlanEdit(client, state);
  state.readable = true;
  state.failure = undefined;
  assert.equal(changes, 1);
  assert.equal(currentPlanEdit(client), undefined);
  assert.equal(currentPlanEdit(other.client), second);
  stop();
});
