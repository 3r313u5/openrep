import type {
  CompletedSession,
  LiveDraft,
  Marks,
  SessionTarget,
  SetValues,
} from "@/lib/live-session";
import type { ExerciseId } from "@/lib/training-exercises";

/**
 * Contrato entre la interfaz de la sesión en vivo (P4a) y quien la alimenta (el controlador de P2,
 * que P4b conecta en `OpenRepApp.tsx`).
 *
 * `LiveSession` no importa el controlador: recibe estas dos piezas por props. Así la interfaz
 * compila y se prueba sola, y la integración se reduce a pasar el estado del controlador y sus
 * métodos (si algún nombre difiere, el ajuste es una función de una línea en P4b).
 */

/** Estado del envío al terminar: `sending` mientras se espera, `failed` si hay que reintentar. */
export type FinishingState = "idle" | "sending" | "failed";

export interface LiveSessionState {
  /** `false` en el servidor y al hidratar: no hay nada que enseñar todavía. */
  ready: boolean;
  /** Borrador en curso de este ámbito (sin cuenta o cuenta actual), o `null`. */
  draft: LiveDraft | null;
  /** Hay algo guardado que esta versión no entiende: no se sobrescribe sin «Descartarla». */
  draftUnreadable: boolean;
  /** Lunes de la semana cuyas sesiones se enseñan (`YYYY-MM-DD`), o `null` si aún no se sabe. */
  week: string | null;
  /** Sesiones completadas (no anuladas) de esa semana. */
  weekSessions: readonly CompletedSession[];
  sessionsReady: boolean;
  /** No se pueden leer las sesiones de la cuenta (sin conexión): el mapa no las incluye. */
  sessionsOffline: boolean;
  /** El historial local está dañado: terminar queda bloqueado hasta «Guardar y sustituir». */
  historyBlocked: boolean;
  marks: Marks;
  marksReady: boolean;
  finishing: FinishingState;
  /** Por qué sigue pendiente un envío fallido (`unavailable`, `blocked`, `mismatch`, `unauthorized`, `conflict`). */
  finishIssue?: string | null;
  /** Último aviso del controlador (error del servidor, «La sesión es de otra cuenta»…). */
  message: string | null;
}

/** Resultado opcional de una acción: un `ok: false` con su motivo se enseña junto al control. */
export type ActionOutcome = void | { ok: true } | { ok: false; error: string };
type Maybe<T> = T | Promise<T>;

export interface LiveSessionActions {
  start(): Maybe<ActionOutcome>;
  addExercise(exerciseId: ExerciseId, target: SessionTarget): Maybe<ActionOutcome>;
  removeExercise(exerciseId: ExerciseId): Maybe<ActionOutcome>;
  setTarget(exerciseId: ExerciseId, target: SessionTarget): Maybe<ActionOutcome>;
  /** Un toque: registra la serie con estos valores y arranca el descanso. */
  recordSet(exerciseId: ExerciseId, values: SetValues): Maybe<ActionOutcome>;
  removeSet(index: number): Maybe<ActionOutcome>;
  extendRest(): Maybe<ActionOutcome>;
  skipRest(): Maybe<ActionOutcome>;
  /** Rellena lo pendiente con los valores del objetivo y termina, todo en una acción. */
  completeAsPlanned(): Maybe<ActionOutcome>;
  finish(): Maybe<ActionOutcome>;
  retry(): Maybe<ActionOutcome>;
  /** Descarta el borrador `draftId`: el que se confirmó, no el que haya guardado al confirmar. */
  discard(draftId: string): Maybe<ActionOutcome>;
  discardUnreadable(): Maybe<ActionOutcome>;
  voidSession(id: string): Maybe<ActionOutcome>;
  confirmReplaceHistory(): Maybe<ActionOutcome>;
}
