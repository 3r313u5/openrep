"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, MouseEvent, PointerEvent } from "react";
import { useMethod } from "@/components/navigation/MethodContext";
import type { ActiveSession, Close, Edit } from "@/lib/method-client/types";
import type { MethodProfile, SessionPosition } from "@/lib/method/contracts";
import { nextAction } from "@/lib/method/session";
import { LIVE_LIMITS } from "@/lib/live-session";
import { withinLimits } from "@/lib/method/validation";
import { EditFigures, Progression, SlotEditor } from "./MethodEditors";
import { MethodFields, Sheet } from "./MethodFields";
import { MethodGuide, PreviousMark } from "./MethodGuide";
import { MethodPending } from "./MethodPending";
import { answer, PracticePrompt, usePractice } from "./MethodPractice";
import { MethodRest } from "./MethodRest";
import { MethodReview } from "./MethodReview";
import {
  closureDestination, comparisonText, editText, exerciseName, fieldText, figuresText, lastRegistered, numberText, validateFields,
  type Back, type Destination, type Field,
} from "./method-session";
import { conflictWarning, memoryWarning, useMethodDraft, useVisit } from "./use-method-draft";

type Props = Destination & { pendingOpId: string | null; bindBack?: Back };
type Panel = "options" | "guide" | "discard" | "add" | "replace" | "progress" | "switch";
type Layer = Panel | { edit: SessionPosition };
const select = (p: SessionPosition): Edit => ({ type: "select", selection: { positionId: p.positionId } });
const lossMessage = "No se ha podido guardar en este navegador. Tu sesión sigue abierta";

function useGestures() {
  const started = useRef<string | null>(null);
  const last = useRef<{ time: number; x: number; y: number } | null>(null);
  const intent = (target: EventTarget) => (target as HTMLElement).closest("button")?.dataset.intent ?? "";
  return {
    onPointerDownCapture(event: PointerEvent) {
      started.current = (event.target as Element).closest('[aria-disabled="true"]') ? "blocked" : intent(event.target);
    },
    onKeyDownCapture(event: KeyboardEvent) {
      if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
    },
    onClickCapture(event: MouseEvent) {
      const current = intent(event.target);
      const pointer = event.detail > 0;
      const previous = last.current;
      const now = performance.now();
      const different = pointer && started.current !== null && started.current !== current;
      started.current = null;
      const bounced = previous && now - previous.time < 600 &&
        (!!current || (pointer &&
          Math.hypot(previous.x - event.clientX, previous.y - event.clientY) <= 24));
      if (different || bounced) {
        event.preventDefault();
        event.stopPropagation();
      } else if (current) last.current = { time: now, x: event.clientX, y: event.clientY };
    },
  };
}

export function MethodSession(props: Props) {
  const { client, state, view } = useMethod();
  if (!client.current() || view !== "Sesión" || state.status === "loading") return null;
  if (!state.readable && state.status !== "blocked") return null;
  return <SessionVisit {...props} />;
}

function SessionVisit({ pendingOpId, bindBack, onPending, onSummary }: Props) {
  const { client, state, go } = useMethod();
  const gestures = useGestures();
  // P4 publica la separación antes de resolver close. Mantener el botón y la visita hasta su respuesta.
  const [closing, setClosing] = useState<ActiveSession | null>(null);
  const active = state.active ?? closing;
  return (
    <div className="ms-session" {...gestures}>
      {active ? <Active key={active.draft.start.sessionId} initial={active} bindBack={bindBack}
        onPending={onPending} onSummary={onSummary} hold={setClosing} /> :
        state.status === "blocked" ? <button type="button" onClick={() => client.refresh()}>Reintentar lectura</button> :
        pendingOpId ? <MethodPending key={pendingOpId} opId={pendingOpId} bindBack={bindBack} onSummary={onSummary} /> :
        <button type="button" onClick={() => go("Hoy")}>Volver a Hoy</button>}
    </div>
  );
}

function Active({ initial, bindBack, hold, onPending, onSummary }: Destination & {
  initial: ActiveSession; bindBack?: Back; hold: (value: ActiveSession | null) => void;
}) {
  const { client, state, go } = useMethod();
  const editor = useMethodDraft(client, initial);
  const { active, typing, apply, perform, busy, error, setError } = editor;
  const [profile, setProfile] = useState<MethodProfile | null>(null);
  const [layer, setLayer] = useState<Layer | null>(null);
  const [review, setReview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [retry, setRetry] = useState(false);
  const [notice, setNotice] = useState("");
  const [problem, setProblem] = useState<{ field: Field; message: string } | null>(null);
  const [practice, setPractice] = useState<SessionPosition | null>(null);
  const practiceAfter = usePractice(initial);
  const root = useRef<HTMLDivElement>(null);
  const visit = useVisit(client);
  const { draft } = active;
  const { positions } = draft;
  const chosen = positions.find(p => p.positionId === active.selection?.positionId) ?? positions[0];
  const row = chosen && typing?.selection.positionId === chosen.positionId
    ? { ...chosen, adjustment: typing.adjustment } : chosen;
  const available = row?.state === "pending";
  const next = row && nextAction(draft, row.positionId);
  const following = positions.find(p => p.positionId === next?.positionId);
  const last = positions.find(p => p.positionId === active.openRestAfter) ?? lastRegistered(draft);
  const advanced = profile ? profile.level === "advanced" : row?.target?.rir != null;
  const showRir = advanced || !!row?.adjustment?.rir;
  const open = !!last && active.openRestAfter === last.positionId;
  const group = positions.filter(p => p.variant === row?.variant).sort((a, b) => a.ordinal - b.ordinal);
  const previous = group.filter(p => !!p.done).sort((a, b) => b.done!.completedAt.localeCompare(a.done!.completedAt))[0];
  const canAdapt = available && advanced && !row.adjustment && previous?.done?.rirSource === "visible" &&
    row.kind === "work" && row.unit === "reps";
  const changed = !busy && !editor.marking && (!typing || editor.volatile) && state.active && state.active.rev !== active.rev;
  const editing = layer && typeof layer === "object" ? layer.edit : null;
  const observed = changed && editing ? state.active?.draft.positions.find(p => p.positionId === editing.positionId) : undefined;
  const conflict = observed && JSON.stringify(observed) !== JSON.stringify(editing) ? observed : undefined;
  const selectedNow = state.active?.draft.positions.find(p => p.positionId === chosen?.positionId);
  const canKeepEdit = row?.adjustment && selectedNow?.state === "pending" && row.variant === selectedNow.variant &&
    row.unit === selectedNow.unit && row.loadMode === selectedNow.loadMode;
  const sameSelection = JSON.stringify(active.selection) === JSON.stringify(state.active?.selection) &&
    JSON.stringify(row) === JSON.stringify(selectedNow);
  const comparing = !!(!layer && (changed || error === conflictWarning) && state.active);
  const comparisonTitle = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (comparing) comparisonTitle.current?.focus();
  }, [comparing]);
  const blocked = state.status === "blocked" || !state.writable;
  const title = row ? exerciseName(row) : "Sesión libre";

  useEffect(() => {
    let current = true;
    void client.records?.profile().then(result => {
      if (current && client.current() && result.ok) setProfile(result.value.data);
    });
    return () => { current = false; };
  }, [client]);

  const restore = useRef(initial.selection);
  useLayoutEffect(() => {
    const selection = restore.current;
    if (!selection?.field) return;
    const frame = requestAnimationFrame(() => {
      const field = root.current?.querySelector<HTMLInputElement>(`[data-field="${selection.field}"]`);
      if (client.current() && field && (document.activeElement === document.body ||
        document.activeElement?.matches("[data-view-title], h1, h2"))) {
        field.focus();
        if (selection.start !== undefined && selection.end !== undefined) field.setSelectionRange(selection.start, selection.end);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [client]);

  function focus(selector: string, id?: string) {
    const element = root.current;
    requestAnimationFrame(() => {
      if (!element?.isConnected || !client.current()) return;
      const target = Array.from(element.querySelectorAll<HTMLElement>(selector))
        .find(node => id === undefined || node.dataset.position === id);
      (target ?? element.querySelector<HTMLElement>("[data-main]"))?.focus();
    });
  }

  function dismiss() {
    if (changed && state.active && sameSelection && !review) editor.adopt(state.active);
    setLayer(null);
    setError("");
    setNotice("");
  }
  function show(panel: Layer) {
    if (busy) return;
    setError("");
    setNotice("");
    setLayer(panel);
  }
  function ready(message: string) {
    setProblem(null);
    setLayer(null);
    setNotice(message);
  }
  function proceed(actions: Edit[], then: (updated: ActiveSession) => void, failure?: string) {
    apply(actions, updated => {
      setPractice(null);
      then(updated);
    }, failure);
  }
  function jump(to: SessionPosition) {
    const actions: Edit[] = [];
    if (to.state === "removed" || to.state === "skipped") actions.push({ type: "state", id: to.positionId, state: "pending" });
    proceed([...actions, select(to)], () => {
      ready("");
      setReview(false);
      focus("[data-exercise]");
    });
  }

  function startReview() {
    proceed([], () => {
      ready("");
      setRetry(false);
      setReview(true);
    });
  }
  function resume(to?: SessionPosition) {
    if (busy) return;
    setRetry(false);
    setError("");
    if (to) return jump(to);
    setReview(false);
    focus("[data-main]");
  }
  function register() {
    if (busy) return;
    if (!row) return show("add");
    if (!available) return following ? jump(following) : startReview();
    const result = validateFields(row, showRir);
    if (!result.values) {
      setProblem({ field: result.field, message: result.error });
      focus(`[data-field="${result.field}"]`);
      return;
    }
    const id = row.positionId;
    setNotice("");
    proceed([{ type: "register", id, rirVisible: showRir }], updated => {
      ready(`Serie ${row.ordinal} registrada`);
      setPractice(practiceAfter(updated, id) ?? null);
    }, `Serie ${row.ordinal} sin guardar. Tus valores siguen aquí`);
  }

  function undo() {
    if (!last) return;
    const adjusted = row && row.positionId !== last.positionId && row.adjustment;
    apply([{ type: "undo", id: last.positionId }], () => {
      setPractice(null);
      ready(`Serie ${last.ordinal} deshecha` + (adjusted ? `. Tu ajuste de la serie ${row.ordinal} se conserva` : ""));
      focus(last.variant === row?.variant ? "[data-main]" : "[data-exercise]");
    });
  }

  function changeState(action: "skipped" | "removed" | "postpone") {
    const id = row.positionId;
    const to = positions.find(p => p.state === "pending" && p.positionId !== id &&
      (action === "postpone" ? p.variant !== row.variant : p.variant === row.variant)) ??
      positions.find(p => p.state === "pending" && p.positionId !== id);
    const change: Edit = action === "postpone" ? { type: action, id } : { type: "state", id, state: action };
    proceed(to ? [change, select(to)] : [change], () => {
      ready(`Serie ${row.ordinal} ${action === "postpone" ? "pospuesta" : action === "removed" ? "quitada" : "omitida"}`);
      if (action !== "postpone") focus("[data-recover]", id);
      else focus("[data-exercise]");
    });
  }

  function close(reviewed: ActiveSession, options: Close) {
    perform(async latest => {
      if (latest.rev !== reviewed.rev) return setError(conflictWarning);
      const valid = visit();
      setSaving(true);
      hold(reviewed);
      const result = await client.session.close(reviewed, options);
      if (!valid()) return;
      const snapshot = client.getSnapshot();
      setSaving(false);
      hold(null);
      if (!result.ok) {
        if (result.reason === "stale") return;
        if (result.reason === "conflict") {
          setError(conflictWarning);
          void client.refresh();
        } else {
          setRetry(true);
          setError(lossMessage);
        }
        return;
      }
      const op = result.value;
      const destination = closureDestination(snapshot, op, draft.start.sessionId);
      if (destination === "summary") onSummary(op.opId);
      if (destination === "pending") onPending(op.opId);
    });
  }

  function discard() {
    perform(async latest => {
      const valid = visit();
      hold(latest);
      const result = await client.session.discard(latest);
      if (!valid()) return;
      hold(null);
      if (result.ok && !client.getSnapshot().active) go("Hoy");
      else if (!result.ok && result.reason !== "stale") setError("No se ha podido descartar la sesión.");
    });
  }

  const action = !row ? "Añadir ejercicio" : available ?
    `Registrar serie ${row.ordinal}${row.unit === "seconds" ? " · " + (fieldText(row, "seconds") || "—") + " s" : ""}` :
    following ? `Siguiente: ${exerciseName(following).toLocaleLowerCase("es")}` : "Terminar sesión";
  const other = !!last && last.variant !== row?.variant;
  const registered = positions.filter(p => p.done).length;
  const recover = positions.filter(p => p.state === "skipped" || p.state === "removed");
  const modalTitle = typeof layer === "object" && layer ? layer.edit.done ? "Corregir serie" : "Editar propuesta" :
    layer && ({ options: "Opciones", guide: title, discard: "¿Descartar sesión?", add: "Añadir ejercicio",
      replace: "Sustituir serie", progress: "Ajustar la propuesta", switch: "Ir a otro ejercicio" })[layer];

  return (
    <div ref={root} onClickCapture={event => {
      if (busy && (event.target as Element).closest("button:not([data-extend])")) { event.preventDefault(); event.stopPropagation(); }
    }}>
      {blocked && <div className="ms-error">
        <p>{memoryWarning}</p>
        <button type="button" onClick={() => client.refresh()}>Reintentar lectura</button>
      </div>}
      {comparing && (
        <section className="ms-stack ms-review">
          <h2 ref={comparisonTitle} tabIndex={-1}>{sameSelection ? "Otra pantalla actualizó la sesión" : "Comparar versiones"}</h2>
          {!sameSelection && row && <>
            <p>{exerciseName(row)} · Serie {row.ordinal}</p>
            <p>En esta pantalla · {comparisonText(row)}</p>
            <p>En el navegador · {selectedNow ? comparisonText(selectedNow) : "Sin esta serie"}</p>
          </>}
          <button type="button" onClick={() => {
            editor.adopt(state.active!);
            setLayer(null);
            setReview(false);
            setPractice(null);
            ready("");
            focus("[data-exercise]");
          }}>Usar la versión del navegador</button>
          {!sameSelection && canKeepEdit && <button type="button" onClick={() => {
            const latest = state.active;
            if (!latest || latest.rev !== client.getSnapshot().active?.rev || busy) return;
            const selection = typing?.selection ?? active.selection ?? { positionId: row.positionId };
            editor.adopt(latest);
            setReview(false);
            setPractice(null);
            editor.type({ adjustment: row.adjustment, selection });
            focus(selection.field ? `[data-field="${selection.field}"]` : "[data-main]");
          }}>Conservar mi ajuste de la serie {row.ordinal}</button>}
        </section>
      )}
      <div hidden={comparing}>
      {review ? <MethodReview active={active} bindBack={bindBack} busy={busy} saving={saving} retry={retry}
        onContinue={resume} onClose={close} error={layer ? "" : error} onEdit={p => show({ edit: p })}
        onDiscard={() => show("discard")} /> :
        <section className="ms-card">
          <div className="ms-top">
            <button type="button" data-navigate onClick={() => proceed([], () => go("Hoy"))}>Volver a Hoy</button>
            {positions.length > 0 && <button type="button" onClick={() => show("switch")}>Ejercicios</button>}
          </div>
          <h2 tabIndex={-1} data-exercise>{title}</h2>
          {row && <>
            <p className="ms-count">Serie {row.ordinal} de {positions.length}
              {row.kind === "warmup" ? " · Aproximación" : row.origin === "extra" ? " · Extra" : ""}
              {" · "}{registered} {registered === 1 ? "hecha" : "hechas"}</p>
            <ol className="ms-strip" aria-label="Series del ejercicio">
              {group.map(p => <li key={p.positionId}>
                <button type="button" data-position={p.positionId}
                  aria-current={p.positionId === row.positionId && available ? "step" : undefined}
                  aria-label={`Serie ${p.ordinal} · ${p.done ? "Hecha" : p.state === "skipped" ? "Omitida" :
                    p.state === "removed" ? "Quitada" : p.positionId === row.positionId ? "Actual" : "Pendiente"} · ${editText(p) || figuresText(p)}`}
                  onClick={() => p.done ? show({ edit: p }) : jump(p)}>
                  {p.done ? "✓ " : p.state === "skipped" || p.state === "removed" ? "× " : ""}{p.ordinal}
                </button>
              </li>)}
            </ol>
            <div className="ms-working">
              {practice ? <PracticePrompt row={practice}
                onShow={() => editor.present(answer(practice.positionId, "skipped"))}
                onAnswer={value => apply(value === "skipped" ? [] : [answer(practice.positionId, value)], () => {
                    setPractice(null);
                    ready(value === "skipped" ? "Pregunta omitida" : "Respuesta guardada");
                    focus("[data-main]");
                  }, "La serie está registrada. No se pudo guardar tu respuesta.")} /> :
                available ? <MethodFields row={row} rir={showRir} busy={busy} error={problem}
                onChange={(adjustment, selection) => {
                  if (adjustment !== row.adjustment) {
                    setProblem(null);
                    setNotice("");
                  }
                  editor.type({ adjustment, selection });
                }} /> :
                row.done ? <fieldset disabled aria-label={`Serie ${row.ordinal} hecha`}>
                  <MethodFields row={{ ...row, proposal: row.done, adjustment: { rir: numberText(row.done.rir) } }}
                    rir={showRir} busy onChange={() => {}} />
                </fieldset> : <p>Sin series pendientes en este ejercicio</p>}
            </div>
            <button type="button" className="ms-technique" onClick={() => show("guide")}>Técnica y músculos</button>
          </>}
          {!row && <p>Elige tu primer ejercicio para preparar una serie.</p>}
          <div className="ms-dock">
            <p className={error ? "ms-error" : "ms-note"} role="status">{layer ? "" : error || notice}</p>
            {!blocked && editor.volatile && error !== memoryWarning && <p className="ms-error">{memoryWarning}</p>}
            <button type="button" className="ms-primary" data-main data-intent={`${row?.positionId}:${action}`} aria-disabled={busy} onClick={register}>
              {busy ? "Guardando cambios" : action}
            </button>
            <MethodRest key={last?.done?.completedAt} draft={draft} last={last} open={open} other={other} onUndo={undo}
              onExtend={() => apply([{ type: "extendRest" }], () => ready("Descanso ampliado"))}
              onFinish={() => setNotice("Descanso terminado")} />
            <button type="button" className="ms-options" onClick={() => show("options")}>Opciones</button>
          </div>
          {recover.map(p => <button type="button" key={p.positionId} data-position={p.positionId} data-recover
            onClick={() => jump(p)}>Recuperar serie {p.ordinal} · {exerciseName(p)} · {p.state === "skipped" ? "Omitida" : "Quitada"}</button>)}
        </section>}
      </div>
      {layer && modalTitle && <Sheet key={modalTitle} title={modalTitle} bindBack={bindBack}
        focusCancel={layer === "discard"} onClose={dismiss} busy={busy}
        error={conflict && error === conflictWarning ? "" : error || notice}>
        {layer === "discard" && <>
          <p>Se perderán las series y los ajustes de esta sesión.</p>
          <button type="button" className="ms-danger" data-intent="discard" onClick={discard}>Descartar sesión</button>
        </>}
        {layer === "guide" && <MethodGuide row={row} />}
        {layer === "switch" && positions.map(p =>
          <button type="button" key={p.positionId} onClick={() => p.done ? show({ edit: p }) : jump(p)}>
            {exerciseName(p)} · Serie {p.ordinal} · {p.done ? "Hecha" : p.state === "skipped" || p.state === "removed" ?
              "Recuperar" : editText(p) || figuresText(p)}
          </button>)}
        {layer === "progress" && previous && <Progression row={row} previous={previous} onSave={proposal =>
          apply([{ type: "propose", id: row.positionId, proposal }], () => ready("Propuesta actualizada"))} />}
        {(layer === "add" || layer === "replace") && <SlotEditor draft={draft} busy={busy} profile={profile}
          replace={layer === "replace" ? chosen : undefined} onSave={slot => {
            const { variant, target, unit, loadMode } = slot;
            proceed([layer === "replace" ? { type: "substitute", id: row.positionId, replacement: { variant, unit, loadMode, target } }
              : { type: "add", slot }], () => { ready(""); focus("[data-exercise]"); });
          }} />}
        {typeof layer === "object" && <EditFigures row={layer.edit} advanced={advanced} busy={busy} observed={conflict}
          onKeep={() => {
            if (!state.active || state.active.rev !== client.getSnapshot().active?.rev) return;
            editor.adopt(state.active);
            if (review) setReview(false);
            ready("Se conservan los valores del navegador");
          }}
          onSave={(proposal, adjustment) => {
            const id = layer.edit.positionId;
            if (!Object.keys(adjustment).length) return dismiss();
            if (changed && state.active && observed && !editor.volatile && (conflict || !review)) {
              if (state.active.rev !== client.getSnapshot().active?.rev) return;
              editor.adopt(state.active);
              if (review) setReview(false);
            }
            apply([layer.edit.done ? { type: "correct", id, adjustment, rirVisible: advanced || layer.edit.done.rir !== null }
              : { type: "propose", id, proposal }], () => {
              ready(`Serie ${layer.edit.ordinal} actualizada`);
              setRetry(false);
            });
          }} />}
        {layer === "options" && <>
          {(draft.rest || open) && <button type="button" onClick={() =>
            apply([{ type: "finishRest" }], () => ready("Descanso terminado"))}>Terminar descanso</button>}
          {row?.target && <button type="button" onClick={() => {
            if (group.length >= LIVE_LIMITS.setsPerExerciseMax) return setError("Has llegado al máximo de 20 series");
            const slot = { slotId: crypto.randomUUID(), variant: row.variant, kind: row.kind, unit: row.unit,
              ordinal: positions.length + 1, loadMode: row.loadMode, target: { ...row.target!, ...row.proposal } };
            if (!withinLimits([...positions, slot])) return setError("Has llegado al máximo de 15 ejercicios");
            proceed([{ type: "add", slot }], () => { ready("Serie añadida"); focus("[data-main]"); });
          }}>Añadir otra serie</button>}
          <button type="button" onClick={() => show("add")}>Añadir ejercicio</button>
          {available && <>
            {canAdapt && <button type="button" onClick={() => show("progress")}>Ajustar la propuesta</button>}
            <button type="button" onClick={() => changeState("postpone")}>Posponer serie {row.ordinal}</button>
            {row.adjustment ? <button type="button" onClick={() =>
              apply([{ type: "adjust", id: row.positionId, adjustment: null }], () => ready("Ajustes retirados"))}>
              Descartar ajustes de la serie {row.ordinal}</button> :
              <button type="button" onClick={() => show("replace")}>Sustituir serie {row.ordinal}</button>}
            <button type="button" onClick={() => changeState("skipped")}>Omitir serie {row.ordinal}</button>
            <button type="button" onClick={() => changeState("removed")}>Quitar serie {row.ordinal}</button>
          </>}
          {row && <PreviousMark row={row} />}
          <button type="button" className="ms-primary" data-intent="review" onClick={startReview}>Terminar sesión</button>
          <button type="button" className="ms-danger" onClick={() => show("discard")}>Descartar sesión</button>
        </>}
      </Sheet>}
    </div>
  );
}
