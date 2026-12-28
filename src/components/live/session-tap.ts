import { useRef } from "react";
import type { MouseEvent, MouseEventHandler } from "react";

/** Un dedo puede caer sobre otro botón al cambiar de vista o aparecer la barra de descanso. */
const BOUNCE_MS = 600;
const FINGER_RADIUS_PX = 24;

export interface SessionTap {
  control: "entry" | "set" | "undo" | "back" | "skip" | "extend" | "remove";
  at: number;
  point: { x: number; y: number } | null;
}

export type SessionClick = (
  event: MouseEvent<HTMLButtonElement>, control: SessionTap["control"], action: () => void,
) => void;

export interface SessionTaps {
  onEntry: MouseEventHandler<HTMLElement>;
  sessionClick: SessionClick;
}

function tapFrom(event: MouseEvent<HTMLElement>, control: SessionTap["control"]): SessionTap {
  return {
    control,
    at: performance.now(),
    // El teclado y los lectores de pantalla no tienen punto de toque.
    point: event.detail === 0 ? null : { x: event.clientX, y: event.clientY },
  };
}

/** Una referencia por cuenta, compartida entre la portada, el selector y la tarjeta. */
export function useSessionTaps(): SessionTaps {
  const lastTap = useRef<SessionTap | null>(null);
  return {
    // La navegación y el envío nativo del formulario no se retrasan ni se cancelan.
    onEntry(event) {
      lastTap.current = tapFrom(event, "entry");
    },
    sessionClick(event, control, action) {
      const tap = tapFrom(event, control);
      if (isRepeatedTap(lastTap.current, tap)) return;
      lastTap.current = tap;
      action();
    },
  };
}

export function isRepeatedTap(previous: SessionTap | null, next: SessionTap): boolean {
  if (!previous || next.at - previous.at >= BOUNCE_MS) return false;
  // Registrar y deshacer conservan su protección original, incluso sin descanso.
  // En cambio, pulsar varias veces +15 s en el mismo botón sigue siendo válido.
  if (previous.control === "set" && next.control === "set") return true;
  if (previous.control === "extend" && next.control === "extend") return false;
  if (!previous.point || !next.point) return false;
  return Math.hypot(previous.point.x - next.point.x, previous.point.y - next.point.y) <= FINGER_RADIUS_PX;
}
