/**
 * Cálculos puros del reloj de descanso. No usa React ni `Date.now()`: recibe el instante, así que
 * se prueba sin esperar (ver `src/lib/wake-lock.test.ts`).
 *
 * El descanso se guarda como una marca absoluta (`endsAt`), no como un contador: por eso no deriva
 * al recargar ni en segundo plano.
 */

/** Descanso en curso tal y como lo guarda el borrador. */
export interface RestLike {
  endsAt: string;
}

export type RestPhase = "running" | "done";

export interface RestView {
  phase: RestPhase;
  /** Milisegundos que faltan; 0 si ya acabó. Nunca negativo. */
  remainingMs: number;
  /** Milisegundos desde que acabó; 0 mientras corre. */
  overdueMs: number;
}

/** Margen en el que un final se considera «reciente» (el reloj late cada segundo). */
export const FRESH_END_MS = 2500;

/** `null` si la marca del descanso no es una fecha legible. */
export function restView(rest: RestLike | null | undefined, nowMs: number): RestView | null {
  if (!rest) return null;
  const ends = Date.parse(rest.endsAt);
  if (!Number.isFinite(ends) || !Number.isFinite(nowMs)) return null;
  const remainingMs = Math.max(0, ends - nowMs);
  return remainingMs > 0
    ? { phase: "running", remainingMs, overdueMs: 0 }
    : { phase: "done", remainingMs: 0, overdueMs: Math.max(0, nowMs - ends) };
}

/** «1:30» para la cuenta atrás. Redondea hacia arriba: «0:00» solo se ve cuando ya ha acabado. */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil((Number.isFinite(ms) ? ms : 0) / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/** «1:20» de un tiempo ya transcurrido (redondea hacia abajo). */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** Texto visible del descanso. */
export function restLabel(view: RestView): string {
  return view.phase === "running"
    ? formatClock(view.remainingMs)
    : view.overdueMs < 1000
      ? "Descanso terminado"
      : `Descanso terminado hace ${formatElapsed(view.overdueMs)}`;
}

/**
 * ¿Hay que avisar (vibrar) ahora? Solo si **se ha visto** acabar el descanso: la lectura anterior
 * lo tenía en marcha y esta ya no, y el final es reciente. Si se vuelve de segundo plano mucho
 * después del final, o si el descanso ya estaba terminado al montar, no se vibra otra vez.
 */
export function shouldNotifyEnd(previous: RestView | null, current: RestView | null): boolean {
  return (
    previous !== null &&
    current !== null &&
    previous.phase === "running" &&
    current.phase === "done" &&
    current.overdueMs <= FRESH_END_MS
  );
}

/** Fracción 0..1 transcurrida del descanso, para la barra de avance. `null` si no se conoce la duración. */
export function restProgress(view: RestView, totalMs: number | null): number | null {
  if (totalMs === null || !Number.isFinite(totalMs) || totalMs <= 0) return null;
  return Math.min(1, Math.max(0, 1 - view.remainingMs / totalMs));
}
