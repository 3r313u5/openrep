import type { MethodClient, MethodState } from "../../lib/method-client/types.ts";
import type { PlanDraft, ResourceRead } from "../../lib/method/contracts.ts";
import type { DraftConflict } from "./conflicts.ts";

/** Solo se conserva la edición que se perdería al salir. El cliente delimita la visita y el titular. */
export type PlanEdit = {
  draft: PlanDraft;
  origin: PlanDraft;
  basis?: ResourceRead<PlanDraft>;
  attempt?: DraftConflict;
  dayId?: string;
};

const edits = new WeakMap<MethodClient, PlanEdit>();
const observers = new WeakMap<MethodClient, Set<() => void>>();

function expired(client: MethodClient, state: MethodState) {
  if (!client.current()) return true;
  const reason = state.failure?.reason;
  if (reason === "unauthorized" || reason === "mismatch") return true;
  // Un fallo transitorio de lectura no acredita la retirada del permiso.
  return state.status === "ready" && !state.readable && (!state.failure ||
    (reason === "blocked" && !state.failure.code));
}

export function hasPendingPlanEdit(client: MethodClient): boolean {
  return edits.has(client) && !expired(client, client.getSnapshot());
}

export function observePendingPlanEdit(client: MethodClient, notify: () => void): () => void {
  const listeners = observers.get(client) ?? new Set();
  listeners.add(notify);
  observers.set(client, listeners);
  return () => { listeners.delete(notify); };
}

function publish(client: MethodClient, value?: PlanEdit) {
  if (value) edits.set(client, value);
  else edits.delete(client);
  observers.get(client)?.forEach(notify => notify());
}

export function purgePlanEdit(client: MethodClient, state: MethodState): void {
  if (edits.has(client) && expired(client, state)) publish(client);
}

export function currentPlanEdit(client: MethodClient) {
  const state = client.getSnapshot();
  if (state.status === "ready" && state.readable && !expired(client, state)) return edits.get(client);
}

// Solo tras una modificación del borrador, nunca por entrada de texto, foco o navegación.
// La identidad exacta impide que una decisión o lectura tardía retire una edición posterior.
export function replacePlanEdit(client: MethodClient, seen: PlanEdit | undefined, next?: PlanEdit): boolean {
  const state = client.getSnapshot();
  if (state.status !== "ready" || !state.readable || expired(client, state) || edits.get(client) !== seen) return false;
  if (seen !== next) publish(client, next);
  return true;
}
