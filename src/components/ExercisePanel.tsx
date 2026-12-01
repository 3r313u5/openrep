"use client";

import { useId, useState } from "react";
import { ArrowLeftRight, Plus } from "lucide-react";

import {
  EQUIPMENT,
  EQUIPMENT_LABELS,
  EXERCISES,
  EXERCISE_SETS_MAX,
  exerciseById,
  substitutesFor,
} from "@/lib/training-exercises";
import type { Equipment, Exercise, ExerciseId, SubstituteMatch } from "@/lib/training-exercises";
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

const MATCH_LABELS: Record<SubstituteMatch, string> = {
  pattern: "Mismo gesto",
  group: "Mismo grupo",
  secondary: "Solo de apoyo",
};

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

interface SubstitutesProps {
  exercise: Exercise;
  sets: number;
  exercises: ExerciseLog;
  unavailable: readonly Equipment[];
  disabled: boolean;
  onToggleEquipment: (equipment: Equipment) => void;
  onPick: (to: Exercise) => void;
}

/**
 * Sustitutos de un ejercicio registrado. Es una consulta al catálogo local: funciona sin red
 * y siempre propone lo mismo para la misma situación.
 */
function Substitutes({
  exercise,
  sets,
  exercises,
  unavailable,
  disabled,
  onToggleEquipment,
  onPick,
}: SubstitutesProps) {
  const options = substitutesFor(exercise.id, { unavailable });
  const onlySupport = options.length > 0 && options[0].match === "secondary";

  return (
    <div className="mt-3 w-full border-t border-[color:var(--panel-border)] pt-3">
      <p className="label">No disponible hoy</p>
      <div role="group" aria-label="Material no disponible hoy" className="mt-2 flex flex-wrap gap-2">
        {EQUIPMENT.map((equipment) => (
          <button
            key={equipment}
            type="button"
            className="chip"
            aria-pressed={unavailable.includes(equipment)}
            onClick={() => onToggleEquipment(equipment)}
          >
            {EQUIPMENT_LABELS[equipment]}
          </button>
        ))}
      </div>

      {options.length === 0 ? (
        <p className="mt-3 text-sm text-fg-soft">
          No hay sustituto en el catálogo con el material disponible.
        </p>
      ) : (
        <>
          {onlySupport && (
            <p className="mt-3 text-xs text-fg-soft">
              Ningún otro ejercicio trabaja {GROUP_LABELS[exercise.primaryGroup]} como principal
              con este material. Estos solo lo trabajan de apoyo: sus series no cuentan como
              directas para ese grupo.
            </p>
          )}
          <ul aria-label={`Sustitutos de ${exercise.name}`} className="mt-3 space-y-2">
            {options.map(({ exercise: option, match }) => {
              const fits = (exercises[option.id] ?? 0) + sets <= EXERCISE_SETS_MAX;
              return (
                <li key={option.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                  <div className="min-w-0 flex-1 basis-40">
                    <p className="text-sm font-semibold">{option.name}</p>
                    <p className="mt-0.5 text-xs text-fg-soft">
                      {MATCH_LABELS[match]} · {EQUIPMENT_LABELS[option.equipment]}
                      {exercises[option.id] !== undefined && " · ya registrado, se suman"}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={disabled || !fits}
                    aria-label={`Usar ${option.name} en lugar de ${exercise.name}`}
                    onClick={() => onPick(option)}
                  >
                    Usar
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}

interface ExercisePanelProps {
  exercises: ExerciseLog;
  disabled: boolean;
  onAdd: (id: ExerciseId, sets: number, summary: string) => void;
  onSet: (id: ExerciseId, sets: Reading, summary: string) => void;
  onReplace: (from: ExerciseId, to: ExerciseId, summary: string) => void;
}

/**
 * Registro semanal por ejercicio. Cada serie cuenta 1 para el grupo principal y figura como
 * secundaria en los grupos de apoyo; el mapa decide cómo enseñarlo (Directo o Total contable).
 */
export function ExercisePanel({ exercises, disabled, onAdd, onSet, onReplace }: ExercisePanelProps) {
  const [picked, setPicked] = useState<ExerciseId>(EXERCISES[0].id);
  const [sets, setSets] = useState(3);
  const [swapping, setSwapping] = useState<ExerciseId | null>(null);
  // El material ocupado es cosa de hoy, no un dato de entrenamiento: no se guarda.
  const [unavailable, setUnavailable] = useState<readonly Equipment[]>([]);
  const selectId = useId();
  const swapId = useId();

  const exercise = exerciseById(picked) ?? EXERCISES[0];
  const logged = EXERCISES.filter((item) => exercises[item.id] !== undefined);
  const room = EXERCISE_SETS_MAX - (exercises[exercise.id] ?? 0);

  const toggleEquipment = (equipment: Equipment) =>
    setUnavailable((current) =>
      current.includes(equipment)
        ? current.filter((item) => item !== equipment)
        : [...current, equipment],
    );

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
            {logged.map((item) => {
              const open = swapping === item.id;
              const regionId = `${swapId}-${item.id}`;
              return (
                <li
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-2xl border border-[color:var(--panel-border)] p-3"
                >
                  <div className="min-w-0 flex-1 basis-40">
                    <h3 className="text-sm font-semibold">{item.name}</h3>
                    <Groups exercise={item} />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="btn btn-sm"
                      aria-expanded={open}
                      aria-controls={regionId}
                      aria-label={`Sustituir ${item.name}`}
                      onClick={() => setSwapping(open ? null : item.id)}
                    >
                      <ArrowLeftRight aria-hidden className="h-4 w-4" />
                      Sustituir
                    </button>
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
                  </div>
                  <div id={regionId} className="w-full" hidden={!open}>
                    {open && (
                      <Substitutes
                        exercise={item}
                        sets={exercises[item.id] ?? 0}
                        exercises={exercises}
                        unavailable={unavailable}
                        disabled={disabled}
                        onToggleEquipment={toggleEquipment}
                        onPick={(to) => {
                          onReplace(item.id, to.id, `${item.name} sustituido por ${to.name}`);
                          setSwapping(null);
                        }}
                      />
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
