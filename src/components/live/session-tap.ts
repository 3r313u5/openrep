import type { MouseEvent } from "react";

/** Un dedo puede caer sobre otro botón cuando cambia la guía o aparece la barra de descanso. */
const BOUNCE_MS = 600;
const FINGER_RADIUS_PX = 24;

export interface SessionTap {
  control: "set" | "undo" | "back" | "skip" | "extend";
  at: number;
  point: { x: number; y: number } | null;
}

export type SessionClick = (
  event: MouseEvent<HTMLButtonElement>, control: SessionTap["control"], action: () => void,
) => void;

export function isRepeatedTap(previous: SessionTap | null, next: SessionTap): boolean {
  if (!previous || next.at - previous.at >= BOUNCE_MS) return false;
  // Registrar y deshacer conservan su protección original, incluso sin descanso.
  // En cambio, pulsar varias veces +15 s en el mismo botón sigue siendo válido.
  if (previous.control === "set" && next.control === "set") return true;
  if (previous.control === "extend" && next.control === "extend") return false;
  if (!previous.point || !next.point) return false;
  return Math.hypot(previous.point.x - next.point.x, previous.point.y - next.point.y) <= FINGER_RADIUS_PX;
}
