"use client";

import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ArrowLeft, ChevronDown, ChevronUp, CirclePlay, History, Timer, Trash2, X } from "lucide-react";

import { LIVE_LIMITS, formatSetValues, nextSetValues } from "@/lib/live-session";
import type { LiveDraft, Mark, PlannedExercise, SessionTarget, SetValues } from "@/lib/live-session";
import { exerciseById } from "@/lib/training-exercises";

import { Brand } from "../Header";
import { restText, spokenValues, targetSummary } from "./format";
import { MarkLine } from "./MarkLine";
import { NumberField, useFieldValidity } from "./NumberField";
import { SetAction } from "./SetAction";
import { SetStrip } from "./SetStrip";
import type { SessionClick } from "./session-tap";
import { TargetFields } from "./TargetFields";
import { Technique } from "./Technique";
import type { LiveSessionActions } from "./types";
import { WorkoutClock } from "./WorkoutClock";
import { routineLabel, seriesReading, setsForExercise } from "./workout-view";

interface ExerciseCardProps {
  entry: PlannedExercise;
  draft: LiveDraft;
  mark: Mark | null;
  marksReady: boolean;
  actions: LiveSessionActions;
  sessionClick: SessionClick;
  errorNotice: ReactNode;
  run: (action: () => ReturnType<LiveSessionActions["recordSet"]>, onSuccess?: () => void) => void;
  onError: (message: string) => void;
  onSetChange: (message: string) => void;
  children: ReactNode;
}

/** Cabecera común de serie y guía. El formulario sigue montado al consultar la técnica. */
export function ExerciseCard({
  entry, draft, mark, marksReady, actions, run, sessionClick, errorNotice, onError, onSetChange, children,
}: ExerciseCardProps) {
  const { exerciseId, target } = entry;
  const name = exerciseById(exerciseId)?.name ?? exerciseId;
  const heading = `live-ex-${exerciseId}`;
  const guideId = useId();
  const targetHintId = useId();
  const screen = useRef<HTMLDivElement>(null);
  const options = useRef<HTMLDivElement>(null);
  const guideButton = useRef<HTMLButtonElement>(null);
  const [guide, setGuide] = useState(false);
  const tweakFields = useFieldValidity();
  const targetFields = useFieldValidity();
  const [tweak, setTweak] = useState<SetValues | null>(null);
  const [targetEdit, setTargetEdit] = useState<SessionTarget | null>(null);

  const { done, number, extra } = setsForExercise(draft, entry);
  const last = done.at(-1);
  const atLimit = done.length >= LIVE_LIMITS.setsPerExerciseMax;
  const values = tweak ?? nextSetValues(draft, exerciseId);
  const previous = mark?.sets[number - 1] ?? mark?.sets.at(-1);
  const routine = routineLabel(draft.plan);
  const series = atLimit ? "Máximo de series" : extra ? `Serie extra ${number}` : `Serie ${number} de ${target.sets}`;
  const label = tweakFields.invalid
    ? "Registrar serie. Corrige el valor no válido."
    : `Registrar ${series.toLowerCase()} de ${name}, ${spokenValues(values)}`;

  const patch = (change: Partial<SetValues>) => setTweak({ ...values, ...change });

  const record = () => {
    if (atLimit) return;
    if (tweakFields.invalid) {
      onError("Corrige el valor no válido antes de registrar la serie.");
      return;
    }
    run(() => actions.recordSet(exerciseId, values), () => {
      onSetChange(`${series} de ${name} registrada. ${spokenValues(values)}.`);
      setTweak(null);
    });
  };

  const remove = (index: number, position: number, restore?: SetValues) => {
    run(() => actions.removeSet(index), () => {
      if (restore && !tweak) {
        const { reps, weightKg, rir } = restore;
        setTweak({ reps, weightKg, rir });
      }
      onSetChange(`Serie ${position} de ${name} quitada.`);
    });
  };

  const showScreen = () => {
    screen.current?.focus({ preventScroll: true });
    screen.current?.scrollIntoView();
  };

  const toggleGuide = () => {
    setGuide(!guide);
    guideButton.current?.focus({ preventScroll: true });
    screen.current?.scrollIntoView();
  };

  return (
    <article className="s2s-exercise" aria-labelledby={heading}>
      <div className="s2s-screen" ref={screen} tabIndex={-1}
        onKeyDown={(event) => {
          if (guide && event.key === "Escape") toggleGuide();
        }}>
        <header className="s2s-head">
          <div className="s2s-brand-line">
            <a href="#inicio" aria-label="Set2Sweat · Volver al inicio"><Brand /></a>
            <WorkoutClock draft={draft} />
          </div>
          <button type="button" className="s2s-routine"
            aria-label={`${routine} · Ejercicios, ajustes y fin de sesión`}
            onClick={() => {
              options.current?.focus({ preventScroll: true });
              options.current?.scrollIntoView();
            }}>
            {routine} <ChevronDown aria-hidden />
          </button>
          <h3 id={heading} className="s2s-title" aria-label={name}>
            {name.length > 17 ? name : (
              <svg viewBox="0 0 1000 155" aria-hidden="true">
                <text x="498" y="139" textAnchor="middle" textLength={Math.min(name.length * 70, 976)}
                  lengthAdjust="spacingAndGlyphs" fill="currentColor" fontSize="170" letterSpacing="2">
                  {name.toUpperCase()}
                </text>
              </svg>
            )}
          </h3>
          <div className="s2s-context">
            <b>{series}</b>
            <span><Timer aria-hidden /> <span>{restText(target.restSec)}</span></span>
          </div>
          <SetStrip done={done} target={target.sets} current={values} invalid={tweakFields.invalid} />
        </header>

        <div className="s2s-work" data-guide={guide || undefined}>
          <div className="s2s-fields" hidden={guide}>
            <NumberField
              presentation="weight"
              label="Peso"
              value={values.weightKg}
              min={0}
              max={LIVE_LIMITS.weightMaxKg}
              step={LIVE_LIMITS.weightStepKg}
              stepBy={2.5}
              nullable
              disabled={atLimit}
              onValidity={(valid) => tweakFields.report("weightKg", valid)}
              onChange={(weightKg) => patch({ weightKg })}
            />
            <NumberField
              presentation="reps"
              label="Repeticiones"
              value={values.reps}
              min={LIVE_LIMITS.repsMin}
              max={LIVE_LIMITS.repsMax}
              step={1}
              integer
              nullable
              disabled={atLimit}
              onValidity={(valid) => tweakFields.report("reps", valid)}
              onChange={(reps) => patch({ reps })}
            />
            <p className="s2s-previous">
              <History aria-hidden />
              {previous ? (
                <>Sesión anterior <b>{seriesReading(previous, true)}</b></>
              ) : marksReady ? "Sin marcas anteriores" : "Cargando marcas…"}
            </p>
          </div>
          <button
            type="button"
            ref={guideButton}
            data-guide-toggle
            aria-expanded={guide}
            aria-controls={guideId}
            className="s2s-toggle"
            onClick={(event) => {
              if (guide) sessionClick(event, "back", toggleGuide);
              else toggleGuide();
            }}
          >
            <CirclePlay aria-hidden /> Técnica y músculos
            {guide ? <ChevronDown aria-hidden /> : <ChevronUp aria-hidden />}
          </button>
          <div id={guideId} className="s2s-guide" hidden={!guide}>
            {guide && <Technique exerciseId={exerciseId} />}
          </div>
          {guide ? (
            <button type="button" className="s2s-action" onClick={(event) => sessionClick(event, "back", toggleGuide)}>
              <ArrowLeft aria-hidden /> Volver {atLimit ? "al ejercicio" : `a la serie ${number}`}
            </button>
          ) : (
            <SetAction
              rest={draft.rest?.exerciseId === exerciseId ? draft.rest : null}
              invalid={tweakFields.invalid}
              atLimit={atLimit}
              extra={extra}
              label={label}
              onRecord={(event) => sessionClick(event, "set", record)}
              onUndo={(event) => sessionClick(event, "set", () => {
                if (last) remove(last.index, done.length, last.set);
              })}
            />
          )}
          {errorNotice}
        </div>
      </div>

      <div className="s2s-tools" ref={options} tabIndex={-1} role="group" aria-label="Opciones de entrenamiento">
        <button type="button" className="btn live-touch w-full" onClick={(event) => sessionClick(event, "back", showScreen)}>
          <ArrowLeft aria-hidden className="h-4 w-4" /> Volver a {name}
        </button>
        {last && !atLimit && draft.rest?.exerciseId !== exerciseId && (
          <button type="button" className="btn live-touch mt-2 w-full"
            onClick={(event) => sessionClick(event, "undo", () => remove(last.index, done.length, last.set))}>
            <History aria-hidden className="h-4 w-4" /> Deshacer registro de la serie {done.length}
          </button>
        )}
        <details className="live-details">
          <summary>RIR de esta serie y marcas anteriores</summary>
          <NumberField
            label="RIR"
            unit="0 = al fallo"
            value={values.rir}
            min={0}
            max={LIVE_LIMITS.rirMax}
            step={LIVE_LIMITS.rirStep}
            nullable
            disabled={atLimit}
            onValidity={(valid) => tweakFields.report("rir", valid)}
            onChange={(rir) => patch({ rir })}
          />
          <MarkLine mark={mark} ready={marksReady} className="mt-3" />
        </details>

        <details className="live-details">
          <summary>Cambiar el objetivo de {name}</summary>
          <p className="text-sm text-fg-soft">{targetSummary(target)}</p>
          <TargetFields value={targetEdit ?? target} onValidity={targetFields.report} onChange={setTargetEdit} />
          <button
            type="button"
            className="btn live-touch mt-3 w-full"
            aria-disabled={targetEdit === null || targetFields.invalid}
            aria-describedby={targetFields.invalid ? targetHintId : undefined}
            onClick={() => {
              if (targetFields.invalid) {
                onError("Corrige los datos del objetivo antes de guardarlo.");
                return;
              }
              if (targetEdit === null) return;
              run(() => actions.setTarget(exerciseId, targetEdit), () => setTargetEdit(null));
            }}
          >
            Guardar objetivo
          </button>
          {targetFields.invalid && (
            <p id={targetHintId} className="live-field-error">
              Hay un dato del objetivo que no vale. Corrígelo para guardarlo.
            </p>
          )}
        </details>

        {done.length ? (
          <details className="live-details">
            <summary id={`live-sets-${exerciseId}`}>Series hechas ({done.length})</summary>
            <ol aria-label="Series hechas" className="live-set-list">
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
                    onClick={() => remove(index, position + 1)}
                  >
                    <X aria-hidden className="h-4 w-4" />
                  </button>
                </li>
              ))}
            </ol>
          </details>
        ) : (
          <button type="button" className="btn live-touch mt-3"
            onClick={(event) => sessionClick(event, "remove", () => run(() => actions.removeExercise(exerciseId)))}>
            <Trash2 aria-hidden className="h-4 w-4" />
            Quitar {name}
          </button>
        )}
        {children}
      </div>
    </article>
  );
}
