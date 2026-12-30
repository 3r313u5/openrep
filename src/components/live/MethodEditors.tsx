import { useLayoutEffect, useRef, useState } from "react";
import type { LoadMode, MethodProfile, PlanSlot, PositionAdjustment, SessionPosition, SetFigures, VariantId } from "@/lib/method/contracts";
import { LIVE_LIMITS } from "@/lib/live-session";
import { EQUIPMENT, EQUIPMENT_LABELS, EXERCISES, exerciseById, substitutesFor } from "@/lib/training-exercises";
import { validSlot, withinLimits } from "@/lib/method/validation";
import { proposeNextSet } from "@/lib/method/progression";
import { type MethodDraft } from "@/lib/method/session";
import { MethodFields } from "./MethodFields";
import { exerciseName, figuresText, loadLabels, numberText, positionLabel, showEffort, validateFields, type Field } from "./method-session";

export function SlotEditor({ draft, replace, profile, busy, onSave }: {
  draft: MethodDraft; replace?: SessionPosition; profile: MethodProfile | null; busy: boolean;
  onSave: (slot: PlanSlot) => void;
}) {
  const [variant, setVariant] = useState<VariantId | "">("");
  const [seconds, setSeconds] = useState(replace?.unit === "seconds");
  const [error, setError] = useState("");
  const form = useRef<HTMLDivElement>(null);
  const unavailable = profile?.equipment && EQUIPMENT.filter(item => !profile.equipment?.includes(item));
  const alternatives = replace ? substitutesFor(replace.variant, { unavailable: unavailable ?? [] }) : [];
  const selected = exerciseById(variant);

  function save() {
    if (busy) return;
    const field = (name: string) => form.current!.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`)!;
    function invalid(name: string, message: string) {
      setError(message);
      field(name).focus();
    }
    const read = (name: string) => {
      const text = field(name).value.trim();
      return !text ? null : /^\d+([.,]\d+)?$/.test(text) ? Number(text.replace(",", ".")) : NaN;
    };
    if (!selected) return invalid("variant", "Elige un ejercicio");
    const count = draft.positions.filter(p => p.variant === selected.id).length;
    if (count >= LIVE_LIMITS.setsPerExerciseMax) return invalid("variant", "Has llegado al máximo de 20 series");
    const mode = field("mode").value as LoadMode;
    const restSec = read("rest");
    const target = { reps: seconds ? null : read("quantity"), seconds: seconds ? read("quantity") : null,
      weightKg: seconds ? null : read("load"), rir: null, restSec };
    const slot: PlanSlot = { variant: selected.id, slotId: replace?.positionId ?? crypto.randomUUID(),
      ordinal: replace?.ordinal ?? draft.positions.length + 1, unit: seconds ? "seconds" : "reps", loadMode: mode,
      kind: replace?.kind ?? (field("kind").value === "warmup" ? "warmup" : "work"), target };
    if (!validSlot({ ...slot, target: { ...target, restSec: null, weightKg: null } })) {
      return invalid("quantity", seconds ? "Revisa los segundos" : "Revisa las repeticiones");
    }
    if (!validSlot({ ...slot, target: { ...target, restSec: null } })) {
      return invalid("load", "Completa el peso, por ejemplo 62,5");
    }
    if (!validSlot(slot)) return invalid("rest", "Usa de 0 a 600 segundos en pasos de 15 o deja el descanso abierto");
    if (!withinLimits(replace ? draft.positions.map(p => p === replace ? { ...p, variant: selected.id } : p)
      : [...draft.positions, slot])) return invalid("variant", "Has llegado al máximo de 15 ejercicios");
    onSave(slot);
  }

  return (
    <div className="ms-stack" ref={form}>
      {replace && <p>Solo cambia la {positionLabel(draft.positions, replace, true)} de {exerciseName(replace)}.</p>}
      <label>Ejercicio
        <select name="variant" value={variant} onChange={event => {
          const next = exerciseById(event.target.value);
          setVariant(next?.id ?? "");
          setSeconds(next ? next.id === "plancha" : false);
        }}>
          <option value="">Elige un ejercicio</option>
          {alternatives.map(({ exercise: ex, match }) => <option key={ex.id} value={ex.id}>
            {ex.name} · {match === "pattern" ? "Mismo movimiento" : match === "group" ? "Mismo grupo" : "Apoyo"}
          </option>)}
          {EXERCISES.filter(ex => ex.id !== replace?.variant && !alternatives.some(a => a.exercise.id === ex.id) &&
            (!replace || !unavailable?.includes(ex.equipment))).map(ex => <option key={ex.id} value={ex.id}>
            {ex.name} · {EQUIPMENT_LABELS[ex.equipment]}
          </option>)}
        </select>
      </label>
      {selected && <p>{selected.name} · {EQUIPMENT_LABELS[selected.equipment]}</p>}
      {!replace && <label>Tipo de serie<select name="kind"><option value="work">Trabajo</option>
        <option value="warmup">Aproximación</option></select></label>}
      <label>Unidad<select value={seconds ? "s" : "r"} onChange={e => setSeconds(e.target.value === "s")}>
        <option value="r">Repeticiones</option><option value="s">Segundos</option>
      </select></label>
      <label>Modalidad de carga<select name="mode" key={variant} defaultValue={selected?.equipment === "peso_corporal" ? "bodyweight" : "total"}>
        <option value="total">Peso total</option><option value="per_side">Peso por lado</option>
        <option value="bodyweight">Peso corporal</option>
      </select></label>
      {!seconds && <label>Peso en kg o lastre opcional<input key={variant} inputMode="decimal" name="load" /></label>}
      <label>{seconds ? "Segundos" : "Repeticiones"}<input name="quantity" key={String(seconds)} inputMode="numeric" /></label>
      <label>Descanso en segundos<input name="rest" placeholder="Abierto" inputMode="numeric"
        defaultValue={numberText(replace?.target?.restSec)} /></label>
      <p className="ms-error" role="status">{error}</p>
      <button className="ms-primary" type="button" onClick={save}>{replace ? "Sustituir serie" : "Preparar serie"}</button>
    </div>
  );
}

export function EditFigures({ row, label, busy, advanced, onSave, observed, onKeep, onNotice }: {
  row: SessionPosition; label: string; busy: boolean; advanced: boolean;
  observed?: SessionPosition; onKeep: () => void; onNotice: (text: string) => void;
  onSave: (values: SetFigures, edit: PositionAdjustment) => void;
}) {
  const fields = useRef<HTMLDivElement>(null);
  const compare = useRef<HTMLHeadingElement>(null);
  const comparison = observed && figuresText(observed);
  useLayoutEffect(() => { compare.current?.focus(); }, [comparison]);
  const [error, setError] = useState<{ field: Field; message: string } | null>(null);
  const [original] = useState<PositionAdjustment>(() => {
    const current = row.done ?? row.proposal;
    return { weightKg: numberText(current?.weightKg), [row.unit]: numberText(current?.[row.unit]),
      ...(row.done ? { rir: numberText(row.done.rir) } : {}) };
  });
  const [edit, setEdit] = useState(original);
  const visible = !!row.done && showEffort(row, advanced);
  function save() {
    const result = validateFields(row, visible, edit);
    if (!result.values) {
      setError({ field: result.field, message: result.error });
      fields.current?.querySelector<HTMLInputElement>(`[data-field="${result.field}"]`)?.focus();
      return;
    }
    const changed = Object.fromEntries(Object.entries(edit).filter(([field, value]) => original[field as Field] !== value));
    onSave({ ...result.values, rir: row.done ? result.values.rir : row.proposal?.rir ?? null }, changed);
  }
  return (
    <div className="ms-stack" ref={fields}>
      <p>{exerciseName(row)} · {label}</p>
      {observed ? <>
        <h3 ref={compare} tabIndex={-1}>Comparar versiones</h3>
        <p>En el navegador · {figuresText(observed)}</p>
        <p>Tu edición</p>
      </> : row.done ? <p>Se conservan la hora de registro y el descanso.</p> :
        <p>Propuesta · {figuresText(row)}</p>}
      <MethodFields row={{ ...row, adjustment: edit }} rir={visible} busy={busy} error={error}
        onChange={(value, _, cleared) => {
          if (value === edit) return;
          setEdit(value ?? {});
          setError(null);
          onNotice(cleared ? "RIR sin dato" : "");
        }} />
      {observed ? <>
        <button type="button" data-intent="keep" onClick={onKeep}>Conservar valores del navegador</button>
        {row.done && observed.done && row.unit === observed.unit && row.variant === observed.variant &&
          <button type="button" data-intent="correct" onClick={save}>Aplicar mi edición</button>}
      </> : <button type="button" data-intent="save-edit" className="ms-primary" onClick={save}>Guardar valores</button>}
    </div>
  );
}

export function Progression({ positions, row, previous, onSave }: {
  positions: MethodDraft["positions"]; row: SessionPosition; previous: SessionPosition; onSave: (values: SetFigures) => void;
}) {
  const [step, setStep] = useState("");
  const [technique, setTechnique] = useState(false);
  const proposal = row.target && /^\d+([.,]\d+)?$/.test(step) ? proposeNextSet({
    previous, next: { slotId: row.positionId, ordinal: row.ordinal, variant: row.variant, kind: row.kind,
      unit: row.unit, loadMode: row.loadMode, target: row.target },
    level: "advanced", techniqueConfirmed: technique, incrementKg: Number(step.replace(",", ".")),
  }) : null;
  return (
    <div className="ms-stack">
      <p>{exerciseName(previous)} · {positionLabel(positions, previous)} · {figuresText(previous)}</p>
      <label>Paso disponible en kg · {loadLabels[row.loadMode]}
        <input inputMode="decimal" value={step} onChange={e => setStep(e.target.value)} />
      </label>
      <label><input type="checkbox" checked={technique} onChange={e => setTechnique(e.target.checked)} /> Mantuve la técnica</label>
      {proposal ? <>
        <p>{proposal.message}</p><p>{figuresText(row, proposal.values)}</p>
        <button type="button" className="ms-primary" onClick={() => onSave(proposal.values)}>Usar en la {positionLabel(positions, row, true)}</button>
      </> : step && technique && <p>No hay un ajuste compatible con estos datos.</p>}
    </div>
  );
}
