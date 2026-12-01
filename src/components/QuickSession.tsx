"use client";

import { useState } from "react";
import { Dumbbell } from "lucide-react";

import {
  MUSCLES,
  SESSION_PRESETS,
  VOLUME_STEP,
  formatReading,
  formatSets,
  sessionTotals,
} from "@/lib/training-model";
import type { SessionPlan, SessionPreset } from "@/lib/training-model";

import { Stepper } from "./Stepper";

/** Tope por grupo en una sola sesión: suficiente para cualquier reparto realista. */
const SESSION_MAX = 20;

interface QuickSessionProps {
  disabled: boolean;
  onApply: (plan: SessionPlan, summary: string) => void;
}

/**
 * Registrador de sesión rápida: se elige un bloque, se retoca el reparto si hace falta y un
 * clic lo suma a la semana. El reparto editado es estado local; no toca los datos hasta aplicar.
 */
export function QuickSession({ disabled, onApply }: QuickSessionProps) {
  const [preset, setPreset] = useState<SessionPreset>(SESSION_PRESETS[0]);
  const [plan, setPlan] = useState<SessionPlan>({ ...SESSION_PRESETS[0].plan });

  const choose = (next: SessionPreset) => {
    setPreset(next);
    setPlan({ ...next.plan });
  };

  const rows = MUSCLES.filter((muscle) => muscle.id in preset.plan);
  const totals = sessionTotals(plan);

  return (
    <section aria-labelledby="session-title" className="panel p-4 sm:p-6">
      <p className="label">Sesión rápida</p>
      <h2 id="session-title" className="mt-1 text-xl font-semibold">
        Registra un entrenamiento
      </h2>

      <div role="group" aria-label="Tipo de sesión" className="mt-4 grid grid-cols-2 gap-2">
        {SESSION_PRESETS.map((option) => (
          <button
            key={option.id}
            type="button"
            className="chip flex-col items-start gap-0"
            aria-pressed={option.id === preset.id}
            onClick={() => choose(option)}
          >
            <span className="font-semibold">{option.label}</span>
            <span className="text-xs text-fg-soft">{option.hint}</span>
          </button>
        ))}
      </div>

      <ul aria-label={`Reparto de series de ${preset.label}`} className="mt-4 space-y-2">
        {rows.map((muscle) => (
          <li key={muscle.id} className="flex items-center justify-between gap-3">
            <span className="min-w-0 truncate text-sm">{muscle.label}</span>
            <Stepper
              name={`series de ${muscle.label} en la sesión`}
              value={plan[muscle.id] ?? 0}
              max={SESSION_MAX}
              step={VOLUME_STEP}
              onChange={(value) => setPlan({ ...plan, [muscle.id]: value ?? 0 })}
            />
          </li>
        ))}
      </ul>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[color:var(--panel-border)] pt-4">
        <p className="text-sm text-fg-soft">
          <span className="num font-semibold text-fg">+{formatReading(totals.sets)}</span>{" "}
          {totals.sets === 1 ? "serie" : "series"} en{" "}
          <span className="num font-semibold text-fg">{totals.groups}</span>{" "}
          {totals.groups === 1 ? "grupo" : "grupos"}
        </p>
        <button
          type="button"
          className="btn btn-primary"
          disabled={disabled || totals.groups === 0}
          onClick={() => onApply(plan, `Sesión ${preset.label}: +${formatSets(totals.sets)}`)}
        >
          <Dumbbell aria-hidden className="h-4 w-4" />
          Registrar {preset.label}
        </button>
      </div>
      <p className="mt-2 text-xs text-fg-soft">
        Los grupos que dejes a 0 no se tocan: una sesión nunca convierte un «sin dato» en un cero.
      </p>
    </section>
  );
}
