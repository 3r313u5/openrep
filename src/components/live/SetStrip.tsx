import { useLayoutEffect, useRef } from "react";
import { Check } from "lucide-react";

import type { PerformedSet, SetValues } from "@/lib/live-session";
import { spokenValues } from "./format";
import { seriesReading } from "./workout-view";

interface SetStripProps {
  done: { set: PerformedSet }[];
  target: number;
  current: SetValues | null;
  invalid: boolean;
}

export function SetStrip({ done, target, current, invalid }: SetStripProps) {
  const list = useRef<HTMLOListElement>(null);
  const count = Math.max(done.length, target);

  // El desplazamiento es solo horizontal. No se mueve el documento ni el foco al registrar.
  useLayoutEffect(() => {
    const strip = list.current;
    const index = Math.min(done.length, count - 1);
    const active = strip?.children[index];
    if (!strip || !active) return;
    const item = active.getBoundingClientRect();
    const area = strip.getBoundingClientRect();
    if (item.right > area.right + 1 || item.left < area.left - 1) {
      // Dejamos la serie anterior a la vista sin partir las tarjetas de los extremos.
      const previous = strip.children[Math.max(0, index - 1)];
      strip.scrollLeft += previous.getBoundingClientRect().left - area.left;
    }
  }, [done.length, count]);

  return (
    <ol
      className="s2s-sets"
      ref={list}
      aria-label="Series del ejercicio"
      tabIndex={count > 4 ? 0 : undefined}
    >
      {Array.from({ length: count }, (_, index) => {
        const completed = done[index]?.set;
        const active = !completed && index === done.length;
        const values = completed ?? (active && !invalid ? current : null);
        const reading = values ? seriesReading(values) : "—";
        return (
          <li key={index} data-done={!!completed || undefined}
            aria-current={active ? "step" : undefined}>
            <span>
              Serie {index + 1}
              {completed && <Check aria-hidden />}
            </span>
            <b aria-hidden data-long={reading.length > 8 || undefined}>{reading}</b>
            <span className="sr-only">
              {completed ? "Completada" : active ? "Actual" : "Pendiente"}
              {values && `, ${spokenValues(values)}`}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
