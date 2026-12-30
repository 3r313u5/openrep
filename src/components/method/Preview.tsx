import { useLayoutEffect, useRef } from "react";
import type { PlanContent, PlanDay, PlanDraft, StrengthReference } from "@/lib/method/contracts";
import { dayTiming, type PersonalTiming, type Recommendation } from "@/lib/method/plan";
import { RULES, type RuleKey } from "@/lib/method/rules";
import { estimateReference } from "@/lib/method/metrics";
import { exerciseName, groups, setCounts, weekdays } from "./model";
import { Action, decimal } from "./ui";
import { slotText } from "./Exercises";
import { durationText, PersonalPace, TimeSummary, Timing } from "./Timing";
import s from "./Method.module.css";

export function Reasons({ keys }: { keys: readonly RuleKey[] }) {
  return <ul className={s.group}>{keys.map(key => <li key={key}>
    {RULES[key].use === "provisional" && <strong>Provisional · </strong>}{RULES[key].reason}
  </li>)}</ul>;
}

export function routineGoal(plan: PlanContent) {
  if (plan.origin !== "method") return "";
  const has = (key: RuleKey) => plan.reasons.includes(key);
  if (has("level.beginnerWithoutRir")) return "Empieza con poco peso para cuidar la técnica.";
  if (has("goal.strength")) return has("goal.hypertrophy") ? "Para ganar fuerza y masa muscular." : "Para ganar fuerza.";
  return has("goal.hypertrophy") ? "Para ganar masa muscular." : "";
}

function DayContent({ day, detail, references, detailed }: {
  day: PlanDay; detail?: Recommendation["days"][number]; references: readonly StrengthReference[]; detailed?: boolean;
}) {
  return <ol className={s.group}>{groups(day).map(block => {
    const { slotId, variant } = block[0];
    const decision = detail?.decisions.find(item => item.variant === variant);
    const ref = references.find(item => item.referenceId === decision?.referenceId);
    const estimate = ref && estimateReference(ref);
    const first = block.find(slot => slot.kind === "work");
    return <li key={slotId} className={s.line}>
      <strong>{exerciseName(variant)}</strong>
      <p>{setCounts(block)}</p>
      {first && <p>{slotText(first)}</p>}
      {estimate && <p className={s.accent}>1RM estimado · {decimal(estimate.valueKg)} kg (provisional)</p>}
      <details open={detailed}>
        <summary aria-label={(decision ? "Series y motivos" : "Ver series") + " · " + exerciseName(variant)}>
          {decision ? "Series y motivos" : "Ver series"}</summary>
        <ol aria-label={exerciseName(variant)}>{block.map(slot => <li key={slot.slotId}>{slotText(slot, day)}</li>)}</ol>
        {estimate && ref && <>
          <p>Estimación a partir de tu referencia de {decimal(ref.figures.weightKg)} kg × {ref.figures.reps} reps
            {ref.figures.rir !== null && " con RIR " + decimal(ref.figures.rir)}. No suma actividad.</p>
          <details><summary>Detalle técnico</summary>{estimate.formula} · {estimate.rulesVersion}</details>
        </>}
        {decision && <Reasons keys={decision.reasons}/>}
      </details>
    </li>;
  })}</ol>;
}

function timedDays(plan: PlanContent, timing?: PersonalTiming) {
  return plan.days.map(day => ({ day, time: dayTiming(day, plan.timeBudget ?? null, timing) }));
}

export function Contents({ plan, timing, recommendation, references = [], action, days = timedDays(plan, timing), detailed }: {
  plan: PlanContent; timing?: PersonalTiming; recommendation?: Recommendation; references?: readonly StrengthReference[];
  detailed?: boolean;
  action?: React.ReactNode; days?: ReturnType<typeof timedDays>;
}) {
  const over = days.filter(row => row.time.fit === "over");
  const repeat = plan.days.length === 1 && plan.days[0].weekday == null;
  return <div className={s.group}>
    <p>{routineGoal(plan)} {plan.weeklyFrequency == null ?
      repeat ? "Día repetible sin objetivo semanal." : "Sin objetivo semanal." :
      "Objetivo semanal · " + plan.weeklyFrequency + (plan.weeklyFrequency === 1 ? " sesión" : " sesiones")}</p>
    <TimeSummary values={days.map(row => row.time)} budget={plan.timeBudget}/>
    {over.length > 0 && <p className={s.alert}>Se supera el tiempo disponible en {over.map(row => row.day.name).join(", ")}.</p>}
    {action}
    {days.map(({ day, time }, i) => {
      const detail = recommendation?.days.find(row => row.dayId === day.dayId);
      return <details key={day.dayId} className={s.panel} open={i === 0}>
        <summary>{day.name}{day.weekday ? " · " + weekdays[day.weekday - 1] : " · Flexible"} · {setCounts(day.slots)}
          {days.length > 1 && !!time.estimatedSec && " · Est. " + durationText(time.estimatedSec)}</summary>
        <div className={s.group}>
          <DayContent day={day} detail={detail} references={references} detailed={detailed}/>
          <Timing value={time} budget={plan.timeBudget} detailOnly/>
        </div>
      </details>;
    })}
    {!!plan.reasons.length && <details><summary>Cómo se ha preparado</summary>
      <Reasons keys={plan.reasons.filter(key => key !== "level.beginnerWithoutRir")}/></details>}
  </div>;
}

export function Activate({ failed, waiting, primary, onClick }: {
  failed: boolean; waiting: boolean; primary: boolean; onClick: () => void;
}) {
  const group = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = group.current;
    if (!failed || !node?.contains(document.activeElement)) return;
    // El aviso desplaza el botón que ya tiene el foco. Si no caben ambos, prioriza el botón.
    const target = node.clientHeight < window.innerHeight ? node : document.activeElement;
    target?.scrollIntoView({ block: "center", behavior: "instant" });
  }, [failed]);
  return <div ref={group} className={s.group}>
    {failed && <p role="alert" className={s.alert}>No se pudo activar la rutina. El borrador está guardado.</p>}
    <Action primary={primary} waiting={waiting && "Comprobando…"} onClick={onClick}>Usar esta rutina</Action>
  </div>;
}

type Props = {
  activationFailed: boolean;
  detailed: boolean;
  draft: PlanDraft;
  timing: PersonalTiming;
  setTiming: (t: PersonalTiming) => void;
  recommendation?: Recommendation;
  references: readonly StrengthReference[];
  issues: string[];
  action: (choice: "edit" | "answers" | "short" | "original" | "save" | "use" | "manual" | "back") => void;
  busy: string;
  shorter: boolean;
  notice: React.ReactNode;
};

export function Preview({ draft, timing, setTiming, recommendation: rec, references, issues, action, busy, shorter, notice,
  activationFailed, detailed }: Props) {
  const days = timedDays(draft, timing);
  const over = days.find(row => row.time.fit === "over")?.time;
  // Dominio entrega también avisos de calendario y ritmo. Aquí ya se explican con el dato de la rutina.
  const messages = [...new Set([...issues, ...(!shorter ? rec?.unmet ?? [] : [])])].filter(text =>
    text !== "Se propone un día repetible. No se presupone una frecuencia semanal." &&
    text !== "El tiempo mostrado es el mínimo conocido. Falta confirmar el ritmo personal." &&
    text !== "Falta aclarar el tiempo útil y si incluye vestuario." &&
    !(over && text.endsWith(" supera el tiempo disponible. Amplía el tiempo o revisa el contenido.")) &&
    !(rec?.shorter && text.startsWith("Para conservar los básicos, puedes mover ")));
  const visible = messages.filter(text => issues.includes(text) || rec?.blockers.includes(text) || text.startsWith("Ni los básicos caben."));
  const additional = messages.filter(text => !visible.includes(text));
  const blocked = !!issues.length || !!over || (!!rec && !shorter && !rec.feasible);
  const primary = <>
    {blocked ? <Action primary onClick={() => action(rec ? "answers" : "edit")}>
      {rec ? "Cambiar una respuesta" : "Corregir borrador"}</Action> :
      draft.baseVersion ? <Action primary waiting={busy === "use" && "Comprobando…"} onClick={() => action("use")}>
        Revisar cambios</Action> :
        <Activate primary failed={activationFailed} waiting={busy === "use"} onClick={() => action("use")}/>}
    {additional.length > 0 && <details><summary>Revisar otros puntos ({additional.length})</summary>
      {additional.map(text => <p key={text}>{text}</p>)}</details>}
    {rec?.shorter && !shorter && <section className={s.panel}>
      <h3>Otra opción · conservar los básicos</h3>
      {rec.shorter.days.map(day => {
        const original = rec.draft.days.find(d => d.dayId === day.dayId)!;
        const moved = new Set(original.slots.filter(slot => !day.slots.some(row => row.slotId === slot.slotId))
          .map(slot => exerciseName(slot.variant)));
        return moved.size > 0 && <p key={day.dayId}>{day.name} · Dejar para otro día {Array.from(moved).join(", ")}.</p>;
      })}
      <Action onClick={() => action("short")}>Ver alternativa</Action>
    </section>}
    {shorter && <Action onClick={() => action("original")}>Volver a lo que pedí</Action>}
  </>;
  return <div className={s.stack}>
    <h2 tabIndex={-1}>{over ? "En " + (over.usefulMinutes ?? draft.timeBudget?.declaredMinutes) +
      " minutos no cabe todo lo que has pedido" : shorter ? "Alternativa con los básicos" :
        rec ? "Tu propuesta" : "Vista previa"}</h2>
    {visible.map(text => <p key={text} className={s.alert}>{text}</p>)}
    <Contents plan={draft} days={days} recommendation={rec} references={references} detailed={detailed} action={primary}/>
    <PersonalPace timing={timing} update={setTiming}/>
    {notice}
    <div className={s.row}>
      <Action onClick={() => action("back")}>Atrás</Action>
      <Action onClick={() => action("edit")}>Editar</Action>
      <Action waiting={busy === "save" && "Guardando…"} onClick={() => action("save")}>Guardar borrador</Action>
    </div>
    {rec && <Action onClick={() => action("manual")}>Crear la mía</Action>}
    {!blocked && rec && <Action onClick={() => action("answers")}>Cambiar respuestas</Action>}
  </div>;
}
