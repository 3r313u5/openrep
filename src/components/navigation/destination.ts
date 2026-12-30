import type { MethodState, Operation } from "../../lib/method-client/types.ts";
import type { LiveDraft } from "../../lib/live-session.ts";

export type Detail = { kind: "pending" | "summary"; opId: string; rev: number };

/** Una revisión posterior de la misma sesión puede abrir la comparación de versiones. */
export function recoveredSession(state: Pick<MethodState, "status" | "failure" | "readable" | "active">,
  sessionId: string, rev: number) {
  return state.status === "ready" && !state.failure && state.readable &&
    state.active?.draft.start.sessionId === sessionId && state.active.rev >= rev;
}

/** No basta un id de la visita anterior, un recibo, o una lectura que todavía esté incompleta. */
export function closureDetail(state: Pick<MethodState, "status" | "active" | "readable" | "pending" | "summaries">,
  kind: Detail["kind"], opId: string): Detail | undefined {
  if (state.status !== "ready" || !state.readable || (state.active && kind === "summary")) return;
  const matches = (item: Operation) => item.opId === opId && item.kind === "POST /closures";
  const pending = state.pending.find(matches);
  const op = kind === "pending" ? pending : state.summaries.find(matches);
  if (!op) return;
  if (kind === "summary" && (pending || (op.state !== "local" && op.state !== "confirmed") ||
    op.current?.state !== "completed" || op.current.sessionId !== op.resourceId)) return;
  return { kind, opId, rev: op.rev };
}

type Mode = "method" | "compatible" | "frozen" | "adopt" | "recover" | "unreadable";

/** Un fallo de capacidades o una copia del método sin lector no permiten arrancar v1. */
export function sessionSource(state: Pick<MethodState,
  "guest" | "status" | "readable" | "failure" | "active" | "pending" | "summaries" | "previous">) {
  if (state.guest) return "local";
  if (state.status !== "ready" || state.failure) return "blocked";
  if (state.readable) return "method";
  return state.active || state.pending.length || state.summaries.length || state.previous ? "blocked" : "legacy";
}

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
