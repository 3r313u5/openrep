"use client";

import { useState } from "react";
import { Dumbbell } from "lucide-react";

import {
  SESSION_MAX,
  browserDraftStorage,
  clearDraft,
  isPristine,
  loadDraft,
  saveDraft,
} from "@/lib/draft";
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

interface QuickSessionProps {
  disabled: boolean;
  onApply: (plan: SessionPlan, summary: string) => void;
  /**
   * `true` solo cuando el componente se monta ya en el navegador: entonces puede leer el
   * borrador guardado. En el servidor y al hidratar es `false`, para que el HTML coincida.
   */
  restore: boolean;
}

interface SessionState {
  preset: SessionPreset;
  plan: SessionPlan;
  /** Lo que se ve viene de un borrador guardado en una visita anterior. */
  restored: boolean;
}

const fresh = (): SessionState => ({
  preset: SESSION_PRESETS[0],
  plan: { ...SESSION_PRESETS[0].plan },
  restored: false,
});

function initialState(restore: boolean): SessionState {
  const draft = restore ? loadDraft(browserDraftStorage()) : null;
  const preset = draft && SESSION_PRESETS.find((item) => item.id === draft.presetId);
  if (!draft || !preset || isPristine(draft)) return fresh();
  return { preset, plan: draft.plan, restored: true };
}

/**
 * Registrador de sesión rápida: se elige un bloque, se retoca el reparto si hace falta y un
 * clic lo suma a la semana. El reparto editado no toca los datos hasta aplicar, pero se guarda
 * como borrador local en cada cambio para que una recarga no lo pierda.
 */
export function QuickSession({ disabled, onApply, restore }: QuickSessionProps) {
  const [state, setState] = useState<SessionState>(() => initialState(restore));
  const { preset, plan, restored } = state;

  /** Cada retoque se guarda al momento: no hay «guardar borrador» que recordar. */
  const edit = (nextPreset: SessionPreset, nextPlan: SessionPlan) => {
    setState({ preset: nextPreset, plan: nextPlan, restored });
    saveDraft(browserDraftStorage(), { presetId: nextPreset.id, plan: nextPlan });
  };

  const choose = (next: SessionPreset) => edit(next, { ...next.plan });
  const setPlan = (next: SessionPlan) => edit(preset, next);

  const discard = () => {
    clearDraft(browserDraftStorage());
    setState(fresh());
  };

  const rows = MUSCLES.filter((muscle) => muscle.id in preset.plan);
  const totals = sessionTotals(plan);

  return (
    <section aria-labelledby="session-title" className="panel p-4 sm:p-6">
      <p className="label">Sesión rápida</p>
      <h2 id="session-title" className="mt-1 text-xl font-semibold">
        Registra un entrenamiento
      </h2>

      {restored && (
        <div role="status" className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <span className="tag" data-tone="accent">
            Borrador recuperado
          </span>
          <button type="button" className="btn btn-sm" onClick={discard}>
            Descartar y empezar de cero
          </button>
        </div>
      )}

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
          onClick={() => {
            onApply(plan, `Sesión ${preset.label}: +${formatSets(totals.sets)}`);
            // Sesión registrada: ya no hay borrador que recuperar.
            clearDraft(browserDraftStorage());
            setState({ preset, plan, restored: false });
          }}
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
