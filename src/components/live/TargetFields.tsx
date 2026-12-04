"use client";

import { LIVE_LIMITS } from "@/lib/live-session";
import type { SessionTarget } from "@/lib/live-session";

import { NumberField } from "./NumberField";

interface TargetFieldsProps {
  value: SessionTarget;
  onChange: (target: SessionTarget) => void;
  /** Validez de lo tecleado en cada campo (ver `useFieldValidity`). */
  onValidity?: (field: keyof SessionTarget, valid: boolean) => void;
  disabled?: boolean;
}

/**
 * Objetivo de un ejercicio: series, repeticiones, peso, RIR y descanso. Repeticiones, peso, RIR y
 * descanso admiten «sin dato» (`null`); 0 es un valor explícito (0 kg = sin carga, RIR 0 = al
 * fallo, 0 s = sin descanso). Las series son obligatorias: un ejercicio planificado tiene series.
 */
export function TargetFields({ value, onChange, onValidity, disabled }: TargetFieldsProps) {
  return (
    <div className="live-fields">
      <NumberField
        label="Series"
        value={value.sets}
        min={1}
        max={LIVE_LIMITS.targetSetsMax}
        step={1}
        integer
        nullable={false}
        disabled={disabled}
        onValidity={(valid) => onValidity?.("sets", valid)}
        onChange={(sets) => onChange({ ...value, sets: sets ?? value.sets })}
      />
      <NumberField
        label="Repeticiones"
        value={value.reps}
        min={LIVE_LIMITS.repsMin}
        max={LIVE_LIMITS.repsMax}
        step={1}
        integer
        nullable
        disabled={disabled}
        onValidity={(valid) => onValidity?.("reps", valid)}
        onChange={(reps) => onChange({ ...value, reps })}
      />
      <NumberField
        label="Peso"
        unit="kg · 0 = sin carga"
        value={value.weightKg}
        min={0}
        max={LIVE_LIMITS.weightMaxKg}
        step={LIVE_LIMITS.weightStepKg}
        stepBy={2.5}
        nullable
        disabled={disabled}
        onValidity={(valid) => onValidity?.("weightKg", valid)}
        onChange={(weightKg) => onChange({ ...value, weightKg })}
      />
      <NumberField
        label="RIR"
        unit="0 = al fallo"
        value={value.rir}
        min={0}
        max={LIVE_LIMITS.rirMax}
        step={LIVE_LIMITS.rirStep}
        nullable
        disabled={disabled}
        onValidity={(valid) => onValidity?.("rir", valid)}
        onChange={(rir) => onChange({ ...value, rir })}
      />
      <NumberField
        label="Descanso"
        unit="s · 0 = sin descanso"
        value={value.restSec}
        min={0}
        max={LIVE_LIMITS.restMaxSec}
        step={LIVE_LIMITS.restStepSec}
        integer
        nullable
        disabled={disabled}
        onValidity={(valid) => onValidity?.("restSec", valid)}
        onChange={(restSec) => onChange({ ...value, restSec })}
      />
    </div>
  );
}
