"use client";

import { useRef, useState } from "react";
import { Check, Trash2, X } from "lucide-react";

import { LIVE_LIMITS, formatSetValues, nextSetValues } from "@/lib/live-session";
import type { LiveDraft, Mark, PlannedExercise, SessionTarget, SetValues } from "@/lib/live-session";
import { exerciseById } from "@/lib/training-exercises";

import { spokenValues, targetSummary } from "./format";
import { MarkLine } from "./MarkLine";
import { NumberField } from "./NumberField";
import { TargetFields } from "./TargetFields";
import type { LiveSessionActions } from "./types";

/** Dos toques seguidos en menos de esto cuentan como uno (rebote del dedo, no dos series). */
const BOUNCE_MS = 600;

interface ExerciseCardProps {
  entry: PlannedExercise;
  draft: LiveDraft;
  mark: Mark | null;
  marksReady: boolean;
  actions: LiveSessionActions;
  /** Ejecuta una acción del controlador y enseña su error si lo hay. */
  run: (action: () => ReturnType<LiveSessionActions["recordSet"]>) => void;
  onError: (message: string) => void;
  /**
   * Cada alta o baja de serie se anuncia en la región `polite` (la cuenta atrás, no) y fija este
   * ejercicio como el activo: así quitar la última serie no cambia de ejercicio ni pierde el foco.
   */
  onSetChange: (message: string) => void;
}

/**
 * Ejercicio activo de la sesión: objetivo, última marca y **un botón grande que registra la serie
 * de un toque** con los valores de la serie anterior (o del objetivo). Los valores se pueden
 * retocar antes de tocar, aunque no hace falta.
 *
 * El botón es siempre el mismo elemento (no se desmonta al registrar ni al llegar al límite), así
 * el foco no se pierde tras el toque; en el límite usa `aria-disabled`, no `disabled`.
 */
export function ExerciseCard({ entry, draft, mark, marksReady, actions, run, onError, onSetChange }: ExerciseCardProps) {
  const { exerciseId, target } = entry;
  const exercise = exerciseById(exerciseId);
  const name = exercise?.name ?? exerciseId;
  const tapRef = useRef<HTMLButtonElement>(null);
  const lastTap = useRef(0);

  const [tweak, setTweak] = useState<SetValues | null>(null);
  const [targetEdit, setTargetEdit] = useState<SessionTarget | null>(null);

  const done = draft.sets
    .map((set, index) => ({ set, index }))
    .filter((item) => item.set.exerciseId === exerciseId);
  const number = done.length + 1;
  const atLimit = done.length >= LIVE_LIMITS.setsPerExerciseMax;
  const values = tweak ?? nextSetValues(draft, exerciseId);
  const extra = number > target.sets;

  const label = atLimit
    ? `Has llegado al máximo de ${LIVE_LIMITS.setsPerExerciseMax} series de ${name}`
    : `Registrar serie ${number} de ${target.sets} de ${name}: ${spokenValues(values)}${
        extra ? " (por encima del objetivo)" : ""
      }`;

  const tap = () => {
    if (atLimit) {
      onError(`Como mucho ${LIVE_LIMITS.setsPerExerciseMax} series por ejercicio.`);
      return;
    }
    const now = Date.now();
    if (now - lastTap.current < BOUNCE_MS) return;
    lastTap.current = now;
    setTweak(null);
    onSetChange(`Serie ${number} de ${target.sets} de ${name} registrada: ${spokenValues(values)}.`);
    run(() => actions.recordSet(exerciseId, values));
  };

  const patch = (change: Partial<SetValues>) => setTweak({ ...values, ...change });

  return (
    <article className="live-card" aria-labelledby={`live-ex-${exerciseId}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 id={`live-ex-${exerciseId}`} className="text-base font-semibold leading-snug">
            {name}
          </h3>
          <p className="mt-1 text-xs leading-snug text-fg-soft">Objetivo: {targetSummary(target)}</p>
        </div>
        <span className="tag num flex-none" aria-label={`${done.length} de ${target.sets} series hechas`}>
          {done.length}/{target.sets}
        </span>
      </div>

      <MarkLine mark={mark} ready={marksReady} className="mt-3" />

      <button
        ref={tapRef}
        type="button"
        className="live-tap"
        data-live-set-button
        data-extra={extra || undefined}
        aria-label={label}
        aria-disabled={atLimit}
        onClick={tap}
      >
        <span className="live-tap-count">
          {atLimit ? "Máximo de series" : extra ? `Serie extra ${number}` : `Serie ${number} de ${target.sets}`}
        </span>
        {!atLimit && <span className="live-tap-values num">{formatSetValues(values)}</span>}
        {!atLimit && (
          <span className="live-tap-go">
            <Check aria-hidden className="h-5 w-5" />
            Hecha
          </span>
        )}
      </button>

      <details className="live-details">
        <summary>Retocar esta serie</summary>
        <div className="live-fields">
          <NumberField
            label="Repeticiones"
            value={values.reps}
            min={LIVE_LIMITS.repsMin}
            max={LIVE_LIMITS.repsMax}
            step={1}
            integer
            nullable
            onChange={(reps) => patch({ reps })}
          />
          <NumberField
            label="Peso"
            unit="kg · 0 = sin carga"
            value={values.weightKg}
            min={0}
            max={LIVE_LIMITS.weightMaxKg}
            step={LIVE_LIMITS.weightStepKg}
            stepBy={2.5}
            nullable
            onChange={(weightKg) => patch({ weightKg })}
          />
          <NumberField
            label="RIR"
            unit="0 = al fallo"
            value={values.rir}
            min={0}
            max={LIVE_LIMITS.rirMax}
            step={LIVE_LIMITS.rirStep}
            nullable
            onChange={(rir) => patch({ rir })}
          />
        </div>
      </details>

      {done.length > 0 && (
        <>
          <p className="label mt-4" id={`live-sets-${exerciseId}`}>
            Series hechas
          </p>
          <ol aria-labelledby={`live-sets-${exerciseId}`} className="live-set-list">
            {done.map(({ set, index }, position) => (
              <li key={`${set.completedAt}-${index}`} className="live-set-item">
                <span className="num text-sm">
                  <span className="text-fg-soft">{position + 1}.</span> {formatSetValues(set)}
                  {set.source === "plan" && <span className="text-fg-soft"> · planificada</span>}
                </span>
                <button
                  type="button"
                  className="btn live-touch live-icon-btn"
                  aria-label={`Quitar la serie ${position + 1} de ${name}`}
                  onClick={() => {
                    onSetChange(`Serie ${position + 1} de ${name} quitada.`);
                    run(() => actions.removeSet(index));
                    // El botón que se pulsó desaparece: el foco vuelve al de registrar.
                    tapRef.current?.focus();
                  }}
                >
                  <X aria-hidden className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ol>
        </>
      )}

      <details className="live-details">
        <summary>Cambiar el objetivo de {name}</summary>
        <TargetFields value={targetEdit ?? target} onChange={setTargetEdit} />
        <button
          type="button"
          className="btn live-touch mt-3 w-full"
          aria-disabled={targetEdit === null}
          onClick={() => {
            if (targetEdit === null) return;
            run(() => actions.setTarget(exerciseId, targetEdit));
            setTargetEdit(null);
          }}
        >
          Guardar objetivo
        </button>
      </details>

      {done.length === 0 && (
        <button
          type="button"
          className="btn live-touch mt-3"
          onClick={() => {
            run(() => actions.removeExercise(exerciseId));
          }}
        >
          <Trash2 aria-hidden className="h-4 w-4" />
          Quitar {name}
        </button>
      )}
    </article>
  );
}
