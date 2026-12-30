import { useEffect, useRef } from "react";
import type { SessionPosition } from "@/lib/method/contracts";
import { elapsedSeconds, restSeconds, type MethodDraft } from "@/lib/method/session";
import { formatClock } from "./rest-clock";
import { exerciseName, positionLabel } from "./method-session";
import { useClock } from "./use-clock";

export function MethodRest({ draft, last, other, open, onUndo, undoDisabled, onExtend, onFinish }: {
  draft: MethodDraft; last?: SessionPosition; other: boolean; open: boolean;
  onUndo: () => void; undoDisabled: boolean; onExtend: () => void; onFinish: () => void;
}) {
  const hasNext = draft.positions.some(p => p.state === "pending");
  const timed = hasNext && !!draft.rest;
  const counting = timed || (hasNext && open);
  const now = new Date(useClock(counting ? 1000 : null)).toISOString();
  const remaining = timed ? restSeconds(draft, now) : null;
  const duration = remaining ?? (counting && last ? elapsedSeconds(draft, last.positionId, now) : null);
  const announced = useRef<string | null>(null);
  const until = draft.rest?.endsAt;
  useEffect(() => {
    if (remaining === 0 && until && announced.current !== until) {
      announced.current = until;
      onFinish();
    }
  }, [remaining, until, onFinish]);

  return (
    <div className="ms-rest" aria-label="Descanso" role="group">
      {duration !== null && <span className="ms-time" role="timer"
        aria-label={timed ? "Descanso restante" : "Descanso transcurrido"}>
        {formatClock(duration * 1000)}
        {remaining === 0 && <span className="ms-ended">Descanso terminado</span>}
      </span>}
      {timed && <button type="button" data-extend onClick={onExtend}>+15 s</button>}
      {last && <button type="button" className="ms-undo" onClick={onUndo} data-requires-write aria-disabled={undoDisabled}
        aria-label={`Deshacer ${positionLabel(draft, last, true)} · ${exerciseName(last)}`}>
        Deshacer {positionLabel(draft, last, true)}
        {other && <span>{exerciseName(last)}</span>}
      </button>}
    </div>
  );
}
