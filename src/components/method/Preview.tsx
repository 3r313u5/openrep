import type { PlanContent, PlanDay, PlanDraft, StrengthReference } from "@/lib/method/contracts";
import { dayTiming, type PersonalTiming, type Recommendation } from "@/lib/method/plan";
import { RULES, type RuleKey } from "@/lib/method/rules";
import { estimateReference } from "@/lib/method/metrics";
import { budgetText, exerciseName, groups, weekdays } from "./model";
import { Action, decimal } from "./ui";
import { slotText } from "./Exercises";
import { PersonalPace, Timing } from "./Timing";
import s from "./Method.module.css";

export function Reasons({ keys }: { keys: readonly RuleKey[] }) {
  return <ul className={s.group}>{keys.map(key => <li key={key}>
    {RULES[key].use === "provisional" && <strong>Provisional · </strong>}{RULES[key].reason}
  </li>)}</ul>;
}

function DayContent({ day, detail, references }: {
  day: PlanDay; detail?: Recommendation["days"][number]; references: readonly StrengthReference[];
}) {
  return <ol className={s.group}>{groups(day).map(block => {
    const { slotId, variant } = block[0];
    const decision = detail?.decisions.find(item => item.variant === variant);
    const ref = references.find(item => item.referenceId === decision?.referenceId);
    const estimate = ref && estimateReference(ref);
    const work = block.filter(slot => slot.kind === "work");
    const warmups = block.length - work.length;
    return <li key={slotId} className={s.line}>
      <strong>{exerciseName(variant)}</strong>
      <p>{work.length} {work.length === 1 ? "serie" : "series"} de trabajo
        {warmups > 0 && " · " + warmups + (warmups > 1 ? " aproximaciones" : " aproximación")}</p>
      {work[0] && <p>{slotText(work[0])}</p>}
      {estimate && <p className={s.accent}>1RM estimado · {decimal(estimate.valueKg)} kg (provisional)</p>}
      <details>
        <summary>{decision ? "Series y motivos" : "Ver series"}</summary>
        <ol>{block.map(slot => <li key={slot.slotId}>{slot.ordinal} · {slotText(slot)}</li>)}</ol>
        {estimate && <p>Referencia personal · {estimate.formula} · {estimate.rulesVersion}. No suma actividad.</p>}
        {decision && <Reasons keys={decision.reasons}/>}
      </details>
    </li>;
  })}</ol>;
}

export function Contents({ plan, timing, recommendation, references = [] }: {
  plan: PlanContent; timing?: PersonalTiming; recommendation?: Recommendation; references?: readonly StrengthReference[];
}) {
  return <div className={s.group}>
    <p className={s.accent}>{budgetText(plan.timeBudget)}</p>
    <p>{plan.weeklyFrequency == null ? "Una ejecución propuesta. Sin objetivo semanal fijado." :
      "Objetivo semanal · " + plan.weeklyFrequency + (plan.weeklyFrequency === 1 ? " sesión" : " sesiones")}</p>
    {plan.days.map((day, i) => {
      const detail = recommendation?.days.find(row => row.dayId === day.dayId);
      const n = day.slots.filter(slot => slot.kind === "work").length;
      return <details key={day.dayId} className={s.panel} open={i === 0}>
        <summary>{day.name}{day.weekday ? " · " + weekdays[day.weekday - 1] : " · Flexible"} · {n} {n === 1 ? "serie" : "series"}</summary>
        <div className={s.stack}>
          <Timing value={dayTiming(day, plan.timeBudget ?? null, timing)}/>
          <DayContent day={day} detail={detail} references={references}/>
        </div>
      </details>;
    })}
    {!!plan.reasons.length && <details><summary>Cómo se ha preparado</summary>
      <Reasons keys={plan.reasons.filter(key => key !== "level.beginnerWithoutRir")}/></details>}
  </div>;
}

type Props = {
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

export function Preview({ draft, timing, setTiming, recommendation: rec, references, issues, action, busy, shorter, notice }: Props) {
  const over = draft.days.map(d => dayTiming(d, draft.timeBudget ?? null, timing)).find(t => t.fit === "over");
  const messages = [...new Set([...issues, ...(!shorter ? rec?.unmet ?? [] : [])])];
  const blocked = !!issues.length || !!over || (!!rec && !shorter && !rec.feasible);
  return <div className={s.stack}>
    <h2 tabIndex={-1}>{over ? "En " + (over.usefulMinutes ?? draft.timeBudget?.declaredMinutes) +
      " minutos no cabe todo lo que has pedido" : shorter ? "Alternativa con los básicos" :
        rec ? "Tu propuesta" : "Vista previa"}</h2>
    {messages.length > 0 && <div className={s.group}>
      {messages.slice(0, 2).map(text => <p key={text} className={blocked ? s.alert : s.muted}>{text}</p>)}
      {messages.length > 2 && <details><summary>Revisar otros puntos ({messages.length - 2})</summary>
        {messages.slice(2).map(text => <p key={text}>{text}</p>)}</details>}
    </div>}
    <Contents plan={draft} timing={timing} recommendation={rec} references={references}/>
    <PersonalPace timing={timing} update={setTiming}/>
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
    {notice}
    <div className={s.row}>
      <Action onClick={() => action("back")}>Atrás</Action>
      <Action onClick={() => action("edit")}>Editar</Action>
      <Action waiting={busy === "save" && "Guardando…"} onClick={() => action("save")}>Guardar borrador</Action>
    </div>
    {rec && <Action onClick={() => action("manual")}>Crear la mía</Action>}
    {!blocked && rec && <Action onClick={() => action("answers")}>Cambiar respuestas</Action>}
    {blocked ? <Action primary onClick={() => action(rec ? "answers" : "edit")}>
      {rec ? "Cambiar una respuesta" : "Corregir borrador"}</Action> :
      <Action primary waiting={busy === "use" && "Comprobando…"} onClick={() => action("use")}>
        {draft.baseVersion ? "Revisar cambios" : "Usar esta rutina"}</Action>}
  </div>;
}
