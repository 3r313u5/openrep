"use client";

import { useEffect, useRef } from "react";
import type { MouseEventHandler } from "react";
import { Plus, SkipForward } from "lucide-react";

import { REST_EXTEND_SEC } from "@/lib/live-session";
import type { LiveDraft } from "@/lib/live-session";

import { restLabel, restProgress, restView, shouldNotifyEnd } from "./rest-clock";
import type { RestView } from "./rest-clock";
import { useClock } from "./use-clock";

interface RestTimerProps {
  rest: NonNullable<LiveDraft["rest"]>;
  /** Nombre del ejercicio que acaba de hacerse, para el lector de pantalla. */
  exerciseName: string;
  /** Duración prevista (s) para la barra de avance; `null` si no se conoce. */
  plannedSec: number | null;
  onExtend: MouseEventHandler<HTMLButtonElement>;
  onSkip: MouseEventHandler<HTMLButtonElement>;
}

/**
 * Barra de descanso fija abajo: cuenta atrás, «+15 s» y «Saltar».
 *
 * **Reloj aislado:** el latido de 1 s vive aquí (`useClock`), no en el espacio de trabajo. Cada
 * segundo se vuelve a pintar solo esta barra; el mapa y el resto de la página no se tocan.
 *
 * - La cuenta atrás **no se anuncia** cada segundo (está fuera de cualquier región `live`): solo
 *   se anuncia el final.
 * - Al acabar vibra si el dispositivo puede y lo ha visto acabar. Si se vuelve de segundo plano
 *   mucho después, enseña «Descanso terminado hace 1:20» sin vibrar otra vez.
 * - Sin sonido (D7).
 */
export function RestTimer({ rest, exerciseName, plannedSec, onExtend, onSkip }: RestTimerProps) {
  const now = useClock(1000);
  const view = restView(rest, now);
  const previous = useRef<RestView | null>(null);

  useEffect(() => {
    if (shouldNotifyEnd(previous.current, view)) {
      try {
        navigator.vibrate?.([200, 100, 200]);
      } catch {
        // Sin vibración: queda el aviso visual y el anuncio.
      }
    }
    previous.current = view;
  });

  if (view === null) return null;

  const done = view.phase === "done";
  const progress = restProgress(view, plannedSec === null ? null : plannedSec * 1000);

  return (
    <section className="live-rest" aria-label="Descanso" data-phase={view.phase}>
      <div className="live-rest-inner">
        <div className="min-w-0 flex-1">
          <p className="label">
            Descanso{!done && <span className="max-sm:sr-only"> · {exerciseName}</span>}
          </p>
          {/* No es una región «live»: la cuenta atrás se puede leer, pero no se anuncia cada segundo. */}
          <p className={`live-rest-clock num${done ? " live-rest-done" : ""}`}>{restLabel(view)}</p>
          {/* Solo el final se anuncia. La región existe desde el principio para que el cambio se detecte. */}
          <p className="sr-only" role="status">
            {done ? `Descanso terminado de ${exerciseName}.` : ""}
          </p>
        </div>
        <button
          type="button"
          className="btn live-touch"
          aria-label={`Añadir ${REST_EXTEND_SEC} segundos al descanso`}
          onClick={onExtend}
        >
          <Plus aria-hidden className="h-4 w-4" />
          {REST_EXTEND_SEC} s
        </button>
        <button type="button" className="btn btn-primary live-touch" onClick={onSkip}>
          <SkipForward aria-hidden className="h-4 w-4" />
          {done ? "Listo" : "Saltar"}
        </button>
      </div>
      {progress !== null && !done && (
        <div className="live-rest-track" aria-hidden>
          <div className="live-rest-fill" style={{ transform: `scaleX(${progress})` }} />
        </div>
      )}
    </section>
  );
}
