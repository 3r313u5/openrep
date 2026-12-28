"use client";

import { useEffect, useId, useRef } from "react";
import { ChevronLeft, ChevronRight, Eraser, Sparkles, Undo2 } from "lucide-react";

import { isoWeekNumber, shiftWeek, weekFromInput, weekRangeLabel } from "@/lib/training-model";

interface WeekBarProps {
  /** Lunes de la semana visible; `null` mientras el cliente aún no ha hidratado. */
  weekKey: string | null;
  currentWeek: string | null;
  ready: boolean;
  /** Texto de estado de guardado y su tono. */
  status: { text: string; tone: "soft" | "ok" | "warn" };
  undoLabel: string | null;
  onWeek: (week: string) => void;
  onDemo: () => void;
  onBlank: () => void;
  onUndo: () => void;
}

export function WeekBar({
  weekKey,
  currentWeek,
  ready,
  status,
  undoLabel,
  onWeek,
  onDemo,
  onBlank,
  onUndo,
}: WeekBarProps) {
  const dateId = useId();
  const dateRef = useRef<HTMLInputElement>(null);

  // El campo de fecha no es controlado: mientras se teclea, cualquier día de la semana visible
  // se deja tal cual (no se le cambia el texto bajo los dedos); solo se reescribe cuando la
  // semana cambia por otra vía (botones) o al salir del campo.
  useEffect(() => {
    const input = dateRef.current;
    if (input && weekKey && weekFromInput(input.value) !== weekKey) input.value = weekKey;
  }, [weekKey]);

  const previous = weekKey ? shiftWeek(weekKey, -1) : null;
  const next = weekKey ? shiftWeek(weekKey, 1) : null;
  const week = weekKey ? isoWeekNumber(weekKey) : null;
  const isCurrent = weekKey !== null && weekKey === currentWeek;

  return (
    <section aria-labelledby="week-title" className="panel p-4 sm:p-5">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div className="min-w-0">
          <p className="label">
            {week === null ? "Semana" : `Semana ${week}`}
            {isCurrent && " · actual"}
          </p>
          <h2 id="week-title" className="num mt-1 text-xl font-medium sm:text-2xl">
            {weekKey ? weekRangeLabel(weekKey) : "Cargando semana…"}
          </h2>
        </div>

        <div className="flex flex-wrap items-end gap-2">
          <button
            type="button"
            className="btn"
            aria-label="Semana anterior"
            disabled={!previous}
            onClick={() => previous && onWeek(previous)}
          >
            <ChevronLeft aria-hidden className="h-4 w-4" />
            <span className="hidden sm:inline">Anterior</span>
          </button>
          <button
            type="button"
            className="btn"
            disabled={!currentWeek || isCurrent}
            onClick={() => currentWeek && onWeek(currentWeek)}
          >
            Semana actual
          </button>
          <button
            type="button"
            className="btn"
            aria-label="Semana siguiente"
            disabled={!next}
            onClick={() => next && onWeek(next)}
          >
            <span className="hidden sm:inline">Siguiente</span>
            <ChevronRight aria-hidden className="h-4 w-4" />
          </button>
          <div>
            <label htmlFor={dateId} className="label mb-1 block">
              Ir al lunes
            </label>
            <input
              ref={dateRef}
              id={dateId}
              type="date"
              className="field num w-[10.5rem]"
              min="2000-01-03"
              max="2200-12-29"
              step={7}
              defaultValue={weekKey ?? ""}
              disabled={!weekKey}
              onChange={(event) => {
                const picked = weekFromInput(event.target.value);
                if (picked) onWeek(picked);
              }}
              onBlur={(event) => {
                if (weekKey) event.target.value = weekKey;
              }}
            />
          </div>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[color:var(--panel-border)] pt-4">
        <button type="button" className="btn btn-primary" disabled={!ready} onClick={onDemo}>
          <Sparkles aria-hidden className="h-4 w-4" />
          Cargar semana de ejemplo
        </button>
        <button type="button" className="btn" disabled={!ready} onClick={onBlank}>
          <Eraser aria-hidden className="h-4 w-4" />
          Empezar en blanco
        </button>
        {undoLabel && (
          <button
            type="button"
            className="btn"
            onClick={onUndo}
            aria-label={`Deshacer: ${undoLabel}`}
          >
            <Undo2 aria-hidden className="h-4 w-4" />
            Deshacer
          </button>
        )}
        <p
          className={`ml-auto text-xs sm:text-sm ${
            status.tone === "ok" ? "text-ok" : status.tone === "warn" ? "text-warn" : "text-fg-soft"
          }`}
        >
          {status.text}
        </p>
      </div>
    </section>
  );
}
