import { useId, useLayoutEffect, useRef, useState } from "react";
import type { SetFigures, SetUnit, VariantId } from "@/lib/method/contracts";
import { EXERCISES } from "@/lib/training-exercises";
import { parseSetValues } from "@/lib/live-session";
import { RULES } from "@/lib/method/rules";
import css from "./profile.module.css";

export function VariantField({variant, change, all = false}: {
  variant: VariantId | ""; change: (id: VariantId | "") => void; all?: boolean;
}) {
  const selected = EXERCISES.find(ex => ex.id === variant);
  return <label>Variante
    <select name="variant" value={variant} onChange={e => change(e.target.value as VariantId | "")}>
      <option value="">{all ? "Todas las variantes" : "Elige un ejercicio"}</option>
      {EXERCISES.map(ex => <option key={ex.id} value={ex.id}>{ex.name}</option>)}
    </select>
    {selected && <span aria-hidden="true" className={css.muted}>{selected.name}</span>}
  </label>;
}

export class FigureError extends Error {
  field: keyof SetFigures;
  announce: boolean;

  constructor(form: HTMLFormElement, field: keyof SetFigures, text: string) {
    super(text);
    this.field = field;
    this.announce = document.activeElement === form.elements.namedItem(field);
  }
}

function FigureInput({name, label, value, validation, onClear}: {
  name: keyof SetFigures; label: string; value: string | number; validation?: FigureError;
  onClear?: () => void;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [empty, setEmpty] = useState(value === "");
  const [cleared, announce] = useState(false);
  const error = validation?.field === name ? validation : undefined;
  useLayoutEffect(() => {
    if (!error) return;
    input.current?.focus({preventScroll:true});
    input.current?.parentElement?.scrollIntoView({block:"center", behavior:"instant"});
  }, [error]);
  return <div>
    <label htmlFor={id}>{label}</label>
    <input ref={input} id={id} name={name} defaultValue={value}
      onInput={onClear ? event => {setEmpty(!event.currentTarget.value); announce(false);} : undefined}
      inputMode={name === "reps" || name === "seconds" ? "numeric" : "decimal"}
      placeholder={name === "rir" ? "Sin dato" : undefined}
      aria-invalid={error ? true : undefined} aria-describedby={error ? id + "-error" : undefined}/>
    {/* Si el foco ya estaba aquí, el cambio de foco no puede comunicar el error. */}
    {error && <p className={css.fieldError} id={id + "-error"} role={error.announce ? "alert" : undefined}>
      {error.message}
    </p>}
    {onClear && <>
      <button type="button" className={css.clearRir} aria-disabled={empty} onClick={() => {
        if (empty || !input.current?.value) return;
        input.current.value = "";
        setEmpty(true);
        onClear();
        announce(true);
      }}>Borrar RIR</button>
      <p role="status">{cleared && "RIR sin dato"}</p>
    </>}
  </div>;
}

export function FiguresFields({unit, initial, max = false, draft = {}, validation, editRir, onClear}: {
  unit: SetUnit; initial?: SetFigures; max?: boolean; draft?: Record<string, string>;
  validation?: FigureError; editRir?: boolean; onClear?: () => void;
}) {
  return <>
    {unit === "reps" && <FigureInput name="weightKg" label="Peso (kg)" validation={validation}
      value={draft.weightKg ?? initial?.weightKg?.toString().replace(".", ",") ?? ""}/>}
    {!max && <FigureInput name={unit} label={unit === "seconds" ? "Segundos" : "Repeticiones"}
      validation={validation} value={draft[unit] ?? initial?.[unit] ?? ""}/>}
    {!max && editRir !== false && <FigureInput name="rir" label={editRir ? "RIR percibido" : "RIR informado (opcional)"}
      onClear={onClear} validation={validation}
      value={draft.rir ?? initial?.rir?.toString().replace(".", ",") ?? ""}/>}
  </>;
}

export function invalid(form: HTMLFormElement, name: string, text: string): never {
  const input = form.elements.namedItem(name);
  if (input instanceof HTMLElement) {
    input.focus();
    input.setAttribute("aria-invalid", "true");
    input.addEventListener("input", () => input.removeAttribute("aria-invalid"), {once:true});
  }
  throw new Error(text);
}

export function decimal(raw: FormDataEntryValue | null) {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  return /^\d+(?:[,.]\d+)?$/.test(text) ? Number(text.replace(",", ".")) : NaN;
}

export function readFigures(form: HTMLFormElement, unit: SetUnit, max = false): SetFigures {
  const data = new FormData(form);
  const fields: SetFigures = {
    reps: max ? 1 : decimal(data.get("reps")), weightKg: decimal(data.get("weightKg")),
    seconds:decimal(data.get("seconds")), rir:decimal(data.get("rir")),
  };
  if (unit === "seconds") {
    const {min, max} = RULES["limits.secondsPerSet"].value;
    if (!fields.seconds || !Number.isInteger(fields.seconds) || fields.seconds < min || fields.seconds > max)
      throw new FigureError(form, "seconds", "Indica entre " + min + " y " + max + " segundos enteros.");
  }
  if (/^\d+[,.]$/.test(String(data.get("weightKg")).trim()))
    throw new FigureError(form, "weightKg", "Completa el peso, por ejemplo 62,5");
  if (max && !fields.weightKg) throw new FigureError(form, "weightKg", "Indica el peso máximo probado.");
  for (const key of ["weightKg","reps","rir"] as const) {
    const result = parseSetValues({weightKg:null, reps:null, rir:null, [key]:fields[key]});
    if (!result.ok) throw new FigureError(form, key, result.error);
  }
  return fields;
}
