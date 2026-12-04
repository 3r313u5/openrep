"use client";

import { useState } from "react";
import { Undo2 } from "lucide-react";

import type { CompletedSession } from "@/lib/live-session";
import { exerciseById } from "@/lib/training-exercises";
import { weekRangeLabel } from "@/lib/training-model";

import { ConfirmDialog } from "./ConfirmDialog";
import { sessionStamp } from "./format";

interface SessionHistoryProps {
  week: string | null;
  sessions: readonly CompletedSession[];
  ready: boolean;
  offline: boolean;
  onVoid: (id: string) => void;
}

/** Nombres de los ejercicios de una sesión, sin repetir y en el orden en que se hicieron. */
function exerciseNames(session: CompletedSession): string {
  const ids = [...new Set(session.sets.map((set) => set.exerciseId))];
  return ids.map((id) => exerciseById(id)?.name ?? id).join(", ");
}

/**
 * «Sesiones de esta semana»: cada una con su total de series y «Anular». Anular deja el mapa como
 * estaba (la sesión es una fuente aparte), así que pide confirmación.
 */
export function SessionHistory({ week, sessions, ready, offline, onVoid }: SessionHistoryProps) {
  const [voiding, setVoiding] = useState<CompletedSession | null>(null);
  const total = sessions.reduce((sum, session) => sum + session.sets.length, 0);

  return (
    <div className="mt-5 border-t border-[color:var(--panel-border)] pt-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <p className="label" id="live-history-title">
          Sesiones de esta semana
        </p>
        {week && <p className="text-xs text-fg-soft">{weekRangeLabel(week)}</p>}
      </div>

      {offline ? (
        <p className="mt-2 text-sm text-fg-soft">
          No se pueden leer tus sesiones sin conexión. El mapa no las incluye hasta que vuelva.
        </p>
      ) : !ready ? (
        <p className="mt-2 text-sm text-fg-soft">Cargando sesiones…</p>
      ) : sessions.length === 0 ? (
        <p className="mt-2 text-sm text-fg-soft">Aún no has terminado ninguna sesión esta semana.</p>
      ) : (
        <>
          <p className="mt-2 text-sm text-fg-soft">
            <span className="num font-semibold text-fg">{total}</span> {total === 1 ? "serie" : "series"} en{" "}
            {sessions.length} {sessions.length === 1 ? "sesión" : "sesiones"}, ya sumadas al mapa.
          </p>
          <ul aria-labelledby="live-history-title" className="mt-3 space-y-2">
            {sessions.map((session) => (
              <li key={session.id} className="live-set-item live-history-item">
                <div className="min-w-0">
                  <p className="text-sm font-semibold">
                    {sessionStamp(session.startedAt)}{" "}
                    <span className="num font-normal text-fg-soft">
                      · {session.sets.length} {session.sets.length === 1 ? "serie" : "series"}
                    </span>
                  </p>
                  <p className="mt-0.5 text-xs leading-snug text-fg-soft">{exerciseNames(session)}</p>
                </div>
                <button
                  type="button"
                  className="btn live-touch flex-none"
                  aria-label={`Anular la sesión del ${sessionStamp(session.startedAt)}`}
                  onClick={() => setVoiding(session)}
                >
                  <Undo2 aria-hidden className="h-4 w-4" />
                  Anular
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      {voiding && (
        <ConfirmDialog
          title="¿Anular esta sesión?"
          confirmLabel="Anular sesión"
          onCancel={() => setVoiding(null)}
          onConfirm={() => {
            const id = voiding.id;
            setVoiding(null);
            onVoid(id);
          }}
        >
          <p>
            Sus {voiding.sets.length} {voiding.sets.length === 1 ? "serie deja" : "series dejan"} de contar en el
            mapa. Lo anotado a mano no cambia.
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}
