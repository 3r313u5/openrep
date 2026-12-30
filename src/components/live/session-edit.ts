import type { ActiveSession, MethodClient, MethodState, Selection } from "@/lib/method-client/types";
import type { PositionAdjustment, SessionPosition } from "@/lib/method/contracts";

type EditClient = Pick<MethodClient, "current" | "getSnapshot">;
export type Input = { adjustment: PositionAdjustment | null; selection: Selection };
type Origin = Pick<SessionPosition, "variant" | "unit" | "loadMode" | "kind" | "adjustment">;
export type PendingEdit = {
  sessionId: string;
  rev: number;
  selection: Selection | null;
  origin: Origin;
  input: Input;
  failed: boolean;
  paused: boolean;
};

// Workspace crea un cliente por titular y generación. No se conserva el borrador completo.
const edits = new WeakMap<EditClient, PendingEdit>();
const invalidations = new WeakMap<EditClient, number>();
export const editGeneration = (client: EditClient) => invalidations.get(client) ?? 0;
export const same = (left: unknown, right: unknown) => left === right || JSON.stringify(left) === JSON.stringify(right);

export function readableCopy(state: MethodState) {
  return state.status === "ready" && state.readable && !state.failure ? state.active : null;
}

export function denied(state: MethodState) {
  const { status, readable, failure } = state;
  // Solo la publicación de capacidades. Un bloqueo de operación o deduplicación no revoca la lectura.
  return status === "ready" && !readable && (!failure || failure.reason === "unauthorized" ||
    failure.reason === "mismatch" || (failure.reason === "blocked" && !failure.code));
}

export function purgeEdit(client: EditClient, state: MethodState) {
  const edit = edits.get(client);
  if (!edit) return;
  const active = readableCopy(state);
  if (!client.current() || denied(state) || (state.status === "ready" && !state.failure &&
    state.active?.draft.start.sessionId !== edit.sessionId)) {
    edits.delete(client);
    // Dos publicaciones rápidas pueden no producir dos renders.
    invalidations.set(client, editGeneration(client) + 1);
  } else if (active && !state.writable) {
    edit.paused = true;
  }
}

export function pendingEdit(client: EditClient, active: ActiveSession) {
  const edit = edits.get(client);
  if (!edit || !client.current() || edit.sessionId !== active.draft.start.sessionId ||
    !same(readableCopy(client.getSnapshot()), active)) return;
  return edit;
}

/** Cuenta consulta al salir, también después de desmontar el editor. No expone el texto. */
export function hasPendingEdit(client: MethodClient): boolean {
  const edit = edits.get(client);
  if (!edit || !client.current()) return false;
  const state = client.getSnapshot();
  if (denied(state)) return false;
  // Un bloqueo de lectura no acredita ni la copia ni el fin del entrenamiento.
  if (state.status !== "ready" || state.failure) return true;
  if (state.active?.draft.start.sessionId !== edit.sessionId) return false;
  const row = state.active.draft.positions.find(p => p.positionId === edit.input.selection.positionId);
  // El cursor puede cambiar sin poner en riesgo valores ya guardados.
  return row?.state !== "pending" || row.variant !== edit.origin.variant || row.unit !== edit.origin.unit ||
    row.loadMode !== edit.origin.loadMode || row.kind !== edit.origin.kind || !same(row.adjustment, edit.input.adjustment);
}

export function rememberEdit(client: EditClient, active: ActiveSession, input: Input) {
  const row = active.draft.positions.find(p => p.positionId === input.selection.positionId);
  if (!row || row.state !== "pending" || !client.current()) return;
  const state = client.getSnapshot();
  const sessionId = active.draft.start.sessionId;
  if (readableCopy(state)?.draft.start.sessionId !== sessionId) return;
  const { variant, unit, loadMode, kind, adjustment } = row;
  const edit = { sessionId, rev: active.rev, selection: active.selection, input, origin: { variant, unit, loadMode, kind, adjustment },
    failed: false, paused: !state.writable };
  edits.set(client, edit);
  return edit;
}

export function forgetEdit(client: EditClient, edit?: PendingEdit) {
  if (edits.get(client) === edit) edits.delete(client);
}

export function matchesBase(edit: PendingEdit, active: ActiveSession) {
  const row = active.draft.positions.find(p => p.positionId === edit.input.selection.positionId);
  const { origin } = edit;
  return active.draft.start.sessionId === edit.sessionId && active.rev === edit.rev && same(active.selection, edit.selection) &&
    row?.state === "pending" && row.variant === origin.variant && row.unit === origin.unit &&
    row.loadMode === origin.loadMode && row.kind === origin.kind && same(row.adjustment, origin.adjustment);
}

export function includesInput(active: ActiveSession, input: Input) {
  const row = active.draft.positions.find(p => p.positionId === input.selection.positionId);
  return row?.state === "pending" && same(row.adjustment, input.adjustment) && same(active.selection, input.selection);
}
