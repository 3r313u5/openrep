import type { MethodState, Operation } from "../../lib/method-client/types.ts";
import type { LiveDraft } from "../../lib/live-session.ts";

export type Detail = { kind: "pending" | "summary"; opId: string; rev: number };

/** No basta un id de la visita anterior, un recibo, o una lectura que todavía esté incompleta. */
export function closureDetail(state: Pick<MethodState, "status" | "active" | "readable" | "pending" | "summaries">,
  kind: Detail["kind"], opId: string): Detail | undefined {
  if (state.status !== "ready" || !state.readable || state.active) return;
  const matches = (item: Operation) => item.opId === opId && item.kind === "POST /closures";
  const pending = state.pending.find(matches);
  const op = kind === "pending" ? pending : state.summaries.find(matches);
  if (!op) return;
  if (kind === "summary" && (pending || (op.state !== "local" && op.state !== "confirmed") ||
    op.current?.state !== "completed" || op.current.sessionId !== op.resourceId)) return;
  return { kind, opId, rev: op.rev };
}

type Mode = "method" | "compatible" | "frozen" | "adopt" | "recover" | "unreadable";

/** La copia original de un activo trasladado nunca vuelve a ser un segundo editor. */
export function sessionMode(state: Pick<MethodState, "status" | "previous" | "readable" | "active" | "pending" | "failure">,
  draft: LiveDraft["status"] | undefined, unreadable: boolean): Mode {
  if (state.active) return state.readable || state.status === "blocked" ? "method" : "recover";
  if (state.previous === "changed") return "recover";
  if (draft === "finishing") return "frozen";
  if (unreadable) return state.previous ? "recover" : "unreadable";
  if (state.status !== "ready") return "recover";
  if (!state.readable) return state.failure || state.pending.length || state.previous ? "recover" : "compatible";
  if (draft === "active" && state.previous !== "adopted") return "adopt";
  return "method";
}
