import assert from "node:assert/strict";
import { test } from "node:test";
import { manualPlan } from "../../lib/method/editor.ts";
import type { MethodClient, MethodState } from "../../lib/method-client/types.ts";
import { purgePlanEdit, replacePlanEdit } from "../method/plan-edit.ts";
import { createPlanExit } from "./plan-exit.ts";

function visit() {
  let current = true;
  const state = { status: "ready", readable: true, writable: true } as MethodState;
  const client = { getSnapshot: () => state, current: () => current } as MethodClient;
  const page = new EventTarget() as Window;
  function warning() {
    const event = new Event("beforeunload", { cancelable: true });
    Object.defineProperty(event, "returnValue", { writable: true });
    return !page.dispatchEvent(event);
  }
  const exit = createPlanExit(client);
  const origin = manualPlan("p");
  const edit = { origin, draft: { ...origin, weeklyFrequency: 2 } };
  return { client, state, exit, edit, page, warning, expire() { current = false; } };
}

test("Cuenta distingue la sustitución aunque las dos ediciones se perderían al salir", () => {
  const { client, exit, edit, page, warning } = visit();
  const stop = exit.observe(page);
  assert.equal(exit.revision(), null);
  assert(!warning());
  assert(replacePlanEdit(client, undefined, edit));
  const first = exit.revision();
  assert.notEqual(first, null);
  assert(warning());
  const next = { ...edit, draft: { ...edit.draft, weeklyFrequency: 3 } };
  assert(replacePlanEdit(client, edit, next));
  assert.notEqual(exit.revision(), first);
  assert(!replacePlanEdit(client, edit));
  assert(warning());
  assert(replacePlanEdit(client, next));
  assert.equal(exit.revision(), null);
  assert(!warning());
  stop();
});

test("el aviso se recupera al montar, persiste en pausa y comprueba la visita al dispararse", () => {
  const { client, state, exit, edit, page, warning, expire } = visit();
  assert(replacePlanEdit(client, undefined, edit));
  const stop = exit.observe(page);
  assert(warning());
  stop();
  assert(!warning());
  const again = exit.observe(page);
  state.writable = false;
  purgePlanEdit(client, state);
  assert(warning());
  expire();
  assert(!warning());
  purgePlanEdit(client, state);
  assert.equal(exit.revision(), null);
  again();
});
