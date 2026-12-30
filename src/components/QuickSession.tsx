"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Dumbbell } from "lucide-react";

import {
  SESSION_MAX,
  browserDraftStorage,
  draftKey,
  readQuick,
  readLegacy,
  writeQuick,
  type SessionDraft,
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

import type { DraftScope } from "@/lib/live-session";
import { isCurrent, type Session } from "./use-session";

interface QuickSessionProps {
  disabled: boolean;
  onApply: (plan: SessionPlan, summary: string) => Promise<boolean>;
  scope: DraftScope;
  access: Session;
  onPending: (pending: boolean) => void;
}

const first = SESSION_PRESETS[0];
function read(scope: DraftScope) {
  try {
    const storage = browserDraftStorage();
    const snapshot = readQuick(storage, scope);
    const legacy = scope === "local" && !snapshot.revision ? readLegacy(storage) : null;
    return { ...snapshot, legacy, error: "" };
  } catch {
    return { revision: -1, draft: null, legacy: null,
      error: "No se puede leer el borrador. El original sigue intacto." };
  }
}

// Una edición aún en cola sobrevive a una revocación en esta pestaña. Nunca se reenvía sola.
const paused = new Map<DraftScope, { revision: number; draft: SessionDraft | null; recover: boolean }>();
export const hasPendingQuick = (scope: DraftScope) => paused.has(scope);

function initial(scope: DraftScope) {
  const local = read(scope);
  const edit = paused.get(scope);
  if (!edit) return local;
  return { ...local, revision: edit.revision, draft: edit.draft, legacy: edit.recover ? edit.draft : null,
    error: "Hay un borrador pendiente en esta pantalla. Revisa los datos antes de reintentar." };
}

export function QuickSession({ disabled, onApply, scope, access, onPending }: QuickSessionProps) {
  const [state, setState] = useState(() => initial(scope));
  const [busy, setBusy] = useState(false);
  const revision = useRef(state.revision);
  const pending = useRef(hasPendingQuick(scope));
  const queue = useRef(Promise.resolve());
  const title = useRef<HTMLHeadingElement>(null);
  const recoveryFocus = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    return () => {
      if (document.activeElement !== button) return;
      queueMicrotask(() => {
        if (!button.isConnected && isCurrent(access) && document.activeElement === document.body &&
            !document.querySelector("dialog[open]")) title.current?.focus();
      });
    };
  }, [access]);
  const preset = SESSION_PRESETS.find(item => item.id === state.draft?.presetId) ?? first;
  const plan = state.draft?.plan ?? preset.plan;

  function reread() {
    const next = read(scope);
    if (next.revision >= 0) {
      revision.current = next.revision;
      paused.delete(scope);
      pending.current = false;
      onPending(false);
      setState(next);
    }
  }

  useEffect(() => {
    const invalidate = (event: StorageEvent) => {
      if (event.key !== null && event.key !== draftKey(scope)) return;
      if (pending.current || !isCurrent(access)) return;
      const next = read(scope);
      revision.current = next.revision;
      setState(next);
    };
    window.addEventListener("storage", invalidate);
    return () => window.removeEventListener("storage", invalidate);
  }, [scope, access]);

  function save(draft: SessionDraft | null, recover = false) {
    if (!isCurrent(access) || revision.current < 0) return;
    if (!recover) setState(old => ({ ...old, draft, legacy: null }));
    paused.set(scope, { revision: revision.current, draft, recover });
    pending.current = true;
    onPending(true);
    let saved = false;
    const work = queue.current.then(async () => {
      if (!isCurrent(access)) return;
      revision.current = await writeQuick(browserDraftStorage(), scope, revision.current, draft,
        () => isCurrent(access), recover);
      if (!isCurrent(access)) return;
      const latest = paused.get(scope);
      if (latest) latest.revision = revision.current;
      saved = true;
    }).catch(() => {
      if (isCurrent(access)) setState(old => ({ ...old, error:
        "No se guardó el borrador. Comprueba el espacio o si otra pestaña lo ha cambiado." }));
    });
    queue.current = work;
    void work.then(() => {
      if (!saved || queue.current !== work || !isCurrent(access)) return;
      const next = read(scope);
      if (next.revision !== revision.current || next.revision < 0) {
        setState(old => ({ ...old, error: "No se pudo verificar el borrador. Tu edición sigue aquí." }));
        return;
      }
      setState(next);
      paused.delete(scope);
      pending.current = false;
      onPending(false);
    });
  }

  const choose = (item: SessionPreset) => save({ presetId: item.id, plan: item.plan });
  const setPlan = (plan: SessionPlan) => save({ presetId: preset.id, plan });
  const locked = busy || state.revision < 0 || !!state.error;
  const rows = MUSCLES.filter((muscle) => muscle.id in preset.plan);
  const totals = sessionTotals(plan);

  return (
    <section aria-labelledby="session-title" className="panel p-4 sm:p-6">
      <p className="label">Sesión rápida</p>
      <h2 ref={title} id="session-title" tabIndex={-1} className="mt-1 text-xl font-semibold">
        Registra un entrenamiento
      </h2>

      {state.error && (
        <div role="alert" className="notice mt-3 space-y-2 p-3">
          <p>{state.error}</p>
          {state.revision >= 0 && (
            <button type="button" className="btn" onClick={() => save(state.legacy ?? state.draft, !!state.legacy)}>Reintentar</button>
          )}
          <button type="button" className="btn" onClick={reread}>
            {state.revision < 0 ? "Volver a leer" : "Descartar esta edición y leer la guardada"}
          </button>
        </div>
      )}
      {state.legacy && !state.error && (
        <div className="notice mt-3 space-y-2 p-3">
          <p>Hay un borrador anterior en este navegador</p>
          <button ref={recoveryFocus} type="button" className="btn" onClick={() => save(state.legacy, true)}>
            Recuperar borrador
          </button>
        </div>
      )}
      {state.draft && !state.error && (
        <div role="status" className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <span className="tag" data-tone="accent">
            Borrador de esta sesión rápida
          </span>
          <button type="button" className="btn btn-sm" disabled={locked} onClick={() => save(null)}>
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
            disabled={locked}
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
              disabled={locked}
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
          disabled={disabled || locked || totals.groups === 0}
          onClick={async () => {
            if (pending.current || busy) return;
            setBusy(true);
            const saved = await onApply(plan, `Sesión ${preset.label}: +${formatSets(totals.sets)}`);
            if (!isCurrent(access)) return;
            if (saved) save(null);
            setBusy(false);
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
