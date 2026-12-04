"use client";

import { useCallback, useId, useState } from "react";
import { Minus, Plus, X } from "lucide-react";

import { formatReading } from "@/lib/training-model";

interface NumberFieldProps {
  /** Etiqueta visible y nombre accesible del grupo: «Repeticiones». */
  label: string;
  /** Texto breve bajo la etiqueta («kg», «s»), solo visual. */
  unit?: string;
  value: number | null;
  min: number;
  max: number;
  /** Paso de validez: el valor ha de ser múltiplo de esto (0,25 kg, 0,5 de RIR, 15 s…). */
  step: number;
  /** Cuánto suman o restan − y + (por defecto, `step`). */
  stepBy?: number;
  /** `true`: se puede dejar sin dato (campo vacío o ×). `false`: el valor es obligatorio. */
  nullable: boolean;
  integer?: boolean;
  disabled?: boolean;
  onChange: (value: number | null) => void;
  /**
   * Avisa, en cada pulsación, de si lo escrito vale (`false` mientras haya texto que no se puede
   * guardar). Lo inválido no llega a `onChange`: quien usa el valor debe bloquear su acción para no
   * usar en silencio el anterior (`useFieldValidity`).
   */
  onValidity?: (valid: boolean) => void;
}

/**
 * Campos con texto inválido de un formulario. Mientras `invalid` sea `true`, la acción que usa esos
 * valores (Añadir, Hecha, Guardar objetivo) queda bloqueada: el valor anterior no se usa en silencio.
 */
export function useFieldValidity() {
  const [fields, setFields] = useState<ReadonlySet<string>>(() => new Set());
  const report = useCallback((field: string, valid: boolean) => {
    setFields((current) => {
      if (current.has(field) !== valid) return current;
      const next = new Set(current);
      if (valid) next.delete(field);
      else next.add(field);
      return next;
    });
  }, []);
  return { invalid: fields.size > 0, report };
}

const snap = (value: number, step: number) => Math.round(value / step) * step + 0;

/**
 * Campo numérico para el móvil: − valor + (× opcional), con blancos táctiles de 44 px.
 *
 * - `null` es «sin dato» y nunca se convierte en 0: restar sobre «sin dato» no hace nada y sumar
 *   parte del mínimo.
 * - Lo que se teclea se valida al salir del campo o con Intro (admite coma decimal). Un valor
 *   fuera de rango o de paso es un error visible; no se redondea en silencio. Mientras haya texto
 *   inválido se avisa con `onValidity(false)` para que la acción que lo usa se bloquee.
 * - Los botones en un límite usan `aria-disabled` en lugar de `disabled`, para no perder el foco
 *   al pulsar varias veces seguidas.
 */
export function NumberField({
  label,
  unit,
  value,
  min,
  max,
  step,
  stepBy = step,
  nullable,
  integer = false,
  disabled = false,
  onChange,
  onValidity,
}: NumberFieldProps) {
  const id = useId();
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const rangeText = `Escribe un valor entre ${formatReading(min)} y ${formatReading(max)}${
    step === 1 ? "" : ` en pasos de ${formatReading(step)}`
  }${nullable ? ", o deja el campo vacío para «sin dato»" : ""}.`;

  const parse = (raw: string): { ok: true; value: number | null } | { ok: false } => {
    const trimmed = raw.trim().replace(/^(\d+),(\d+)$/, "$1.$2");
    if (trimmed === "") return nullable ? { ok: true, value: null } : { ok: false };
    if (!/^\d+(\.\d+)?$/.test(trimmed)) return { ok: false };
    const n = Number(trimmed);
    if (!Number.isFinite(n) || n < min || n > max) return { ok: false };
    if (Math.abs(n / step - Math.round(n / step)) > 1e-7) return { ok: false };
    if (integer && !Number.isInteger(n)) return { ok: false };
    return { ok: true, value: n + 0 };
  };

  const commit = () => {
    if (text === null) return;
    const parsed = parse(text);
    if (parsed.ok) {
      setText(null);
      setError(null);
      onValidity?.(true);
      if (parsed.value !== value) onChange(parsed.value);
    } else {
      setError(rangeText);
    }
  };

  const apply = (next: number | null) => {
    setText(null);
    setError(null);
    onValidity?.(true);
    onChange(next);
  };

  const atMin = value !== null && value <= min;
  const atMax = value !== null && value >= max;
  const cannotSubtract = value === null || atMin;

  const subtract = () => {
    if (disabled || cannotSubtract) return;
    apply(Math.max(min, snap(value - stepBy, step)));
  };
  const add = () => {
    if (disabled || atMax) return;
    apply(Math.min(max, snap(value === null ? Math.max(min, stepBy) : value + stepBy, step)));
  };

  const shown = text ?? formatReading(value, "");
  const inputId = `${id}-input`;
  const errorId = `${id}-error`;

  return (
    <div className="live-field-row">
      <label htmlFor={inputId} className="live-field-label">
        {label}
        {unit && <span className="text-fg-soft"> · {unit}</span>}
      </label>
      <div className="live-numfield" role="group" aria-label={label}>
        <button
          type="button"
          className="live-num-btn"
          aria-label={`Restar ${formatReading(stepBy)} a ${label}`}
          aria-disabled={disabled || cannotSubtract}
          onClick={subtract}
        >
          <Minus aria-hidden className="h-4 w-4" />
        </button>
        <input
          id={inputId}
          className="live-num-input num"
          type="text"
          inputMode={integer || step >= 1 ? "numeric" : "decimal"}
          autoComplete="off"
          enterKeyHint="done"
          value={shown}
          placeholder={nullable ? "—" : undefined}
          disabled={disabled}
          aria-invalid={error !== null}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => {
            setText(event.target.value);
            setError(null);
            onValidity?.(parse(event.target.value).ok);
          }}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commit();
            } else if (event.key === "Escape" && text !== null) {
              setText(null);
              setError(null);
              onValidity?.(true);
            }
          }}
        />
        <button
          type="button"
          className="live-num-btn"
          aria-label={`Sumar ${formatReading(stepBy)} a ${label}`}
          aria-disabled={disabled || atMax}
          onClick={add}
        >
          <Plus aria-hidden className="h-4 w-4" />
        </button>
        {nullable && (
          <button
            type="button"
            className="live-num-btn"
            aria-label={`Dejar ${label} sin dato`}
            aria-disabled={disabled || value === null}
            onClick={() => {
              if (!disabled && value !== null) apply(null);
            }}
          >
            <X aria-hidden className="h-4 w-4" />
          </button>
        )}
      </div>
      {error && (
        <p id={errorId} role="alert" className="live-field-error">
          {error}
        </p>
      )}
    </div>
  );
}
