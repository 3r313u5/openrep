import type { PlanDay, PlanDraft, PlanSlot, PlanVersion } from "@/lib/method/contracts";
import type { PlanChange, PlanReview } from "@/lib/method/review";
import type { PersonalTiming } from "@/lib/method/time";
import { normalizePlanSchedule, scheduleConflict } from "@/lib/method/agenda";
import { reviewReasons } from "@/lib/method/progression";
import { budgetText, changeCaption, changeIntent, exerciseName, positionName } from "./model";
import { slotText } from "./Exercises";
import { Activate, Contents, Reasons } from "./Preview";
import { Action } from "./ui";
import s from "./Method.module.css";

function slots(values: readonly PlanSlot[], day?: PlanDay) {
  return values.length ? values.map(slot => <p key={slot.slotId}>{exerciseName(slot.variant)} · {slotText(slot, day)}</p>)
    : "Sin ejercicio";
}

function description(change: PlanChange, side: "before" | "after", days: readonly PlanDay[]) {
  switch (change.kind) {
    case "time": return budgetText(change[side]);
    case "name": return change[side];
    case "slots": return slots(change[side], days.find(day => day.dayId === change.dayId));
    case "day": {
      const day = change[side];
      return day ? <>{day.name}{slots(day.slots, day)}</> : "Sin día";
    }
    case "order": {
      const day = days.find(d => d.dayId === change.dayId);
      return change[side].map(id => {
        if (!day) return days.find(d => d.dayId === id)?.name;
        const slot = day.slots.find(row => row.slotId === id);
        return slot && exerciseName(slot.variant) + " · " + positionName(day, slot);
      }).join(" → ");
    }
  }
}

export type Comparison = {
  review: PlanReview;
  base: PlanVersion;
  draft: PlanDraft;
  requested: string[];
  selected: string[];
  proposalRev?: number;
};

type Props = {
  comparison?: Comparison;
  change: (ids: string[]) => void;
  apply: () => void;
  reject: () => void;
  useWhole: () => void;
  activationFailed: boolean;
  timing: PersonalTiming;
  edit: () => void;
  back: () => void;
  busy: string;
};

export function Review({ comparison, change, apply, reject, useWhole, activationFailed, timing, edit, back, busy }: Props) {
  const values = comparison ? Object.values(comparison.review.changes) : [];
  const selected = comparison?.selected ?? [];
  const deciding = !!comparison?.proposalRev;
  const count = selected.length;
  const contextual = (row: PlanChange) => comparison?.requested.includes(row.changeId) ||
    row.reasons.includes("selection.priorities");
  const criteria = [...new Set(values.filter(contextual).flatMap(row => row.reasons))];
  const unmet = values.flatMap(row => selected.includes(row.changeId)
    ? row.dependsOn.filter(id => !selected.includes(id)) : []);
  const candidate = comparison && normalizePlanSchedule(comparison.draft, comparison.base);
  const calendarChange = candidate && comparison && (candidate.weeklyFrequency !== comparison.base.weeklyFrequency ||
    candidate.days.some(day => day.weekday !== comparison.base.days.find(row => row.dayId === day.dayId)?.weekday));
  const conflict = candidate && scheduleConflict(candidate);
  const title = deciding ? "Compara los cambios" : "¿Qué quieres cambiar?";
  return <div className={s.stack}>
    <h2 tabIndex={-1}>{title}</h2>
    {!deciding && <>
      <p>{reviewReasons({ requested: true })} Puedes ajustar los ejercicios o la duración sin modificar el perfil.</p>
      <Action onClick={edit}>Editar rutina</Action>
    </>}
    {candidate && !deciding && calendarChange && <div className={s.panel}>
      <h3>Cambio de calendario</h3>
      <p>Para cambiar la frecuencia o los días, acepta la rutina completa.
        {!!values.length && " Si eliges solo algunos cambios, conservarás el calendario vigente."}</p>
      <Contents plan={candidate} timing={timing} action={conflict ? <p className={s.alert}>{conflict} Corrige el día.</p> :
        <Activate primary={!values.length} failed={activationFailed} waiting={busy === "whole"} onClick={useWhole}/>}/>
    </div>}
    {comparison && values.length > 0 && <>
      <p>{deciding ? "Elige qué aplicar. El resto de la rutina seguirá igual." :
        "Marca lo que has pedido. Podrás revisar las demás sugerencias por separado."}</p>
      {values.map(row => {
        const { changeId, dependsOn } = row;
        const before = row.kind === "slots" ? comparison.base.days.find(day => day.dayId === row.dayId) : undefined;
        const checked = selected.includes(changeId);
        return <section className={s.panel} key={changeId}>
          {deciding && <p className={s.accent}>{comparison.requested.includes(changeId) ?
            "Lo que pediste" : "Sugerencia"}</p>}
          <label className={s.choice}><input type="checkbox" checked={checked}
            onChange={() => change(checked ? selected.filter(id => id !== changeId) : [...selected, changeId])}/>
            <span>{changeCaption(row, comparison.base)}</span></label>
          {deciding && <>
            <div className={s.group}><strong>Antes</strong>
              <div>{description(row, "before", comparison.base.days)}</div>
              <strong>Después</strong><div>{description(row, "after", comparison.draft.days)}</div>
              <strong>Motivo</strong>{contextual(row) ?
                <p>{comparison.requested.includes(changeId) ? "Has pedido " : "El borrador propone "}{changeIntent(row, before)}.</p> :
                <Reasons keys={row.reasons}/>}</div>
          </>}
          {!!dependsOn.length && <p>Requiere {dependsOn.map(id =>
            changeCaption(comparison.review.changes[id], comparison.base)).join(", ")}.</p>}
        </section>;
      })}
      {deciding && criteria.length > 0 && <details>
        <summary>Criterios generales del método</summary>
        <Reasons keys={criteria}/>
      </details>}
      {unmet.length > 0 && deciding && <p className={s.alert}>Revisa también {Array.from(new Set(unmet)).map(id =>
        changeCaption(comparison.review.changes[id], comparison.base)).join(", ")}.</p>}
    </>}
    {deciding ? <>
      <Action onClick={back}>Volver a elegir</Action>
      <Action primary={!count} waiting={busy === "reject" && "Comprobando…"} onClick={reject}>Conservar mi rutina</Action>
      {!!count && <Action primary waiting={busy === "decide" && "Comprobando…"} onClick={apply}>
        Aplicar {count} de {values.length} {values.length === 1 ? "cambio" : "cambios"}</Action>}
    </> : calendarChange && !values.length ? <Action onClick={back}>Conservar mi rutina</Action> : <>
      <Action onClick={back}>{count ? "Todo sigue igual" : "Conservar mi rutina"}</Action>
      <Action primary waiting={busy === "compare" && "Preparando…"} onClick={count ? apply : back}>
        {count ? "Comparar " + count + (count === 1 ? " cambio" : " cambios") : "Todo sigue igual"}</Action>
    </>}
  </div>;
}
