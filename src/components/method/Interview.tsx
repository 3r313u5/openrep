import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { EQUIPMENT, EQUIPMENT_LABELS, EXERCISES, exerciseById } from "@/lib/training-exercises";
import { MUSCLES, weekFromInput } from "@/lib/training-model";
import { LIVE_LIMITS as limits } from "@/lib/live-session";
import { INTERVIEW_GOALS, SCHEDULE_KINDS, type Interview, type InterviewStep, type InterviewValues,
  type MethodProfile, type StrengthReference, type VariantId } from "@/lib/method/contracts";
import { answered, answerStep } from "@/lib/method/plan";
import { estimateReference } from "@/lib/method/metrics";
import { habitDateAt, validateOperationData } from "@/lib/method/validation";
import { useMethod } from "@/components/navigation/MethodContext";
import { exerciseName, sameData, stepNames, weekdays } from "./model";
import { BudgetFields, parseBudget, timeInput } from "./Timing";
import { Action, type BindBack, useBack, decimal, focusField, numberOf, Problem, Sheet, useTask } from "./ui";
import s from "./Method.module.css";

const questions: Record<InterviewStep, string> = {
  level: "¿Cuál es tu nivel?",
  goals: "¿Qué quieres conseguir?",
  priorities: "¿Qué quieres priorizar?",
  equipment: "¿Qué tienes donde entrenas?",
  preferences: "¿Qué ejercicios prefieres?",
  avoid: "¿Qué movimientos quieres evitar?",
  references: "¿Tienes una serie reciente como referencia?",
  schedule: "¿Cuándo puedes entrenar?",
  time: "¿Cuánto tiempo tienes por sesión?",
};
export const goals = { habit: "Recuperar el hábito", strength: "Ganar fuerza", hypertrophy: "Ganar músculo" };
export const schedules = { fixed_days: "Días fijos", variable_shifts: "Turnos variables", when_possible: "Cuando pueda" };

export function toggle<T>(items: readonly T[], item: T) {
  return items.includes(item) ? items.filter(v => v !== item) : [...items, item];
}

function Choice({ name, label, checked, onChange, radio = false }: {
  name: string; label: string; checked: boolean; onChange: () => void; radio?: boolean;
}) {
  return <label className={s.choice}><input type={radio ? "radio" : "checkbox"} name={name}
    checked={checked} onChange={onChange}/><span>{label}</span></label>;
}

export function ExerciseChoices({ choices, selected, update, one = false }: {
  choices: readonly VariantId[]; selected: readonly VariantId[]; update: (next: VariantId[]) => void; one?: boolean;
}) {
  const [query, setQuery] = useState("");
  const search = (label: string) => label.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const found = choices.filter(id => search(exerciseName(id)).includes(search(query.trim())));
  const [count, setCount] = useState(6);
  return <div className={s.group}>
    <label>Buscar ejercicio<input type="search" name="search" value={query} onChange={e => setQuery(e.target.value)}/></label>
    {!!selected.length && <p className={s.accent}>Selección · {selected.map(exerciseName).join(", ")}</p>}
    {found.slice(0, count).map(id => <Choice key={id} name="exercise" label={exerciseName(id)}
      checked={selected.includes(id)} radio={one} onChange={() => update(one ? [id] : toggle(selected, id))}/>)}
    {!found.length && <p>No hay ejercicios que coincidan. Revisa la búsqueda o el material.</p>}
    {found.length > count && <Action onClick={() => setCount(count + 6)}>Ver más ejercicios</Action>}
  </div>;
}

function ReferenceForm({ choices, bindBack, close, added }: {
  choices: VariantId[]; bindBack?: BindBack; close: () => void; added: (ref: StrengthReference) => void;
}) {
  const [variant, setVariant] = useState<VariantId>();
  const [error, setError] = useState("");
  const [today] = useState(() => habitDateAt(new Date().toISOString())!);
  const { busy, run } = useTask("Plan");
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const get = (name: string) => numberOf(String(values.get(name)));
    const figures = { reps: get("reps"), weightKg: get("weightKg"), rir: get("rir"), seconds: null };
    if (!variant) {
      focusField(form, "search");
      setError("Elige un ejercicio.");
      return;
    }
    const row: StrengthReference = { variant, referenceId: crypto.randomUUID(), kind: "recent_set",
      date: String(values.get("date")), loadMode: values.get("side") ? "per_side" : "total", figures };
    if (!figures.weightKg || !validateOperationData("PUT /references/{id}", row) || row.date > today) {
      const field = !weekFromInput(row.date) || row.date > today ? "date" :
        !figures.weightKg || figures.weightKg < 0 || figures.weightKg > limits.weightMaxKg ||
          figures.weightKg % limits.weightStepKg !== 0 ? "weightKg" :
          !figures.reps || !Number.isInteger(figures.reps) || figures.reps < limits.repsMin ||
            figures.reps > limits.repsMax ? "reps" : "rir";
      focusField(form, field);
      setError({ date: "Indica una fecha válida de hoy o anterior.", weightKg: "Indica un peso positivo en pasos de 0,25 kg.",
        reps: "Indica entre 1 y 30 repeticiones.", rir: "Usa un margen entre 0 y 10 en pasos de 0,5." }[field]);
      return;
    }
    void run("reference", async ({ records, read, save, check }) => {
      await save(() => records.saveReference(row, 0));
      check();
      const saved = await read(records.reference(row.referenceId));
      check();
      if (!saved.data || !sameData(row, saved.data)) throw new Problem("No se ha podido comprobar la referencia.");
      added(saved.data);
    }, e => setError(e.message));
  }
  return <Sheet title="Añadir referencia" close={close} bindBack={bindBack}>
    <form className={s.stack} onSubmit={save} noValidate>
      <ExerciseChoices choices={choices} selected={variant ? [variant] : []} update={v => setVariant(v[0])} one/>
      <label>Fecha de la serie (año-mes-día)<input type="text" name="date" defaultValue={today}/></label>
      <label>Peso (kg)<input name="weightKg" inputMode="decimal"/></label>
      <label className={s.choice}><input type="checkbox" name="side"/>Peso por lado</label>
      <label>Repeticiones<input name="reps" inputMode="numeric"/></label>
      <label>Repeticiones en reserva (RIR, opcional)<input name="rir" inputMode="decimal"/></label>
      <p className={s.muted}>Indica cuántas repeticiones más podías hacer. Sin este dato no estimaremos una carga.</p>
      <p role="status" className={s.danger}>{error}</p>
      <Action onClick={close}>Cancelar</Action>
      <Action type="submit" primary waiting={!!busy && "Guardando…"}>Guardar referencia</Action>
    </form>
  </Sheet>;
}

type Props = {
  step: InterviewStep;
  interview: Interview;
  profile: MethodProfile | null;
  references: readonly StrengthReference[];
  addReference: (row: StrengthReference) => void;
  proceed: (next: Interview, action: "manual" | "previous" | "next") => void;
  busy: string;
  bindBack?: BindBack;

};

export function Question({ step, interview, profile, references, addReference, proceed, busy, bindBack }: Props) {
  const { state } = useMethod();
  const answers = interview.answers;
  const [error, setError] = useState("");
  const [showRef, setShowRef] = useState(false);
  const [form, set] = useState<Partial<InterviewValues>>(() => ({
    level: answered(answers, "level") ?? profile?.level,
    goals: answered(answers, "goals") ?? [],
    priorities: answered(answers, "priorities") ?? { muscles: [], variants: [] },
    equipment: answered(answers, "equipment") ?? profile?.equipment ?? [],
    preferences: answered(answers, "preferences") ?? [],
    avoid: answered(answers, "avoid") ?? [],
    references: answered(answers, "references") ?? [],
    schedule: answered(answers, "schedule"),
  }));
  const schedule = form.schedule;
  const [frequency, setFrequency] = useState(schedule && schedule.kind !== "fixed_days" ?
    decimal(schedule.sessionsPerWeek) : "");
  const [time, setTime] = useState(() => timeInput(answered(answers, "time") ?? profile?.timeBudget));
  const formNode = useRef<HTMLFormElement>(null);
  const [referenceCount, setReferenceCount] = useState(6);
  const choices = EXERCISES.filter(e => form.equipment!.includes(e.equipment) &&
    (step === "avoid" || !form.avoid!.includes(e.id))).map(e => e.id);
  const availableRefs = references.filter(r => choices.includes(r.variant));
  const priorities = form.priorities!;
  const invalid = Object.entries(answers).filter(([, answer]) => answer.state === "invalidated")
    .map(([key]) => stepNames[key as InterviewStep]);

  function answer() {
    const budget = parseBudget(time);
    const noChoice = { field: step, message: "Elige una opción para continuar" };
    if ((step === "level" && !form.level) || (step === "goals" && !form.goals?.length) ||
      (step === "equipment" && !form.equipment?.length)) return noChoice;
    if (step === "time" && !budget.budget) return budget;
    if (step === "schedule") {
      if (!schedule) return noChoice;
      if (schedule.kind === "fixed_days" && !schedule.weekdays.length) return { ...noChoice, field: "weekday" };
    }
    const value = step === "time" ? budget.budget : step === "schedule" && schedule && schedule.kind !== "fixed_days"
      ? { ...schedule, sessionsPerWeek: numberOf(frequency) } : form[step];
    try {
      if (value !== undefined) return { next: answerStep(interview, step, { state: "answered", value }, references) };
    } catch { return { field: "frequency", message: "Indica entre 1 y 7 sesiones por semana o deja el campo vacío." }; }
    return noChoice;
  }
  const result = answer();
  function submit(action: "manual" | "previous" | "next") {
    if (busy && action !== "previous") return;
    if ("next" in result) {
      proceed(action === "next" ? result.next : { ...result.next, step }, action);
    } else if (action !== "next") proceed({ ...interview, step }, action);
    else {
      setError(result.message ?? "Elige una opción para continuar");
      if (formNode.current) focusField(formNode.current, result.field ?? step);
    }
  }
  const isLast = "next" in result ? result.next.step === "done" : step === "time";
  useBack(bindBack, showRef ? undefined : () => submit("previous"));
  return <>
    <form ref={formNode} className={s.stack} onSubmit={e => { e.preventDefault(); submit("next"); }}
      onChange={e => { setError(""); (e.target as HTMLElement).removeAttribute("aria-invalid"); }}>
      <h2 tabIndex={-1} data-question>{questions[step]}</h2>
      {!!invalid.length && <p className={s.alert}>Hay que volver a revisar {invalid.join(", ")}.</p>}
      <div className={s.group}>
        {step === "level" && <>
          <Choice radio name={step} label="Principiante" checked={form.level === "beginner"}
            onChange={() => set({ ...form, level: "beginner" })}/>
          <p className={s.muted}>Quiero empezar con poca carga y centrarme en el hábito y la técnica.</p>
          <Choice radio name={step} label="Avanzado" checked={form.level === "advanced"}
            onChange={() => set({ ...form, level: "advanced" })}/>
          <p className={s.muted}>Ya entreno y quiero ajustar la carga y el esfuerzo de cada serie.</p>
        </>}
        {step === "goals" && INTERVIEW_GOALS.map(g => <Choice name={step} label={goals[g]} key={g}
          checked={form.goals!.includes(g)} onChange={() => set({ ...form, goals: toggle(form.goals!, g) })}/>)}
        {step === "priorities" && <>
          <p>Opcional. Puedes elegir zonas y movimientos.</p>
          <div className={s.grid}>{MUSCLES.map(m => <Choice name="muscle" label={m.label} key={m.id}
            checked={priorities.muscles.includes(m.id)} onChange={() => set({ ...form,
              priorities: { ...priorities, muscles: toggle(priorities.muscles, m.id) } })}/>)}</div>
          <details><summary>Movimientos prioritarios</summary>
            <ExerciseChoices choices={EXERCISES.map(e => e.id)} selected={priorities.variants}
              update={variants => set({ ...form, priorities: { ...priorities, variants } })}/></details>
        </>}
        {step === "equipment" && EQUIPMENT.map(item => <Choice name={step} key={item} label={EQUIPMENT_LABELS[item]}
          checked={form.equipment!.includes(item)} onChange={() => set({ ...form, equipment: toggle(form.equipment!, item) })}/>)}
        {(step === "preferences" || step === "avoid") && <>
          <p>Si no tienes ninguno, continúa sin marcar.</p>
          <ExerciseChoices choices={choices} selected={form[step]!} update={ids => set({ ...form, [step]: ids })}/>
        </>}
        {step === "references" && <>
          <p>Opcional. Solo orienta el peso inicial. No suma series ni días de entreno.</p>
          {availableRefs.slice(0, referenceCount).map(ref => {
            const estimate = estimateReference(ref);
            return <Choice name={step} key={ref.referenceId} checked={form.references!.includes(ref.referenceId)}
              label={exerciseName(ref.variant) + " · " + ref.date + " · " + decimal(ref.figures.weightKg) + " kg" +
                (ref.loadMode === "per_side" ? " por lado" : "") + (estimate ? " · 1RM estimado " +
                  decimal(estimate.valueKg) + " kg (provisional)" : "")}
              onChange={() => set({ ...form, references: toggle(form.references!, ref.referenceId) })}/>;
          })}
          {availableRefs.length > referenceCount &&
            <Action onClick={() => setReferenceCount(n => n + 6)}>Ver más referencias</Action>}
          <Action onClick={() => setShowRef(true)}>Añadir referencia</Action>
        </>}
        {step === "schedule" && <>
          {SCHEDULE_KINDS.map(kind => <Choice name={step} radio key={kind} checked={schedule?.kind === kind}
            label={schedules[kind]} onChange={() => set({ ...form, schedule: kind === "fixed_days" ?
              { kind, weekdays: [] } : { kind, sessionsPerWeek: null } })}/>)}
          {schedule?.kind === "fixed_days" ? <div className={s.grid}>{weekdays.map((name, i) =>
            <Choice name="weekday" key={name} checked={schedule.weekdays.includes(i + 1)} label={name}
              onChange={() => set({ ...form, schedule: { ...schedule,
                weekdays: toggle(schedule.weekdays, i + 1).sort((a, b) => a - b) } })}/>)}</div> :
            schedule && <label>Sesiones por semana (opcional)<input name="frequency" inputMode="numeric"
              value={frequency} onChange={e => setFrequency(e.target.value)}/></label>}
        </>}
        {step === "time" && <BudgetFields value={time} update={setTime}/>}
      </div>
      <p className={s.danger} role="status">{error}</p>
      <div className={s.row}>
        <Action onClick={() => submit("previous")}>Atrás</Action>
        <Action waiting={busy === "manual" && "Guardando…"} onClick={() => submit("manual")}>Crear la mía</Action>
      </div>
      <Action primary type="submit" disabled={!state.writable} waiting={busy === "next" &&
        (isLast ? "Preparando tu rutina" : "Guardando…")}>{isLast ? "Ver mi propuesta" : "Continuar"}</Action>
    </form>
    {showRef && <ReferenceForm bindBack={bindBack} close={() => setShowRef(false)}
      choices={choices.filter(id => exerciseById(id)?.equipment !== "peso_corporal")}
      added={row => {
        addReference(row);
        set({ ...form, references: [...form.references!, row.referenceId] });
        setShowRef(false);
      }}/>}
  </>;
}
