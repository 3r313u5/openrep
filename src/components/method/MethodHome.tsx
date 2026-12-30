"use client";

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { useMethod } from "@/components/navigation/MethodContext";
import type { ActiveSession, CurrentPlan, Operation } from "@/lib/method-client/types";
import type { Occurrence, SessionStart } from "@/lib/method/contracts";
import { habitDateAt } from "@/lib/method/validation";
import { reviewClosure } from "@/lib/method/session";
import { dayTiming } from "@/lib/method/time";
import { homeAgenda, completed, exerciseName, formatDate, groups, validAgenda } from "./model";
import { slotText } from "./Exercises";
import { routineGoal } from "./Preview";
import { BlockActions } from "./BlockActions";
import { begin } from "./start";
import { AccessNotice, Action, Problem, Sheet, useBack, useTask, type BindBack } from "./ui";
import { TimeSummary, Timing } from "./Timing";
import s from "./Method.module.css";

type HomeProps = {
  onPending: (opId: string) => void;
  onSummary: (opId: string) => void;
  bindBack?: BindBack;
};

type HomeRead = {
  plan: CurrentPlan;
  agendaRevision: number;
  activityRevision: number;
  names: Map<string, string>;
  dates: readonly string[];
  today: string;
  at: number;
};

function sessionName(start: SessionStart, names?: Map<string, string>) {
  return start.origin.kind === "free" ? "Sesión libre" : names?.get(start.sessionId) ?? "Sesión con rutina";
}

function canDiscard(active: ActiveSession, now: number) {
  const last = Math.max(Date.parse(active.draft.start.startedAt),
    ...active.draft.positions.map(p => p.done ? Date.parse(p.done.completedAt) : 0));
  return now - last > 12 * 60 * 60 * 1000;
}

export function MethodHome(props: HomeProps) {
  const { view, client } = useMethod();
  const [visit, setVisit] = useState({ client, key: 0 });
  if (visit.client !== client) setVisit({ client, key: visit.key + 1 });
  return view === "Hoy" ? <HomeVisit key={visit.key} {...props}/> : null;
}

// Solo se conserva la medida del bloque de esta visita, nunca los controles de la cita invalidada.
function AgendaSpace({ waiting, children }: { waiting: "agenda" | "habit" | false; children: React.ReactNode }) {
  const block = useRef<HTMLDivElement>(null);
  const height = useRef(0);
  useLayoutEffect(() => {
    const node = block.current!;
    if (waiting) {
      node.style.minBlockSize = height.current + "px";
      return () => { node.style.minBlockSize = ""; };
    }
    const observer = new ResizeObserver(([entry]) => { height.current = entry.contentRect.height; });
    observer.observe(node);
    return () => observer.disconnect();
  }, [waiting]);
  return <div ref={block} className={waiting === "habit" ? `${s.stack} ${s.readingHabit}` : s.stack}>{children}</div>;
}

function HomeVisit({ onPending, onSummary, bindBack }: HomeProps) {
  const { client, state, go, target } = useMethod();
  const { enabled, run, cancel, busy } = useTask("Hoy");
  const [data, setData] = useState<HomeRead>();
  const outdated = !!data && data.agendaRevision !== state.agendaRevision;
  const habitReady = !!data && data.activityRevision === state.activityRevision;
  const refreshAfterAction = useRef(false);
  const [issue, setIssue] = useState<{ message: string; notify?: boolean }>();
  const surface = useRef<HTMLElement>(null);
  const [message, setMessage] = useState("");
  const [other, setOther] = useState(false);
  const [discard, setDiscard] = useState<ActiveSession>();
  const [limit, setLimit] = useState(4);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const issueRef = useRef<HTMLHeadingElement>(null);
  const returnFocus = useRef(false);
  const { active, writable } = state;
  const pending = state.pending.filter(op => op.kind === "POST /closures")
    .sort((a, b) => (a.frozen?.start.startedAt ?? "").localeCompare(b.frozen?.start.startedAt ?? ""));
  const summaries = state.summaries.filter(op => !!completed(op))
    .sort((a, b) => completed(b)!.start.startedAt.localeCompare(completed(a)!.start.startedAt));
  const refresh = useEffectEvent(() => {
    if (!enabled || issue) return;
    if (busy && busy !== "read") {
      refreshAfterAction.current = true;
      return;
    }
    refreshAfterAction.current = false;
    if (busy === "read") cancel();
    void run("read", async ({ records, read, check, revision, readPlan }) => {
      const agendaRevision = revision();
      const activityRevision = client.getSnapshot().activityRevision;
      const now = new Date();
      const [plan, habit] = await Promise.all([readPlan(), read(records.habit())]);
      check();
      if (!validAgenda(plan)) throw new Problem("No se ha podido comprobar la agenda.");
      const names = new Map<string, string>();
      const starts = [active?.draft.start, ...pending.map(p => p.frozen?.start), ...summaries.map(p => completed(p)?.start)];
      for (const start of starts) {
        if (start?.origin.kind !== "routine") continue;
        const { plan: ref, dayId } = start.origin;
        const snapshot = plan.data?.plan.planId === ref.planId && plan.data.plan.version === ref.version
          ? plan.data : (await read(records.version(ref))).data;
        check();
        const name = snapshot?.days.find(day => day.dayId === dayId)?.name;
        if (name) names.set(start.sessionId, name);
      }
      if (revision() !== agendaRevision || activityRevision !== client.getSnapshot().activityRevision) return;
      setData({ plan, agendaRevision, activityRevision, names, dates: habit.dates, today: habitDateAt(now.toISOString())!, at: now.getTime() });
      setIssue(undefined);
    }, error => {
      // Una relectura en segundo plano no debe recuperar el foco si la persona ya salió del contenido.
      const notify = !!data && !surface.current?.contains(document.activeElement);
      setData(undefined);
      setIssue({ message: error.message, notify });
    });
  });
  const [reload, setReload] = useState(0);
  const operations = JSON.stringify([...pending, ...summaries].map(op => [op.opId, op.rev, op.state, op.current?.rev]));
  useEffect(() => { refresh(); }, [enabled, client, target, reload, state.agendaRevision, state.activityRevision, operations,
    active?.draft.start.sessionId, active?.rev]);
  useEffect(() => {
    if (!busy && refreshAfterAction.current) refresh();
  }, [busy]);
  useEffect(() => {
    function resume() {
      if (document.visibilityState === "visible") refresh();
    }
    document.addEventListener("visibilitychange", resume);
    return () => document.removeEventListener("visibilitychange", resume);
  }, []);
  function back() {
    cancel();
    returnFocus.current = true;
    setOther(false);
  }
  useBack(enabled ? bindBack : undefined, other ? back : undefined);
  useLayoutEffect(() => {
    if (!enabled) return;
    if (issue) {
      if (!issue.notify) issueRef.current?.focus();
    } else if (other || returnFocus.current) titleRef.current?.focus();
    returnFocus.current = false;
  }, [enabled, other, issue]);

  if (!enabled) return <AccessNotice />;
  const agenda = data && homeAgenda(data.plan, data.today);
  const available = outdated ? [] : agenda?.available ?? [];
  const incomplete = agenda?.entries.filter(row => row.status === "Por recuperar") ?? [];
  const today = agenda?.due;
  const plan = data?.plan.data;
  const next = active || pending.length || summaries.length ? available[0] : agenda?.next;
  const hasSummary = !!summaries.length;
  const separate = pending.every(op => op.frozen && op.resourceId === op.frozen.start.sessionId);
  const mainPending = !active && !other && pending[0];
  const mainSummary = !active && !other && !pending.length && hasSummary;
  const idle = !active && !pending.length && !hasSummary && !other;
  const showDay = idle && today && plan && !outdated;
  const duration = showDay && dayTiming(today.day, plan.timeBudget ?? null);
  const first = showDay && groups(today.day).flat().find(slot => slot.kind === "work");
  const goal = showDay && routineGoal(plan);
  const canStart = writable && !active && separate && data && !issue;

  function start(occurrence?: Occurrence) {
    if (!canStart || !data || outdated || client.getSnapshot().agendaRevision !== data.agendaRevision) return;
    setMessage("");
    void run(occurrence?.occurrenceId ?? "free", async v => {
      const opened = await begin(v, client, data.plan, occurrence ?? null);
      v.check();
      const live = client.getSnapshot().active;
      if (live?.draft.start.sessionId === opened.draft.start.sessionId && live.rev === opened.rev) go("Sesión");
    }, error => {
      setData(undefined);
      setIssue({ message: error.message });
      setOther(false);
      if (error.failure?.code === "session_conflict") void client.refresh();
    });
  }

  function detail(op: Operation) {
    const current = client.getSnapshot();
    if (!busy && !current.active && client.current() && current.readable &&
      current.pending.some(row => row.opId === op.opId && row.rev === op.rev)) onPending(op.opId);
  }

  function summary(op: Operation, action: "check" | "retry" | "open") {
    const verify = action !== "open";
    const trigger = document.activeElement;
    setMessage("");
    void run(op.opId, async ({ records, read, check }) => {
      let result = op;
      if (verify) {
        const snapshot = client.getSnapshot();
        const latest = snapshot.pending.find(p => p.opId === op.opId && p.rev === op.rev);
        if (!client.operations || snapshot.active || !latest) return;
        if (action === "retry" && (!snapshot.writable || !latest.canRetry)) return;
        check(action === "retry");
        result = await read(client.operations[action]({ opId: op.opId, rev: op.rev }));
        check();
        if (result.opId !== op.opId || result.resourceId !== op.resourceId || client.getSnapshot().active) return;
        if (!completed(result)) {
          setMessage(result.current?.state === "voided" ? "Sesión anulada." :
            result.canRetry && client.getSnapshot().writable ? "La sesión no consta como guardada. Puedes enviarla otra vez" :
              "Seguimos sin poder confirmarlo. Tus series siguen aquí");
          return;
        }
      }
      const effective = await read(records.session(result.resourceId));
      check();
      const snapshot = client.getSnapshot();
      const current = snapshot.summaries.find(row => row.opId === result.opId && row.rev === result.rev);
      if (!current || !completed(current) || snapshot.active || effective.state !== "completed" ||
        effective.rev !== current.current?.rev || effective.sessionId !== result.resourceId ||
        effective.rev < (result.current?.rev ?? 0)) return;
      if (document.visibilityState === "visible" && (document.activeElement === trigger ||
        (!trigger?.isConnected && document.activeElement === document.body))) {
        onSummary(result.opId);
      }
    }, () => {
      if (!client.getSnapshot().active) setMessage(verify ?
        "Seguimos sin poder confirmarlo. Tus series siguen aquí" : "No se ha podido comprobar el resumen. Vuelve a leer.");
    });
  }

  function discardSession() {
    if (!discard || !writable) return;
    void run("discard", async ({ read, check }) => {
      check(true);
      await read(client.session.discard(discard));
      check();
      setDiscard(undefined);
      setMessage("Sesión descartada.");
      setReload(n => n + 1);
      document.querySelector<HTMLElement>("[data-view-title]")?.focus();
    }, error => { setMessage(error.message); setDiscard(undefined); });
  }

  const title = active ? sessionName(active.draft.start, data?.names) :
    other ? "Elige una sesión" : mainPending ? "Cierres por confirmar" :
      mainSummary || (habitReady && data.dates.includes(data.today) && !today) ? "Sesión guardada" :
        !data || outdated ? "" : !data.plan.data ? "Aún no tienes rutina" : today ? today.day.name :
          !available.length ? "No quedan citas disponibles" : "Hoy descansas";
  const free = canStart && <Action aria-disabled={outdated} waiting={busy === "free" && "Empezando…"} onClick={() => start()}>Sesión libre</Action>;
  const messageNode = <p role="status" className={s.status}>{message}</p>;

  return <section ref={surface} className={s.surface}>
    <div className={s.stack}>
      <AgendaSpace waiting={outdated ? "agenda" : !!data && !habitReady && "habit"}>
        {habitReady && !outdated && <p className={s.accent}>{formatDate(data.today)} · {data.dates.length} {data.dates.length === 1 ?
          "día de entrenamiento" : "días de entrenamiento"}</p>}
        {title && <h2 tabIndex={-1} ref={titleRef}>{title}
          {active && <> · {reviewClosure(active.draft).done.filter(p => p.kind === "work").length} de {
            active.draft.positions.filter(p => p.kind === "work").length} series</>}</h2>}
        {(!data || outdated) && !issue && <p className={s.reading}>Consultando tu agenda…</p>}
        {issue && <div className={s.alert}><h3 tabIndex={-1} ref={issueRef}>
          <span role={issue.notify ? "alert" : undefined}>{issue.message}</span>
        </h3>
          <Action waiting={busy === "read" && "Consultando…"} onClick={() => {
            setData(undefined); setIssue(undefined); setReload(n => n + 1);
          }}>Volver a leer</Action></div>}
        {!writable && <p>Solo consulta. Ahora no se pueden guardar cambios.</p>}
        {duration && <div className={s.group}>
          {(goal || today.flexible) && <p>{goal} {today.flexible && <>Fecha sugerida · {formatDate(today.occurrence.date)}. Puedes entrenar otro día. </>}
            {agenda?.repeat && "Día repetible sin objetivo semanal."}</p>}
          <TimeSummary values={[duration]} budget={plan.timeBudget}/>
          {duration.fit === "over" && <p className={s.alert}>Supera el tiempo disponible.</p>}
          {first && <div><strong>{exerciseName(first.variant)}</strong><p>{slotText(first)}</p></div>}
        </div>}
        {active ? <Action primary onClick={() => {
          if (client.current() && client.getSnapshot().active?.draft.start.sessionId === active.draft.start.sessionId) go("Sesión");
        }}>Reanudar sesión</Action> : idle && !outdated && canStart && (today ?
          <Action primary waiting={busy === today.occurrence.occurrenceId && "Empezando…"}
            onClick={() => start(today.occurrence)}>{agenda?.repeat ? "Repetir rutina" : "Empezar sesión"}</Action> :
          !data.plan.data && <Action primary onClick={() => go("Plan", "plan-entrevista")}>Preparar mi rutina</Action>)}
        {active && data && canDiscard(active, data.at) && writable &&
          <Action className={s.danger} onClick={() => setDiscard(active)}>Descartar</Action>}
        {duration && <Timing value={duration} budget={plan.timeBudget} detailOnly/>}
        {!other && !outdated && incomplete.length > 0 && <section className={s.group} aria-label="Registros incompletos">
          {incomplete.map(row =>
            <p key={row.occurrence.occurrenceId} className={s.alert}>{row.day.name} · {formatDate(row.occurrence.date)} ·
              Registro incompleto. Hay que recuperar esta sesión.</p>)}
          <Action onClick={() => go("Perfil", "perfil-historial")}>Ver historial</Action>
        </section>}
        {!outdated && !other && next && <div className={s.panel}><p className={s.muted}>Próxima cita · {formatDate(next.occurrence.date)}</p>
          <strong>{next.day.name}</strong>{next.flexible && <p>Fecha sugerida</p>}</div>}
      </AgendaSpace>
      {!other && pending.slice(0, limit).map(op => {
        const start = op.frozen?.start;
        const label = start ? sessionName(start, data?.names) + ", " + formatDate(start.habitDate) : "Cierre pendiente";
        return <div key={op.opId} className={s.panel}>
          <h3>{label} · {op.state === "conflict" ? "En conflicto" : op.state === "rejected" ? "Rechazado" : "Por confirmar"}</h3>
          {!active && <Action aria-label={"Ver sus series · " + label} onClick={() => detail(op)}>Ver sus series</Action>}
          {client.operations && !active && <Action primary={mainPending === op} aria-label={"Comprobar ahora · " + label}
            waiting={busy === op.opId && "Comprobando…"} onClick={() => summary(op, "check")}>Comprobar ahora</Action>}
          {!active && client.operations && writable && op.canRetry &&
            <Action aria-label={"Reintentar envío · " + label} aria-disabled={!!busy}
              onClick={() => summary(op, "retry")}>Reintentar envío</Action>}
        </div>;
      })}
      {!other && pending.length > limit && <Action onClick={() => setLimit(limit + 4)}>Ver más cierres</Action>}
      {!other && !active && pending.length > 0 && canStart && <Action onClick={() => setOther(true)}>Empezar otra sesión</Action>}
      {!other && !active && summaries.slice(0, limit).map((op, index) => {
        const start = completed(op)!.start;
        return <div className={s.group} key={op.opId}><p>{sessionName(start, data?.names)} · {formatDate(start.habitDate)}</p>
          <Action primary={mainSummary && !index} waiting={busy === op.opId && "Consultando…"}
            onClick={() => summary(op, "open")}>Ver resumen</Action></div>;
      })}
      {!other && !active && summaries.length > limit && <Action onClick={() => setLimit(limit + 4)}>Ver más resúmenes</Action>}
      {idle && data && !data.plan.data && writable && !issue && <div className={s.row}>
        <Action onClick={() => go("Plan", "plan-manual")}>Crear la mía</Action>{free}</div>}
      {!active && !other && data?.plan.data && <Action onClick={() => go("Plan")}>Ver plan</Action>}
      {mainSummary && !agenda?.repeat && free}
      {!active && !other && !outdated && agenda?.review && <Action onClick={() => go("Plan", "plan-revision")}>Revisar rutina</Action>}
      <BlockActions place="Hoy" shown={!active && !other && !outdated && agenda?.review ? data?.plan.data ?? undefined : undefined}
        bindBack={bindBack} done={(_, message) => { setMessage(message); setReload(n => n + 1); }}/>
      {!active && !other && !mainPending && agenda?.repeat && free}
      {idle && today?.flexible && available.length > 1 && !agenda?.repeat &&
        <Action onClick={() => setOther(true)}>Elegir otra cita</Action>}
      {(mainSummary || (idle && data?.plan.data && !today)) && canStart && !outdated &&
        <Action onClick={() => setOther(true)}>Entrenar igualmente</Action>}
      {other && canStart && <>
        {available.slice(0, limit).map(({ day, occurrence }) => <Action key={occurrence.occurrenceId}
          waiting={busy === occurrence.occurrenceId && "Empezando…"} onClick={() => start(occurrence)}>
          {day.name} · {day.weekday == null && "Fecha sugerida · "}{formatDate(occurrence.date)}</Action>)}
        {available.length > limit && <Action onClick={() => setLimit(limit + 4)}>Ver más citas</Action>}
        {free}<Action onClick={back}>Atrás</Action></>}
      {messageNode}
    </div>
    {discard && active && discard.rev === active.rev && <Sheet title="Descartar sesión" bindBack={bindBack}
      close={() => { cancel(); setDiscard(undefined); }}>
      <p>Se perderán las series de esta sesión. El día no contará.</p>
      <Action data-first onClick={() => setDiscard(undefined)}>Conservar sesión</Action>
      <Action className={s.danger} waiting={busy === "discard" && "Descartando…"} onClick={discardSession}>Descartar sesión</Action>
    </Sheet>}
  </section>;
}
