"use client";

import { Component, createRef, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { useMethod } from "@/components/navigation/MethodContext";
import { useGestureLayout } from "@/components/use-gesture-layout";
import type { ActiveSession, CurrentPlan, Operation } from "@/lib/method-client/types";
import type { Occurrence, SessionStart } from "@/lib/method/contracts";
import { habitDateAt } from "@/lib/method/validation";
import { sessionTotals } from "@/lib/method/metrics";
import { reviewClosure } from "@/lib/method/session";
import { dayTiming } from "@/lib/method/time";
import { homeAgenda, completed, exerciseName, formatDate, groups, validAgenda } from "./model";
import { slotText } from "./Exercises";
import { routineGoal } from "./Preview";
import { BlockActions } from "./BlockActions";
import { importedConflict } from "./conflicts";
import { begin } from "./start";
import { AccessNotice, Action, AgendaProblem, ImportNotice, Problem, Sheet, useBack, useTask, type BindBack, type Visit } from "./ui";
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

function progress(work: number, planned: number | undefined, warmups: number, extras: number) {
  return [
    (planned ? work + " de " + planned : work) + ((planned ?? work) === 1 ? " serie de trabajo" : " series de trabajo"),
    warmups && (warmups === 1 ? "1 aproximación hecha" : warmups + " aproximaciones hechas"),
    planned && extras && (extras === 1 ? "1 serie extra" : extras + " series extra"),
  ].filter(Boolean).join(" · ");
}

function activeProgress({ draft }: ActiveSession) {
  const planned = draft.start.plannedAtStart;
  const { done } = reviewClosure(draft);
  const work = done.filter(p => p.kind === "work");
  const count = planned ? work.filter(p => planned.includes(p.positionId)).length : work.length;
  return progress(count, planned?.length, done.length - work.length, work.filter(p => p.origin === "extra").length);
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

function closureOverflow(button: HTMLElement) {
  const box = button.getBoundingClientRect();
  const style = getComputedStyle(button);
  const ring = style.outlineStyle === "none" ? 0 : parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
  const bar = button.closest(".workspace")?.querySelector(":scope > .primary-nav");
  const bottom = bar && getComputedStyle(bar).position === "fixed"
    ? Math.min(window.innerHeight, bar.getBoundingClientRect().top) : window.innerHeight;
  if (box.height + 2 * ring > bottom || box.left < ring || box.right + ring > window.innerWidth) return null;
  return box.top < ring ? Math.floor(box.top - ring) : Math.max(0, Math.ceil(box.bottom + ring - bottom));
}

type ContentProps = { waiting: boolean; resultKey?: string; children: React.ReactNode };

// Medir justo antes de que React sustituya la espera y después del anclaje natural del navegador.
class HomeContent extends Component<ContentProps> {
  private focused?: { button: HTMLElement; scrollY: number };
  private result = createRef<HTMLSpanElement>();
  private announced?: string;

  getSnapshotBeforeUpdate(previous: ContentProps) {
    const focus = this.focused;
    if (!previous.waiting || this.props.waiting || !focus || focus.button !== document.activeElement ||
      focus.scrollY !== window.scrollY || !document.hasFocus() || document.querySelector("dialog[open]")) return null;
    return closureOverflow(focus.button) === 0 ? focus.button : null;
  }

  componentDidUpdate(previous: ContentProps, _state: unknown, button: HTMLElement | null) {
    const { waiting, resultKey } = this.props;
    const result = this.result.current!;
    if (!resultKey && result.textContent) result.textContent = "";
    if (!waiting && !resultKey) this.announced = undefined;
    if (!previous.waiting || waiting || !document.hasFocus() ||
      document.visibilityState !== "visible" || document.querySelector("dialog[open]")) return;
    if (resultKey && resultKey !== this.announced) {
      result.textContent = "Agenda actualizada";
      this.announced = resultKey;
    }
    if (button && document.activeElement === button) {
      const top = closureOverflow(button);
      if (top) window.scrollBy({ top, behavior: "instant" });
    }
  }

  render() {
    return <div className={s.stack} onFocusCapture={({ target }) => {
      this.focused = target.closest("[data-pending-closure]") ? { button: target, scrollY: window.scrollY } : undefined;
    }}>
      {this.props.children}
      <span className="sr-only" role="status" ref={this.result}/>
    </div>;
  }
}

function HomeVisit({ onPending, onSummary, bindBack }: HomeProps) {
  const { client, state, go, target } = useMethod();
  const { enabled, run, cancel, busy } = useTask("Hoy");
  // Una consulta de cierre local no espera al GET de agenda ni lo cancela.
  const { run: checkClosure, busy: checking } = useTask("Hoy");
  const [loaded, setData] = useState<HomeRead>();
  const { held, onPointerDownCapture } = useGestureLayout();
  const [waitAtPress, setWaitAtPress] = useState<"initial" | "refresh">();
  const refreshAfterAction = useRef(false);
  const [issue, setIssue] = useState<{ problem: Problem; notify?: boolean }>();
  const surface = useRef<HTMLElement>(null);
  const [message, setMessage] = useState("");
  const [selecting, setOther] = useState(false);
  const other = selecting && !state.active;
  const [discard, setDiscard] = useState<ActiveSession>();
  const [limit, setLimit] = useState(4);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const issueRef = useRef<HTMLHeadingElement>(null);
  const returnFocus = useRef(false);
  const removed = enabled && target === "copia-retirada";
  const receipt = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (removed && client.current() && receipt.current && !receipt.current.textContent) {
      receipt.current.textContent = "Se ha quitado la copia de este dispositivo. Se conserva la versión de tu cuenta.";
    }
  }, [removed, client]);
  const { active, writable } = state;
  const pending = state.pending.filter(op => op.kind === "POST /closures" && !importedConflict(op))
    .sort((a, b) => (a.frozen?.start.startedAt ?? "").localeCompare(b.frozen?.start.startedAt ?? ""));
  const summaries = state.summaries.filter(op => !!completed(op))
    .sort((a, b) => completed(b)!.start.startedAt.localeCompare(completed(a)!.start.startedAt));
  const refresh = useEffectEvent(() => {
    if (!enabled || issue) return;
    if (checking || (busy && busy !== "read")) {
      refreshAfterAction.current = true;
      return;
    }
    refreshAfterAction.current = false;
    if (busy === "read") cancel();
    const load = async ({ records, read, check, revision, readPlan }: Visit) => {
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
        if (name) names.set(start.sessionId, "Rutina · " + name);
      }
      if (revision() !== agendaRevision || activityRevision !== client.getSnapshot().activityRevision) return;
      setData({ plan, agendaRevision, activityRevision, names, dates: habit.dates, today: habitDateAt(now.toISOString())!, at: now.getTime() });
      setIssue(undefined);
    };
    const superseded = () => state.agendaRevision !== client.getSnapshot().agendaRevision ||
      state.activityRevision !== client.getSnapshot().activityRevision;
    void run("read", async visit => {
      try { await load(visit); }
      catch (error) {
        visit.check();
        // La señal nueva ya provoca su propia lectura. Sin señal, reponer una vez el GET descartado por P4.
        if (superseded()) return;
        if (!(error instanceof Problem) || error.failure?.reason !== "stale") throw error;
        await load(visit);
      }
    }, () => {
      if (superseded()) return;
      const notify = !!document.activeElement?.closest("[data-pending-closure]") ||
        (!!loaded && !surface.current?.contains(document.activeElement));
      setData(undefined);
      setIssue({ problem: new AgendaProblem(), notify });
    });
  });
  const [reload, setReload] = useState(0);
  const operations = JSON.stringify([...pending, ...summaries].map(op => [op.opId, op.rev, op.state, op.current?.rev]));
  useEffect(() => { refresh(); }, [enabled, client, target, reload, state.agendaRevision, state.activityRevision, operations,
    active?.draft.start.sessionId, active?.rev]);
  useEffect(() => {
    if (!checking && !busy && refreshAfterAction.current) refresh();
  }, [busy, checking]);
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
  // Mantener solo la presentación de la espera que ya se veía al tocar un cierre.
  // En una relectura, conservar también el espacio de la agenda y el acceso a Ver plan.
  const heldWait = held && !issue ? waitAtPress : undefined;
  const data = heldWait === "initial" ? undefined : loaded;
  const outdated = !!data && (heldWait === "refresh" || data.agendaRevision !== state.agendaRevision);
  const habitReady = !!data && data.activityRevision === state.activityRevision;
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
  const waiting = (!data || outdated) && !issue;
  // Al recuperar un registro, actividad y agenda pueden invalidarse por separado para el mismo resultado.
  const resultKey = habitReady && !outdated && !issue && !active && !other && !message && !checking && !removed
    ? JSON.stringify([data.plan.rev, data.activityRevision, data.today, data.dates.length, next?.occurrence.occurrenceId])
    : undefined;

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
      setIssue({ problem: error });
      setOther(false);
      if (error.failure?.code === "session_conflict") void client.refresh();
    });
  }

  function detail(op: Operation) {
    const current = client.getSnapshot();
    if ((!busy || busy === "read") && client.current() && current.readable &&
      current.pending.some(row => row.opId === op.opId && row.rev === op.rev && row.state === op.state &&
        row.kind === op.kind && row.resourceId === op.resourceId && !importedConflict(row))) onPending(op.opId);
  }

  function summary(op: Operation, action: "check" | "retry" | "open") {
    const verify = action !== "open";
    const trigger = document.activeElement;
    const execute = action === "check" ? checkClosure : run;
    setMessage("");
    void execute(op.opId, async ({ records, read, check }) => {
      let result = op;
      if (verify) {
        const snapshot = client.getSnapshot();
        const latest = snapshot.pending.find(p => p.opId === op.opId && p.rev === op.rev);
        if (!client.operations || !latest) return;
        if (action === "retry" && (snapshot.active || !snapshot.writable || !latest.canRetry)) return;
        check(action === "retry");
        result = await read(client.operations[action]({ opId: op.opId, rev: op.rev }));
        check();
        if (result.opId !== op.opId || result.resourceId !== op.resourceId ||
          client.getSnapshot().active?.draft.start.sessionId !== active?.draft.start.sessionId) return;
        if (!completed(result)) {
          setMessage(result.current?.state === "voided" ? "Sesión anulada." :
            result.canRetry && !active && client.getSnapshot().writable ? "La sesión no consta como guardada. Puedes enviarla otra vez" :
              "Seguimos sin poder confirmarlo. Tus series siguen aquí");
          return;
        }
      }
      if (client.getSnapshot().active) {
        const confirmed = client.getSnapshot().summaries.find(row => row.opId === result.opId && row.rev === result.rev);
        const start = confirmed && completed(confirmed)?.start;
        if (verify && start) setMessage("Cierre confirmado · " + sessionName(start, data?.names) + ", " + formatDate(start.habitDate, true));
        return;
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
      if (verify || !client.getSnapshot().active) setMessage(verify ?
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
        !data || outdated ? "" : !data.plan.data ? "Aún no tienes rutina" : today ? "Rutina · " + today.day.name :
          !available.length ? "No quedan citas disponibles" : "Hoy descansas";
  const free = canStart && <Action aria-disabled={outdated} waiting={busy === "free" && "Empezando…"} onClick={() => start()}>Sesión libre</Action>;
  const messageNode = <p role="status" className={s.status}>{message}</p>;

  // Con una sesión en curso, la agenda puede llegar después de que ya se esté consultando un cierre.
  const closuresFirst = !!active && pending.length > 0;
  const heading = <>
    {title && <h2 tabIndex={-1} ref={titleRef} id={removed && mainPending ? target : undefined}>{title}</h2>}
    {active && <p>{activeProgress(active)}</p>}
  </>;
  const resume = active && <Action primary onClick={() => {
    if (client.current() && client.getSnapshot().active?.draft.start.sessionId === active.draft.start.sessionId) go("Sesión");
  }}>Reanudar sesión</Action>;
  const agendaContent = (
    <AgendaSpace waiting={outdated ? "agenda" : !!data && !habitReady && "habit"}>
      {habitReady && !outdated && <p className={s.accent}>{formatDate(data.today)} · {data.dates.length} {data.dates.length === 1 ?
        "día de entreno" : "días de entreno"}</p>}
      {!closuresFirst && heading}
      {waiting && <p className={s.reading}>Consultando tu agenda…</p>}
      {issue && <div className={s.alert}><h3 tabIndex={-1} ref={issueRef}>
        <span role={issue.notify ? "alert" : undefined}>{issue.problem.message}</span>
      </h3>
        <Action primary={!active && !mainPending && issue.problem instanceof AgendaProblem}
          waiting={busy === "read" && "Consultando…"} onClick={() => {
            setData(undefined); setIssue(undefined); setReload(n => n + 1);
          }}>{issue.problem instanceof AgendaProblem ? "Reintentar" : "Volver a leer"}</Action></div>}
      {!writable && <p>Solo consulta. Ahora no se pueden guardar cambios.</p>}
      {duration && <div className={s.group}>
        {(goal || today.flexible) && <p>{goal} {today.flexible && <>Fecha sugerida · {formatDate(today.occurrence.date)}. Puedes entrenar otro día. </>}
          {agenda?.repeat && "Día repetible sin objetivo semanal."}</p>}
        <TimeSummary values={[duration]} budget={plan.timeBudget}/>
        {duration.fit === "over" && <p className={s.alert}>Supera el tiempo disponible.</p>}
        {first && <div><strong>{exerciseName(first.variant)}</strong><p>{slotText(first)}</p></div>}
      </div>}
      {!closuresFirst && resume}
      {idle && !outdated && canStart && (today ?
        <Action primary waiting={busy === today.occurrence.occurrenceId && "Empezando…"}
          onClick={() => start(today.occurrence)}>{agenda?.repeated ? "Repetir rutina" : "Empezar sesión"}</Action> :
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
      {!outdated && !other && next && <div className={s.panel}>
        <p className={s.muted}>{showDay && today.flexible ? "Después" : "Próxima cita"} · {formatDate(next.occurrence.date)}</p>
        <strong>{next.day.name}</strong>{next.flexible && <p>Fecha sugerida</p>}</div>}
    </AgendaSpace>
  );

  return <section ref={surface} className={s.surface}>
    <HomeContent waiting={waiting} resultKey={resultKey}>
      {closuresFirst ? <>{heading}{resume}</> : agendaContent}
      {removed && closuresFirst && <h2 id={target} tabIndex={-1}>Cierres por confirmar</h2>}
      {removed && <p role="status" ref={receipt} className={s.status}/>}
      {!other && pending.slice(0, limit).map(op => {
        const start = op.frozen?.start;
        const conflict = op.state === "conflict";
        const time = conflict && start ? new Date(start.startedAt).toLocaleTimeString("es-ES", {
          timeZone: start.startZone, hour: "2-digit", minute: "2-digit", second: "2-digit",
        }) : "";
        const label = start ? sessionName(start, data?.names) + ", " + formatDate(start.habitDate, true) +
          (time ? " a las " + time : "") : "Cierre pendiente";
        return <div key={op.opId} data-pending-closure className={s.panel}
          onPointerDownCapture={event => {
            setWaitAtPress(waiting ? (outdated ? "refresh" : "initial") : undefined);
            onPointerDownCapture(event);
          }}>
          <h3>{label} · {op.state === "conflict" ? "En conflicto" : op.state === "rejected" ? "Rechazado" : "Por confirmar"}</h3>
          {conflict ? <Action primary={mainPending === op} aria-label={"Comparar versiones · " + label}
            onClick={() => detail(op)}>Comparar versiones</Action> :
            <Action aria-label={"Ver sus series · " + label} onClick={() => detail(op)}>Ver sus series</Action>}
          {!conflict && client.operations && <Action primary={mainPending === op} aria-label={"Comprobar ahora · " + label}
            aria-disabled={!!checking || (!!busy && busy !== "read")} waiting={checking === op.opId && "Comprobando…"} onClick={() => summary(op, "check")}>Comprobar ahora</Action>}
          {!conflict && !active && client.operations && writable && op.canRetry &&
            <Action aria-label={"Reintentar envío · " + label} aria-disabled={!!busy || !!checking}
              onClick={() => summary(op, "retry")}>Reintentar envío</Action>}
        </div>;
      })}
      {!other && pending.length > limit && <Action onClick={() => setLimit(limit + 4)}>Ver más cierres</Action>}
      {!other && state.pending.some(importedConflict) && <ImportNotice/>}
      {closuresFirst && agendaContent}
      {!other && !active && pending.length > 0 && canStart && <Action onClick={() => setOther(true)}>Empezar otra sesión</Action>}
      {!other && !active && summaries.slice(0, limit).map((op, index) => {
        if (op.current?.state !== "completed") return null;
        const { start, positions } = op.current.data.closure;
        const { compliance, workSets, extras } = sessionTotals(op.current.data);
        const warmups = positions.filter(p => p.kind === "warmup" && p.done).length;
        return <div className={s.group} key={op.opId}><p>{sessionName(start, data?.names)} · {formatDate(start.habitDate)}</p>
          <p>{progress(compliance?.done ?? workSets, compliance?.planned, warmups, extras)}</p>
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
    </HomeContent>
    {discard && active && discard.rev === active.rev && <Sheet title="Descartar sesión" bindBack={bindBack}
      close={() => { cancel(); setDiscard(undefined); }}>
      <p>Se perderán las series de esta sesión. El día no contará.</p>
      <Action data-first onClick={() => setDiscard(undefined)}>Conservar sesión</Action>
      <Action className={s.danger} waiting={busy === "discard" && "Descartando…"} onClick={discardSession}>Descartar sesión</Action>
    </Sheet>}
  </section>;
}
