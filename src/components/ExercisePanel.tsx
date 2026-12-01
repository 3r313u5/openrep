"use client";

import { useId, useState } from "react";
import { Plus } from "lucide-react";

import { EXERCISES, EXERCISE_SETS_MAX, exerciseById } from "@/lib/training-exercises";
import type { Exercise, ExerciseId } from "@/lib/training-exercises";
import { MUSCLES, formatSets } from "@/lib/training-model";
import type { ExerciseLog, MuscleId, Reading } from "@/lib/training-model";

import { Stepper } from "./Stepper";

const GROUP_LABELS = Object.fromEntries(MUSCLES.map((m) => [m.id, m.label])) as Record<MuscleId, string>;

/** Catálogo agrupado por grupo principal, en el orden de los 15 grupos. */
const BY_GROUP = MUSCLES.map((muscle) => ({
  muscle,
  exercises: EXERCISES.filter((exercise) => exercise.primaryGroup === muscle.id),
})).filter((group) => group.exercises.length > 0);

/** Tope de series que se añaden de una vez. */
const ADD_MAX = 12;

function Groups({ exercise }: { exercise: Exercise }) {
  return (
    <p className="mt-1 text-xs leading-snug text-fg-soft">
      Principal: <span className="font-semibold text-fg">{GROUP_LABELS[exercise.primaryGroup]}</span>
      {" · "}
      {exercise.secondaryGroups.length > 0
        ? `Secundarios: ${exercise.secondaryGroups.map((id) => GROUP_LABELS[id]).join(", ")}`
        : "Sin secundarios"}
    </p>
  );
}

interface ExercisePanelProps {
  exercises: ExerciseLog;
  disabled: boolean;
  onAdd: (id: ExerciseId, sets: number, summary: string) => void;
  onSet: (id: ExerciseId, sets: Reading, summary: string) => void;
}

/**
 * Registro semanal por ejercicio. Cada serie cuenta 1 para el grupo principal y figura como
 * secundaria en los grupos de apoyo; el mapa decide cómo enseñarlo (Directo o Total contable).
 */
export function ExercisePanel({ exercises, disabled, onAdd, onSet }: ExercisePanelProps) {
  const [picked, setPicked] = useState<ExerciseId>(EXERCISES[0].id);
  const [sets, setSets] = useState(3);
  const selectId = useId();

  const exercise = exerciseById(picked) ?? EXERCISES[0];
  const logged = EXERCISES.filter((item) => exercises[item.id] !== undefined);
  const room = EXERCISE_SETS_MAX - (exercises[exercise.id] ?? 0);

  return (
    <section aria-labelledby="exercises-title" className="panel p-4 sm:p-6">
      <p className="label">Ejercicios de la semana</p>
      <h2 id="exercises-title" className="mt-1 text-xl font-semibold">
        Registra por ejercicio
      </h2>
      <p className="mt-2 text-sm text-fg-soft">
        Cada serie cuenta 1 para el grupo principal y aparece como secundaria en los grupos de
        apoyo. Se suma a lo que anotes a mano en cada músculo.
      </p>

      <form
        className="mt-4"
        onSubmit={(event) => {
          event.preventDefault();
          onAdd(exercise.id, sets, `${exercise.name}: +${formatSets(sets)}`);
        }}
      >
        <label htmlFor={selectId} className="label block">
          Ejercicio
        </label>
        <select
          id={selectId}
          className="field mt-2"
          value={picked}
          disabled={disabled}
          onChange={(event) => setPicked(event.target.value as ExerciseId)}
        >
          {BY_GROUP.map((group) => (
            <optgroup key={group.muscle.id} label={group.muscle.label}>
              {group.exercises.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <Groups exercise={exercise} />

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="label">Series</span>
            <Stepper
              name={`series a añadir de ${exercise.name}`}
              value={sets}
              max={ADD_MAX}
              step={1}
              disabled={disabled}
              onChange={(value) => setSets(Math.max(1, value ?? 1))}
            />
          </div>
          <button type="submit" className="btn btn-primary" disabled={disabled || room <= 0}>
            <Plus aria-hidden className="h-4 w-4" />
            Añadir
          </button>
        </div>
      </form>

      <div className="mt-5 border-t border-[color:var(--panel-border)] pt-4">
        <p className="label mb-2" id="logged-title">
          Registrados esta semana
        </p>
        {logged.length === 0 ? (
          <p className="text-sm text-fg-soft">
            Aún no hay ejercicios registrados. Sin ejercicios, el mapa enseña solo lo anotado a
            mano.
          </p>
        ) : (
          <ul aria-labelledby="logged-title" className="space-y-2">
            {logged.map((item) => (
              <li
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-2xl border border-[color:var(--panel-border)] p-3"
              >
                <div className="min-w-0 flex-1 basis-40">
                  <h3 className="text-sm font-semibold">{item.name}</h3>
                  <Groups exercise={item} />
                </div>
                <Stepper
                  name={`series de ${item.name}`}
                  value={exercises[item.id] ?? null}
                  max={EXERCISE_SETS_MAX}
                  step={1}
                  disabled={disabled}
                  clearable
                  onChange={(value) =>
                    onSet(
                      item.id,
                      value,
                      value === null || value === 0
                        ? `${item.name} quitado`
                        : `${item.name}: ${formatSets(value)}`,
                    )
                  }
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
