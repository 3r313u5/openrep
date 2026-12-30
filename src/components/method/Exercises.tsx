import { useLayoutEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { LIVE_LIMITS as limits } from "@/lib/live-session";
import { EXERCISES, exerciseById } from "@/lib/training-exercises";
import type { InterviewAnswers, LoadMode, PlanDay, PlanSlot, VariantId } from "@/lib/method/contracts";
import { answered, editSlot, removeSlots, reorderSlots } from "@/lib/method/plan";
import { canGroupManually } from "@/lib/method/progression";
import { RULES } from "@/lib/method/rules";
import { validDay, validSlot } from "@/lib/method/validation";
import { ExerciseChoices, toggle } from "./Interview";
import { exerciseName, positionName, replaceExercise } from "./model";
import { Action, decimal, focusField, numberOf } from "./ui";
import s from "./Method.module.css";

export function slotText(slot: PlanSlot, day?: PlanDay) {
  const { weightKg, rir, restSec, seconds, reps } = slot.target;
  const weight = weightKg === null ? "" : decimal(weightKg) + " kg" +
    (slot.loadMode === "per_side" ? " por lado" : slot.loadMode === "unknown" ? " sin convención" : "") + " × ";
  const repetitions = reps === null ? "Repeticiones libres" : reps === 1 ? "1 rep" : reps + " reps";
  return (day ? positionName(day, slot) + " · " : slot.kind === "warmup" ? "Aproximación · " : "") +
    (slot.unit === "seconds" ? seconds + " s" : weight + repetitions) +
    (rir !== null ? " · RIR objetivo " + decimal(rir) : "") +
    (restSec === null ? " · Descanso abierto" : " · Descanso " + restSec + " s");
}

type Edit = { variant?: VariantId; rows: PlanSlot[]; replace?: boolean };

type Props = {
  day: PlanDay;
  edit: Edit;
  advanced: boolean;
  answers: InterviewAnswers;
  update: (day: PlanDay, focus: string) => void;
  cancel: () => void;
};

function loadMode(id: VariantId): LoadMode {
  const material = exerciseById(id)!.equipment;
  return material === "peso_corporal" ? "bodyweight" : material === "mancuernas" ? "unknown" : "total";
}

export function ExerciseForm({ day, edit, advanced, answers, update, cancel }: Props) {
  const [variant, setVariant] = useState(edit.replace ? undefined : edit.variant);
  const [error, setError] = useState("");
  const formRef = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => {
    const submit = formRef.current?.querySelector("button[type=submit]");
    if (error && submit && submit === document.activeElement) {
      submit.scrollIntoView({ block: "nearest", behavior: "instant" });
    }
  }, [error]);
  const first = edit.rows[0];
  const initial = first && !edit.replace ? first.target : null;
  const seconds = variant === "plancha";
  const equipment = answered(answers, "equipment");
  const avoid = answered(answers, "avoid") ?? [];
  const choices = EXERCISES.filter(e => (!equipment || equipment.includes(e.equipment)) && !avoid.includes(e.id) &&
    e.id !== edit.variant && !day.slots.some(row => row.variant === e.id)).map(e => e.id);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const values = new FormData(form);
    const get = (field: string) => numberOf(String(values.get(field) ?? ""));
    const fail = (field: string, message: string) => { focusField(form, field); setError(message); };
    if (!variant) return fail("search", "Elige un ejercicio.");
    const mode = (values.get("mode") as LoadMode | null) ?? loadMode(variant);
    const count = first ? edit.rows.length : get("count");
    if (!count || count < 1 || !Number.isInteger(count) || count > limits.setsPerExerciseMax) {
      return fail("count", "Elige entre 1 y " + limits.setsPerExerciseMax + " series.");
    }
    const target = { reps: get("reps"), seconds: get("seconds"), weightKg: get("weightKg"),
      rir: advanced ? get("rir") : initial?.rir ?? null, restSec: get("restSec") };
    if (!edit.replace) {
      const duration = RULES["limits.secondsPerSet"].value;
      if (seconds && (!target.seconds || !Number.isInteger(target.seconds) || target.seconds < duration.min ||
        target.seconds > duration.max)) return fail("seconds", "Indica entre " + duration.min + " y " + duration.max + " segundos.");
      if (!seconds && target.reps !== null && (!Number.isInteger(target.reps) || target.reps < limits.repsMin ||
        target.reps > limits.repsMax)) return fail("reps", "Indica entre 1 y " + limits.repsMax + " repeticiones.");
      if (target.weightKg !== null && (!(target.weightKg >= 0 && target.weightKg <= limits.weightMaxKg) ||
        target.weightKg % limits.weightStepKg !== 0)) return fail("weightKg", "Revisa los kilos. Usa pasos de 0,25 kg.");
      if (target.weightKg !== null && mode === "unknown") return fail("mode", "Indica si el peso es total o por lado.");
      if (target.rir !== null && (!(target.rir >= 0 && target.rir <= limits.rirMax) || target.rir % limits.rirStep !== 0)) {
        return fail("rir", "Revisa el margen. Usa pasos de 0,5.");
      }
      if (target.restSec !== null && (!(target.restSec >= 0 && target.restSec <= limits.restMaxSec) ||
        target.restSec % limits.restStepSec !== 0)) return fail("restSec", "Usa descansos de 0 a 600 segundos en pasos de 15.");
    }
    try {
      const unit = seconds ? "seconds" : "reps";
      if (edit.replace) {
        if (edit.rows.some(row => row.unit !== unit)) return fail("search", "La unidad cambia. Añade este ejercicio por separado.");
        const next = replaceExercise(day, edit.rows, variant, mode);
        if (!next) return setError("Las series han cambiado. Cancela y vuelve a elegir el ejercicio.");
        return update(next, first.slotId);
      }
      let next = day;
      let focus = "";
      for (let i = 0; i < count; i++) {
        const original = edit.rows[i];
        const slot: PlanSlot = {
          slotId: original?.slotId ?? crypto.randomUUID(), variant,
          ordinal: original?.ordinal ?? Math.max(0, ...next.slots.map(row => row.ordinal)) + 1,
          kind: values.get("warmup") ? "warmup" : "work",
          loadMode: mode, unit, target,
        };
        if (!validSlot(slot)) return fail("reps", "Revisa los valores de la serie.");
        next = editSlot(next, slot);
        focus ||= slot.slotId;
      }
      update(next, focus);
    } catch { setError("Se admiten hasta " + limits.planMax + " ejercicios y " + limits.setsPerExerciseMax + " series por ejercicio."); }
  }
  return <form ref={formRef} className={s.stack} onSubmit={submit}
    onChange={event => (event.target as HTMLElement).removeAttribute("aria-invalid")}>
    {!first || edit.replace ? <ExerciseChoices choices={choices} selected={variant ? [variant] : []}
      update={ids => setVariant(ids[0])} one/> : <strong>{exerciseName(first.variant)}</strong>}
    {edit.replace && <p>Se mantienen las series y sus descansos. Revisa el peso en la nueva variante.</p>}
    {variant && <div className={s.group} key={variant}>
      {!first && <label>Series<input inputMode="numeric" name="count" defaultValue="1"/></label>}
      {!seconds && <label>Cómo mides el peso
        <select name="mode" defaultValue={initial ? first.loadMode : loadMode(variant)}>
          <option value="total">Total</option><option value="per_side">Por lado</option>
          <option value="bodyweight">Corporal</option><option value="unknown">Sin definir</option>
        </select></label>}
      {!edit.replace && <>
        {seconds ? <label>Duración (s)<input name="seconds" inputMode="numeric" defaultValue={decimal(initial?.seconds)}/></label> :
          <div className={s.grid}>
            <label>Repeticiones<input name="reps" inputMode="numeric" defaultValue={decimal(initial?.reps)}/></label>
            <label>Peso (kg)<input name="weightKg" inputMode="decimal" defaultValue={decimal(initial?.weightKg)}/></label>
          </div>}
        {advanced && <label>RIR objetivo<input name="rir" inputMode="decimal" defaultValue={decimal(initial?.rir)}/></label>}
        <label>Descanso (s)<input name="restSec" inputMode="numeric" defaultValue={decimal(initial?.restSec)}/></label>
        <p className={s.muted}>Deja el descanso vacío si es abierto. Cero indica que no descansas.</p>
        <label className={s.choice}><input type="checkbox" name="warmup" defaultChecked={first?.kind === "warmup"}/>Aproximación</label>
      </>}
    </div>}
    <Action onClick={cancel}>Cancelar</Action>
    <p role="status" className={s.danger}>{error}</p>
    <Action primary type="submit">{edit.replace ? "Sustituir ejercicio" : first ? first.kind === "warmup" ? "Aplicar a la aproximación" : "Aplicar a la serie" : "Añadir al día"}</Action>
  </form>;
}

export function GroupForm({ day, update, cancel }: Pick<Props, "day" | "update" | "cancel">) {
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState("");
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const between = numberOf(String(data.get("between")));
    const after = numberOf(String(data.get("after")));
    const rows = day.slots.filter(slot => selected.includes(slot.slotId));
    if (between === null || after === null || !canGroupManually("advanced", rows, between, after)) {
      setError("Elige dos o tres series de trabajo con la misma unidad, carga compatible y el mismo descanso final. Indica ambos descansos en pasos de 15 segundos.");
      return;
    }
    const rest = removeSlots(day, selected);
    const ids = rest.slots.map(slot => slot.slotId);
    ids.splice(day.slots.indexOf(rows[0]), 0, ...rows.map(slot => slot.slotId));
    const ordered = reorderSlots(day, ids);
    const next = { ...ordered, slots: ordered.slots.map(slot =>
      selected.includes(slot.slotId) && slot.slotId !== rows.at(-1)?.slotId
        ? { ...slot, target: { ...slot.target, restSec: between } } : slot) };
    if (validDay(next)) update(next, rows[0].slotId);
  }
  return <form className={s.stack} onSubmit={submit}>
    <p>Se colocarán juntas, en el orden del día. Solo se guardan el orden y los descansos.</p>
    {day.slots.filter(row => row.kind === "work").map(row => <label key={row.slotId} className={s.choice}>
      <input type="checkbox" checked={selected.includes(row.slotId)} onChange={() => setSelected(toggle(selected, row.slotId))}/>
      <span>{positionName(day, row)} · {exerciseName(row.variant)} · {slotText(row)}</span></label>)}
    <label>Entre series (s)<input name="between" inputMode="numeric"/></label>
    <label>Descanso final actual (s)<input name="after" inputMode="numeric"/></label>
    <p role="status">{error}</p>
    <Action onClick={cancel}>Cancelar</Action>
    <Action type="submit" primary>Agrupar series</Action>
  </form>;
}
