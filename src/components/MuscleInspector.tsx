"use client";

import { useId, useState } from "react";

import {
  VIEW_LABELS,
  VOLUME_MAX,
  adjustReading,
  formatReading,
  intensity,
  parseReadingInput,
} from "@/lib/training-model";
import type { Muscle, MuscleAccount, Reading } from "@/lib/training-model";

interface InspectorProps {
  muscle: Muscle;
  /** Series anotadas a mano: es lo único que este panel edita. */
  value: Reading;
  /** Desglose del grupo: a mano, de ejercicios, secundarias y total contable. */
  account: MuscleAccount;
  /** Máximo semanal de series directas, para situar el grupo en la escala. */
  max: Reading;
  disabled: boolean;
  onSet: (value: Reading, summary: string) => void;
}

const ADDS = [0.5, 1, 2, 3] as const;

/** Entrada directa. Se monta de nuevo (key) cuando cambia el grupo o su valor guardado. */
function DirectEntry({ muscle, value, disabled, onSet }: Omit<InspectorProps, "max" | "account">) {
  const [draft, setDraft] = useState(value === null ? "" : formatReading(value));
  const [error, setError] = useState("");
  const inputId = useId();
  const helpId = useId();

  return (
    <form
      noValidate
      className="mt-5 border-t border-[color:var(--panel-border)] pt-4"
      onSubmit={(event) => {
        event.preventDefault();
        const parsed = parseReadingInput(draft);
        if (!parsed.ok) {
          setError(parsed.error);
          return;
        }
        setError("");
        onSet(parsed.value, `${muscle.label}: ${formatReading(parsed.value)}`);
      }}
    >
      <label htmlFor={inputId} className="label block">
        Valor exacto anotado a mano
      </label>
      <div className="mt-2 flex gap-2">
        <input
          id={inputId}
          className="field num"
          type="text"
          inputMode="decimal"
          autoComplete="off"
          placeholder="sin dato"
          value={draft}
          disabled={disabled}
          aria-invalid={error !== ""}
          aria-describedby={helpId}
          onChange={(event) => {
            setDraft(event.target.value);
            if (error) setError("");
          }}
        />
        <button type="submit" className="btn btn-primary flex-none" disabled={disabled}>
          Aplicar
        </button>
      </div>
      <p
        id={helpId}
        role={error ? "alert" : undefined}
        className={`mt-2 text-xs ${error ? "text-danger" : "text-fg-soft"}`}
      >
        {error || `De 0 a ${VOLUME_MAX} en pasos de 0,5. Vacío = sin dato; 0 = descanso explícito.`}
      </p>
    </form>
  );
}

export function MuscleInspector({ muscle, value, account, max, disabled, onSet }: InspectorProps) {
  const direct = account.direct;
  const level = intensity(direct, max);
  const share =
    direct !== null && max !== null && max > 0 ? Math.round((direct / max) * 100) : null;

  const caption =
    direct === null
      ? "Sin registrar esta semana"
      : direct === 0
        ? "Cero explícito: descanso anotado"
        : `${direct === 1 ? "serie directa" : "series directas"} esta semana`;

  // Directas y secundarias siempre por separado: el total contable no las mezcla a escondidas.
  const breakdown: [string, Reading][] = [
    ["Anotadas a mano", account.manual],
    ["De ejercicios y sesiones (principal)", account.primary],
    ["Secundarias", account.secondary],
    ["Total contable (1 + 0,5)", account.countable],
  ];

  return (
    <section aria-labelledby="inspector-title" className="panel p-4 sm:p-6">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="label">Músculo seleccionado</p>
          <h2 id="inspector-title" className="mt-1 truncate text-2xl font-semibold">
            {muscle.label}
          </h2>
        </div>
        <span className="tag mt-1">{VIEW_LABELS[muscle.view]}</span>
      </div>

      <div className="mt-4 flex items-end gap-3" aria-live="polite">
        <span className="swatch mb-2.5" data-level={level} aria-hidden="true" />
        <p className="num text-5xl font-medium leading-none tracking-tight">
          {formatReading(direct, "—")}
        </p>
        <p className="pb-1 text-sm text-fg-soft">
          {caption}
          {share !== null && direct !== 0 && (
            <>
              <br />
              <span className="num">{share}</span> % del máximo semanal
            </>
          )}
        </p>
      </div>

      <dl
        aria-label={`Desglose de ${muscle.label}`}
        className="mt-4 grid grid-cols-2 gap-x-4 gap-y-1.5 border-t border-[color:var(--panel-border)] pt-3 text-sm"
      >
        {breakdown.map(([label, reading]) => (
          <div key={label} className="flex items-baseline justify-between gap-2">
            <dt className="text-fg-soft">{label}</dt>
            <dd className="num font-semibold">{formatReading(reading, "—")}</dd>
          </div>
        ))}
      </dl>

      <div role="group" aria-label={`Ajuste rápido de ${muscle.label}`} className="mt-5">
        <p className="label mb-2">Anotación manual</p>
        <div className="grid grid-cols-5 gap-2">
          {ADDS.map((delta) => (
            <button
              key={delta}
              type="button"
              className="btn num px-0"
              disabled={disabled || value === VOLUME_MAX}
              aria-label={`Sumar ${formatReading(delta)} series a ${muscle.label}`}
              onClick={() =>
                onSet(adjustReading(value, delta), `${muscle.label} +${formatReading(delta)}`)
              }
            >
              +{formatReading(delta)}
            </button>
          ))}
          <button
            type="button"
            className="btn num px-0"
            disabled={disabled || value === null || value === 0}
            aria-label={`Restar 0,5 series a ${muscle.label}`}
            onClick={() => onSet(adjustReading(value, -0.5), `${muscle.label} −0,5`)}
          >
            −0,5
          </button>
        </div>
        <div className="mt-2 grid grid-cols-2 gap-2">
          <button
            type="button"
            className="btn"
            disabled={disabled || value === 0}
            aria-label={`Poner ${muscle.label} a 0: descanso explícito`}
            onClick={() => onSet(0, `${muscle.label} a 0`)}
          >
            Poner a 0
          </button>
          <button
            type="button"
            className="btn"
            disabled={disabled || value === null}
            aria-label={`Limpiar ${muscle.label}: dejar sin dato`}
            onClick={() => onSet(null, `${muscle.label} sin dato`)}
          >
            Sin dato
          </button>
        </div>
      </div>

      <DirectEntry
        key={`${muscle.id}:${value}`}
        muscle={muscle}
        value={value}
        disabled={disabled}
        onSet={onSet}
      />
    </section>
  );
}
