import { useState } from "react";
import { Pause, Play, Timer } from "lucide-react";

import type { LiveDraft } from "@/lib/live-session";
import { formatElapsed } from "./rest-clock";
import { useClock } from "./use-clock";

type Clock = { id: string; pausedAt: number | null; pausedMs: number };
const CLOCK_KEY = "openrep.stopwatch.v1";

function readClock(id: string): Clock {
  try {
    const value = JSON.parse(sessionStorage.getItem(CLOCK_KEY) ?? "null");
    if (value?.id === id && Number.isFinite(value.pausedMs) && value.pausedMs >= 0 &&
        (value.pausedAt === null || Number.isFinite(value.pausedAt))) return value;
  } catch {
    // Solo es el cronómetro visual. El borrador y el descanso tienen su propio reloj.
  }
  return { id, pausedAt: null, pausedMs: 0 };
}

export function WorkoutClock({ draft }: { draft: LiveDraft }) {
  const [clock, setClock] = useState(() => readClock(draft.id));
  const paused = clock.pausedAt !== null;
  const now = useClock(paused ? null : 1000);
  const elapsed = (clock.pausedAt ?? now) - Date.parse(draft.startedAt) - clock.pausedMs;
  const label = paused ? "Reanudar cronómetro" : "Pausar cronómetro";
  const toggle = () => {
    const moment = Date.now();
    const next = clock.pausedAt === null
      ? { ...clock, pausedAt: moment }
      : { ...clock, pausedAt: null, pausedMs: clock.pausedMs + Math.max(0, moment - clock.pausedAt) };
    setClock(next);
    try {
      sessionStorage.setItem(CLOCK_KEY, JSON.stringify(next));
    } catch {
      // Sin sessionStorage sigue funcionando en esta pantalla.
    }
  };

  return (
    <div className="s2s-clock">
      <Timer aria-hidden />
      <span role="timer" aria-label="Tiempo de entrenamiento">{formatElapsed(elapsed).padStart(5, "0")}</span>
      <button type="button" onClick={toggle} aria-label={label} title={`${label} · El descanso sigue en marcha`}>
        {paused ? <Play aria-hidden /> : <Pause aria-hidden />}
      </button>
    </div>
  );
}
