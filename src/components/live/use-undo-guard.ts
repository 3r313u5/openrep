import { useRef, type FocusEvent, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";

type Point = { x: number; y: number };
type Gestures = {
  onPointerDownCapture(event: PointerEvent): void;
  onKeyDownCapture(event: KeyboardEvent): void;
  onClickCapture(event: MouseEvent): void;
};
export type ReturnFromUndo = (target: HTMLElement) => void;

/** Un Deshacer no consume el siguiente gesto hasta que su resultado está en pantalla. */
export function useUndoGuard(session: Gestures) {
  const press = useRef<{ point: Point; ignore: boolean } | null>(null);
  const origin = useRef<Point | null>(null);
  const change = useRef<{ at: number; point: Point | null; focus: HTMLElement | null } | null>(null);

  function recent() {
    const last = change.current;
    return last && performance.now() - last.at < 600 ? last : null;
  }

  function beginUndo(): ReturnFromUndo {
    const point = origin.current;
    return target => {
      // Si ya había otro dedo apoyado, no puede activar lo que acaba de aparecer.
      if (press.current) press.current.ignore = true;
      change.current = { at: performance.now(), point, focus: target };
      target.focus();
    };
  }

  const gestures = {
    onPointerDownCapture(event: PointerEvent) {
      session.onPointerDownCapture(event);
      if (!event.isPrimary || event.button !== 0) return;
      const { clientX: x, clientY: y } = event;
      const previous = recent()?.point;
      const ignore = !!previous && Math.hypot(previous.x - x, previous.y - y) <= 24;
      press.current = { point: { x, y }, ignore };
      if (ignore) event.preventDefault();
    },
    onMouseDownCapture(event: MouseEvent) {
      if (press.current?.ignore) event.preventDefault();
    },
    onKeyDownCapture(event: KeyboardEvent) {
      session.onKeyDownCapture(event);
      if ((event.key === "Enter" || event.key === " ") && recent()?.focus === event.target) {
        event.preventDefault();
      }
    },
    onBlurCapture(event: FocusEvent) {
      if (change.current?.focus === event.target) change.current.focus = null;
    },
    onClickCapture(event: MouseEvent) {
      const pointer = event.detail > 0;
      const contact = press.current;
      if (pointer) press.current = null;
      if (pointer ? contact?.ignore : recent()?.focus === document.activeElement) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      origin.current = pointer ? contact?.point ?? null : null;
      session.onClickCapture(event);
    },
  };
  return { gestures, beginUndo };
}
