"use client";

import { useId, useState } from "react";
import type { MouseEventHandler } from "react";
import { Plus } from "lucide-react";

import { DEFAULT_TARGET } from "@/lib/live-session";
import type { Marks, SessionTarget } from "@/lib/live-session";
import { EXERCISES, exerciseById } from "@/lib/training-exercises";
import type { ExerciseId } from "@/lib/training-exercises";
import { MUSCLES } from "@/lib/training-model";
import type { MuscleId } from "@/lib/training-model";

import { MarkLine } from "./MarkLine";
import { useFieldValidity } from "./NumberField";
import { TargetFields } from "./TargetFields";

const GROUP_LABELS = Object.fromEntries(MUSCLES.map((m) => [m.id, m.label])) as Record<MuscleId, string>;

/** Catálogo agrupado por grupo principal, como en `ExercisePanel`. */
const BY_GROUP = MUSCLES.map((muscle) => ({
  muscle,
  exercises: EXERCISES.filter((exercise) => exercise.primaryGroup === muscle.id),
})).filter((group) => group.exercises.length > 0);

interface ExercisePickerProps {
  /** Ejercicios que ya están en la sesión (no se pueden repetir). */
  inPlan: readonly ExerciseId[];
  full: boolean;
  marks: Marks;
  marksReady: boolean;
  disabled?: boolean;
  /** El clic aún conserva las coordenadas del toque. El evento submit ya no las tiene. */
  onEntry: MouseEventHandler<HTMLButtonElement>;
  onAdd: (exerciseId: ExerciseId, target: SessionTarget) => void;
}

/**
 * Elegir un ejercicio y fijar su objetivo. El objetivo se precarga con el de la última marca o,
 * si no hay, con el predeterminado (3 × 10, RIR 2, 90 s, sin peso). Al elegir se ve la última marca.
 */
export function ExercisePicker({ inPlan, full, marks, marksReady, disabled, onEntry, onAdd }: ExercisePickerProps) {
  const selectId = useId();
  const hintId = useId();
  const [picked, setPicked] = useState<ExerciseId>(EXERCISES[0].id);
  // Retoques por ejercicio: cambiar de ejercicio y volver no pierde lo escrito.
  const [edits, setEdits] = useState<Partial<Record<ExerciseId, SessionTarget>>>({});

  const exercise = exerciseById(picked) ?? EXERCISES[0];
  const mark = marks[exercise.id] ?? null;
  const target = edits[exercise.id] ?? mark?.target ?? DEFAULT_TARGET;
  const already = inPlan.includes(exercise.id);
  // Un dato tecleado que no vale bloquea «Añadir»: no se añade con el objetivo anterior en silencio.
  const fields = useFieldValidity();
  const blocked = disabled || already || full || fields.invalid;

  return (
    <form
      className="live-picker"
      onSubmit={(event) => {
        event.preventDefault();
        if (!blocked) onAdd(exercise.id, target);
      }}
    >
      <label htmlFor={selectId} className="label block">
        Ejercicio
      </label>
      <select
        id={selectId}
        className="field live-select mt-2"
        value={picked}
        disabled={disabled}
        onChange={(event) => setPicked(event.target.value as ExerciseId)}
      >
        {BY_GROUP.map((group) => (
          <optgroup key={group.muscle.id} label={group.muscle.label}>
            {group.exercises.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
                {inPlan.includes(item.id) ? " (ya en la sesión)" : ""}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      <p className="mt-1 text-xs leading-snug text-fg-soft">
        Principal: <span className="font-semibold text-fg">{GROUP_LABELS[exercise.primaryGroup]}</span>
        {" · "}
        {exercise.secondaryGroups.length > 0
          ? `Secundarios: ${exercise.secondaryGroups.map((id) => GROUP_LABELS[id]).join(", ")}`
          : "Sin secundarios"}
      </p>

      <MarkLine mark={mark} ready={marksReady} className="mt-3" />

      <p className="label mt-4">Objetivo</p>
      <TargetFields
        value={target}
        disabled={disabled}
        onValidity={fields.report}
        onChange={(next) => setEdits((current) => ({ ...current, [exercise.id]: next }))}
      />

      <button
        type="submit"
        className="btn btn-primary live-touch mt-4 w-full"
        aria-disabled={blocked}
        aria-describedby={fields.invalid ? hintId : undefined}
        onClick={(event) => {
          if (blocked) event.preventDefault();
          else onEntry(event);
        }}
      >
        <Plus aria-hidden className="h-4 w-4" />
        {already ? "Ya está en la sesión" : full ? "Sesión completa (15 ejercicios)" : "Añadir a la sesión"}
      </button>
      {fields.invalid && (
        <p id={hintId} className="live-field-error">
          Hay un dato del objetivo que no vale: corrígelo para añadir el ejercicio.
        </p>
      )}
    </form>
  );
}
