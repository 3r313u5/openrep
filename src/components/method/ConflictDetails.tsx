import type { Interview, InterviewStep, PlanProposal, PlanVersion } from "@/lib/method/contracts";
import { answered } from "@/lib/method/plan";
import { MUSCLES } from "@/lib/training-model";
import { EQUIPMENT_LABELS } from "@/lib/training-exercises";
import { changedAnswers, rejectedProposal, unverifiedAttempt, type PlanConflict } from "./conflicts";
import { goals, schedules } from "./Interview";
import { budgetText, exerciseName, stepNames, weekdays } from "./model";
import { Contents } from "./Preview";
import s from "./Method.module.css";

function response(value: Interview, step: InterviewStep, other: Interview | null) {
  const { answers } = value;
  const entry = answers[step];
  if (!entry) return "Sin responder";
  if (entry.state === "unknown") return "No lo sé";
  if (entry.state === "invalidated") return "Ya no se aplica";
  if (entry.state === "skipped") return "Omitida";
  switch (step) {
    case "level": return answered(answers, step) === "advanced" ? "Avanzado" : "Principiante";
    case "goals": return answered(answers, step)?.map(g => goals[g]).join(", ");
    case "priorities": {
      const priorities = answered(answers, step)!;
      return [...priorities.muscles.map(id => MUSCLES.find(m => m.id === id)?.label),
        ...priorities.variants.map(exerciseName)].join(", ") || "Sin prioridades";
    }
    case "equipment": return answered(answers, step)?.map(id => EQUIPMENT_LABELS[id]).join(", ");
    case "avoid":
    case "preferences": return answered(answers, step)?.map(exerciseName).join(", ") || "Ninguno";
    case "references": {
      const selected = answered(answers, step)!;
      const alternate = other && answered(other.answers, step);
      const shared = selected.filter(id => alternate?.includes(id)).length;
      return selected.length + " seleccionadas · " + shared + " en común";
    }
    case "schedule": {
      const schedule = answered(answers, step)!;
      const days = schedule.kind === "fixed_days" ? schedule.weekdays.map(d => weekdays[d - 1]).join(", ") :
        schedule.sessionsPerWeek === null ? "Sin frecuencia" : "Sesiones por semana · " + schedule.sessionsPerWeek;
      return schedules[schedule.kind] + " · " + days;
    }
    case "time": return budgetText(answered(answers, step));
  }
}

const decisions = { accepted: "Aceptado", rejected: "Rechazado", pending: "Sin decidir" };

function Changes({ proposal }: { proposal: PlanProposal }) {
  return <>
    <p>Versión {proposal.base.version} · Borrador {proposal.draftRev}</p>
    {proposal.changes.map(change => <p key={change.changeId}>{change.summary} · {decisions[change.decision]}</p>)}
  </>;
}

export function ConflictDetails({ comparison: c, local = false }: { comparison: PlanConflict; local?: boolean }) {
  switch (c.kind) {
    case "PUT /interview": {
      const value = local ? c.local : c.current.data;
      if (!value) return <p>Aún no hay respuestas.</p>;
      return <>
        {changedAnswers(c.current.data, c.local).map(key => {
          const label = stepNames[key];
          return <p key={key}><strong>{label[0].toUpperCase() + label.slice(1)}</strong>
            {" · "}{response(value, key, local ? c.current.data : c.local)}</p>;
        })}
        <p>{value.step === "done" ? "Entrevista terminada" : "Siguiente paso · " + stepNames[value.step]}</p>
      </>;
    }
    case "PUT /plans/{planId}/draft": {
      const draft = local ? c.local : c.current.data;
      if (!draft) return <p>No hay borrador guardado.</p>;
      return <>
        <p>{draft.baseVersion ? "Desde la versión " + draft.baseVersion : "Primera rutina"}</p>
        <Contents plan={draft}/>
      </>;
    }
    case "POST /plans/{planId}/versions": {
      if (!local) return c.current.data ? <>
        <p>Rutina vigente · Versión {c.current.data.plan.version}</p>
        <Contents plan={c.current.data}/>
      </> : <p>Aún no hay rutina vigente.</p>;
      const intent = c.local;
      return <>
        <p>{intent.baseVersion ? "Desde la versión " + intent.baseVersion : "Primera activación"}</p>
        <p>{intent.action === "restore" ? "Recuperar la versión " + intent.restoreVersion :
          "Usar el borrador " + intent.draftRev + (intent.renewBlock ? " y empezar otra tanda" : "")}</p>
      </>;
    }
    case "POST /plans/{planId}/proposals":
    case "POST /plans/{planId}/decisions": {
      const proposal = c.current.data;
      if (!local) return proposal ? <Changes proposal={proposal}/> :
        <p>{rejectedProposal(c) ? "Esta propuesta no se guardó." : unverifiedAttempt}</p>;
      if (c.kind === "POST /plans/{planId}/proposals") return <Changes proposal={c.local}/>;
      return <>
        <p>Versión {c.local.base.version}</p>
        {c.local.decisions.map(row => <p key={row.changeId}>
          {proposal?.changes.find(change => change.changeId === row.changeId)?.summary ?? "Cambio anterior"}
          {" · "}{decisions[row.decision]}</p>)}
      </>;
    }
  }
}

export function ConflictVersions({ comparison, draftBase }: { comparison: PlanConflict; draftBase: PlanVersion | null }) {
  return <div className={s.stack}>
    <section className={s.panel}>
      <h3 tabIndex={-1}>En tu cuenta</h3>
      {comparison.kind === "PUT /plans/{planId}/draft" && <p>{draftBase ?
        "Rutina vigente · Versión " + draftBase.plan.version : "Aún no hay rutina vigente."}</p>}
      {comparison.current.rev > 0 && <p className={s.muted}>Revisión {comparison.current.rev}</p>}
      <ConflictDetails comparison={comparison}/>
    </section>
    <section className={s.panel}>
      <h3>En este dispositivo</h3>
      <p className={s.muted}>Intento sobre la revisión {comparison.baseRev}</p>
      <ConflictDetails comparison={comparison} local/>
    </section>
  </div>;
}
