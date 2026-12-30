"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FocusEvent, KeyboardEvent, MouseEvent, PointerEvent } from "react";
import { useMethod } from "@/components/navigation/MethodContext";
import { useGestureLayout } from "@/components/use-gesture-layout";
import type { ActiveSession, Close, Edit } from "@/lib/method-client/types";
import type { MethodProfile, SessionPosition } from "@/lib/method/contracts";
import { nextAction } from "@/lib/method/session";
import { LIVE_LIMITS } from "@/lib/live-session";
import { withinLimits } from "@/lib/method/validation";
import { EditFigures, Progression, SlotEditor } from "./MethodEditors";
import { MethodFields, Sheet } from "./MethodFields";
import { MethodGuide, PreviousMark } from "./MethodGuide";
import { MethodPending } from "./MethodPending";
import { answer, PracticeLayout, PracticePrompt, usePractice } from "./MethodPractice";
import { MethodRecovery, restored, risk } from "./MethodRecovery";
import { denied, editGeneration, readableCopy, same } from "./session-edit";
import { MethodRest } from "./MethodRest";
import { MethodReview } from "./MethodReview";
import { useUndoGuard, type ReturnFromUndo } from "./use-undo-guard";
import {
  closureDestination, comparisonText, editText, exerciseName, fieldText, figuresText, lastRegistered, numberText, positionLabel,
  progressText, showEffort, validateFields,
  type Back, type Destination, type Field,
} from "./method-session";
import { conflictWarning, useMethodDraft, useVisit } from "./use-method-draft";

type Props = Destination & { pendingOpId: string | null; bindBack?: Back };
type Panel = "options" | "guide" | "discard" | "add" | "replace" | "progress" | "switch";
type Layer = Panel | { edit: SessionPosition };
const select = (p: SessionPosition): Edit => ({ type: "select", selection: { positionId: p.positionId } });
const lossMessage = "No se ha podido guardar en este navegador. Tu sesión sigue abierta";

const repeatMs = 600;
const repeatRadius = 24;
type Contact = { button: Element | null; action: string; x: number; y: number; id: number; ignore: boolean };
type Opening = {
  root: Element;
  sheet: Element | null;
  contact: boolean;
  tab: Element | null;
  selected: Element | null;
  keyTarget: Element | null;
};
type Intent = { time: number; x: number; y: number; opening?: Opening };

function confirmation(last: Intent | null, target: EventTarget) {
  const opened = last?.opening;
  return opened?.sheet?.matches("dialog[open]") && opened.sheet.contains(target as Node) &&
    opened.root.contains(opened.sheet) ? opened : null;
}

function useGestures() {
  const started = useRef<Contact | null>(null);
  const last = useRef<Intent | null>(null);
  const held = useRef(new Set<string>());
  const intent = (target: EventTarget) => (target as HTMLElement).closest("button")?.dataset.intent ?? "";
  return {
    onPointerDownCapture(event: PointerEvent) {
      const button = (event.target as Element).closest("button");
      const previous = last.current;
      const opened = confirmation(previous, event.target);
      const { clientX: x, clientY: y } = event;
      // Decide al apoyar, aunque el clic se entregue después del plazo.
      const ignore = !!(opened && previous && performance.now() - previous.time < repeatMs &&
        Math.hypot(previous.x - x, previous.y - y) <= repeatRadius);
      if (opened) {
        opened.contact = true;
        opened.keyTarget = opened.tab = null;
      }
      started.current = { button, action: button?.ariaDisabled === "true" ? "blocked" : intent(event.target),
        x, y, id: event.pointerId, ignore };
      if (ignore) event.preventDefault();
    },
    onPointerCancelCapture(event: PointerEvent) {
      if (started.current?.id === event.pointerId && last.current?.opening) started.current = null;
    },
    onMouseDown(event: MouseEvent) {
      // El mousedown de compatibilidad táctil llega antes del clic y puede trasladar el foco.
      if (started.current?.ignore && confirmation(last.current, event.target)) event.preventDefault();
    },
    onFocusCapture(event: FocusEvent) {
      const opened = last.current?.opening;
      const target = event.target as Element;
      if (!opened) return;
      if (!opened.sheet && opened.root.contains(target) && target.matches("[data-conserve]")) {
        opened.sheet = target.closest("dialog[open]");
      }
      opened.selected = opened.tab && opened.tab === event.relatedTarget && opened.tab !== target &&
        opened.sheet?.contains(target) ? target : null;
      opened.tab = opened.keyTarget = null;
    },
    onKeyDownCapture(event: KeyboardEvent) {
      const target = event.target as Element;
      const previous = last.current;
      const opened = confirmation(previous, target);
      if (opened) {
        opened.tab = event.key === "Tab" && event.isTrusted && !event.defaultPrevented && !event.repeat ? target : null;
      }
      if (event.key !== "Enter" && event.key !== " ") return;
      if (event.repeat) {
        event.preventDefault();
        return;
      }
      if (!target.closest("[data-appointment]")) return;
      const heldBefore = held.current.size > 0;
      held.current.add(event.key);
      if (!opened || !previous) return;
      if (heldBefore || event.defaultPrevented || !event.isTrusted ||
        (performance.now() - previous.time < repeatMs && opened.selected !== target)) {
        event.preventDefault();
      } else {
        opened.keyTarget = target;
      }
    },
    onKeyUpCapture(event: KeyboardEvent) {
      held.current.delete(event.key);
      const opened = confirmation(last.current, event.target);
      if (!opened) return;
      if (event.key === "Tab") opened.tab = null;
      // Espacio activa al soltar. Una tecla iniciada en la pantalla anterior no puede confirmar.
      if (event.key === " " && opened.keyTarget !== event.target) event.preventDefault();
      if (event.key === "Enter" || event.defaultPrevented) opened.keyTarget = null;
    },
    onClickCapture(event: MouseEvent) {
      const current = intent(event.target);
      const pointer = event.detail > 0;
      const previous = last.current;
      const now = performance.now();
      const button = (event.target as Element).closest("button");
      const press = started.current;
      const different = pointer && press !== null && (press.action !== current || press.button !== button);
      started.current = null;
      const opened = confirmation(previous, event.target);
      const recent = previous && now - previous.time < repeatMs;
      let bounced = recent &&
        (!!current || (pointer &&
          Math.hypot(previous.x - event.clientX, previous.y - event.clientY) <= repeatRadius));
      if (opened) {
        // Solo la primera decisión de esta apertura. La ayuda técnica puede activar
        // directamente el otro botón sin que el navegador le haya dado foco.
        const native = event.nativeEvent;
        if (pointer) {
          bounced = !press || press.ignore || !event.isTrusted || ("pointerId" in native && native.pointerId !== press.id);
        } else if (recent) {
          const independent = !press && !opened.contact && !held.current.size && current === "resolve" &&
            native.detail === 0 && !native.clientX && !native.clientY && "pointerId" in native && native.pointerId === -1 &&
            "pointerType" in native && native.pointerType === "";
          const typed = event.isTrusted && button && opened.keyTarget === button && opened.selected === button;
          bounced = !typed && !independent;
        }
      }
      if (different || bounced) {
        event.preventDefault();
        event.stopPropagation();
      } else if (current && !(event.target as Element).closest("[data-requires-write][aria-disabled=true]")) {
        // Intro también genera un clic en Registrar inactivo. No consume el siguiente intento.
        const root = (current === "account" || current === "free") && button?.closest("[data-appointment]");
        last.current = root ? {
          time: now, x: press?.x ?? event.clientX, y: press?.y ?? event.clientY,
          opening: { root, sheet: null, contact: pointer || !!press, tab: null, selected: null, keyTarget: null },
        } : { time: now, x: event.clientX, y: event.clientY };
      }
    },
  };
}

export function MethodSession(props: Props) {
  const { client, state, view } = useMethod();
  if (!client.current() || view !== "Sesión" || state.status === "loading") return null;
  if (denied(state) || (!state.readable && (!state.active || props.pendingOpId !== null))) return null;
  return <SessionVisit {...props} />;
}

function SessionVisit({ pendingOpId, bindBack, onPending, onSummary }: Props) {
  const { client, state, go } = useMethod();
  const { onFocusCapture, onKeyUpCapture, onMouseDown, onPointerCancelCapture, ...session } = useGestures();
  const { gestures, beginUndo } = useUndoGuard(session);
  // P4 publica la separación antes de resolver close. Mantener el botón y la visita hasta su respuesta.
  const [closing, setClosing] = useState<ActiveSession | null>(null);
  const active = state.active ?? closing;
  return (
    <div className="ms-session" {...gestures} onFocusCapture={onFocusCapture}
      onKeyUpCapture={onKeyUpCapture} onMouseDown={onMouseDown} onPointerCancelCapture={onPointerCancelCapture}>
      {pendingOpId !== null ? <MethodPending key={pendingOpId} opId={pendingOpId} bindBack={bindBack} onSummary={onSummary} /> :
        active ? <Active key={`${active.draft.start.sessionId}:${editGeneration(client)}`} initial={active} bindBack={bindBack}
        onPending={onPending} onSummary={onSummary} hold={setClosing} beginUndo={beginUndo} /> :
        <button type="button" onClick={() => go("Hoy")}>Volver a Hoy</button>}
    </div>
  );
}

function PositionOption({ text, exercise, onClick }: { text: string; exercise: string; onClick: () => void }) {
  return <button type="button" aria-label={`${text} · ${exercise}`} onClick={onClick}>{text}</button>;
}

function Active({ initial, bindBack, hold, onPending, onSummary, beginUndo }: Destination & {
  initial: ActiveSession; bindBack?: Back; hold: (value: ActiveSession | null) => void;
  beginUndo: () => ReturnFromUndo;
}) {
  const { client, state, go, target } = useMethod();
  const editor = useMethodDraft(client, initial);
  const { held, onPointerDownCapture } = useGestureLayout();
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
  const selectedId = typing?.selection.positionId ?? active.selection?.positionId;
  const chosen = positions.find(p => p.positionId === selectedId) ?? positions[0];
  const missingPosition = typing && chosen?.positionId !== selectedId;
  const row = chosen && typing?.selection.positionId === chosen.positionId
    ? { ...chosen, ...(editor.conflicting && editor.resumed?.origin), adjustment: typing.adjustment } : chosen;
  const available = row?.state === "pending";
  const next = row && nextAction(draft, row.positionId);
  const following = positions.find(p => p.positionId === next?.positionId);
  const last = positions.find(p => p.positionId === active.openRestAfter) ?? lastRegistered(draft);
  const advanced = profile ? profile.level === "advanced" : row?.target?.rir != null;
  const showRir = !!row && showEffort(row, advanced);
  const open = !!last && active.openRestAfter === last.positionId;
  const group = positions.filter(p => p.variant === row?.variant).sort((a, b) => a.ordinal - b.ordinal);
  const practiceSpace = state.preferences.practice && state.preferences.challenges &&
    (positions.find(p => p.perceived) ?? group.find(p => p.kind === "work"));
  const previous = group.filter(p => !!p.done).sort((a, b) => b.done!.completedAt.localeCompare(a.done!.completedAt))[0];
  const canAdapt = available && advanced && !row.adjustment && previous?.done?.rirSource === "visible" &&
    row.kind === "work" && row.unit === "reps";
  const copy = readableCopy(state);
  const changed = !busy && !editor.marking && !editor.checking && (!typing || editor.volatile) && copy &&
    (editor.conflicting || !same(copy, active));
  const editing = layer && typeof layer === "object" ? layer.edit : null;
  const observed = changed && editing ? state.active?.draft.positions.find(p => p.positionId === editing.positionId) : undefined;
  const conflict = observed && JSON.stringify(observed) !== JSON.stringify(editing) ? observed : undefined;
  const selectedNow = state.active?.draft.positions.find(p => p.positionId === chosen?.positionId);
  const canKeepEdit = !missingPosition && row?.adjustment && selectedNow?.state === "pending" && row.variant === selectedNow.variant &&
    row.unit === selectedNow.unit && row.loadMode === selectedNow.loadMode;
  const sameSelection = !missingPosition && same(active.selection, state.active?.selection) && same(row, selectedNow);
  const comparing = !!(!layer && (changed || error === conflictWarning) && copy);
  const comparisonTitle = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (comparing) comparisonTitle.current?.focus();
  }, [comparing]);
  const blocked = !state.writable;
  const cannotSave = blocked || editor.volatile;
  const mainDisabled = busy || cannotSave || held;
  const title = row ? exerciseName(row) : "Sesión libre";

  useEffect(() => {
    let current = true;
    void client.records?.profile().then(result => {
      if (current && client.current() && result.ok) setProfile(result.value.data);
    });
    return () => { current = false; };
  }, [client]);

  const recovered = useRef(target === "libre-recuperada");
  const restore = useRef(editor.conflicting ? null : editor.resumed?.input.selection ?? initial.selection);
  useLayoutEffect(() => {
    if (recovered.current) {
      recovered.current = false;
      restore.current = null;
      root.current?.querySelector<HTMLElement>("[data-exercise]")?.focus();
      return;
    }
    const selection = restore.current;
    if (!selection?.field) return;
    const frame = requestAnimationFrame(() => {
      restore.current = null;
      const field = root.current?.querySelector<HTMLInputElement>(`[data-field="${selection.field}"]`);
      if (client.current() && field && (document.activeElement === document.body ||
        document.activeElement?.matches("[data-view-title]"))) {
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
    if (changed && state.active && sameSelection && !review && !editor.volatile) editor.adopt(state.active);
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
    setNotice("");
    if (to) return jump(to);
    setReview(false);
    focus("[data-main]");
  }
  function register() {
    if (mainDisabled) return;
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
      ready(`${positionLabel(draft, row)} registrada`);
      setPractice(practiceAfter(updated, id) ?? null);
    }, `${positionLabel(draft, row)} sin guardar. Tus valores siguen aquí`);
  }

  const undone = useRef<{ move: ReturnFromUndo; selector: string } | null>(null);
  useLayoutEffect(() => {
    const result = undone.current;
    if (!result) return;
    undone.current = null;
    const target = root.current?.querySelector<HTMLElement>(result.selector);
    if (target && client.current()) result.move(target);
  }, [active, client]);

  function undo() {
    if (!last || mainDisabled) return;
    const adjusted = row && row.positionId !== last.positionId && row.adjustment;
    const move = beginUndo();
    apply([{ type: "undo", id: last.positionId }], () => {
      undone.current = { move, selector: last.variant === row?.variant ? "[data-main]" : "[data-exercise]" };
      setPractice(null);
      ready(`${positionLabel(draft, last)} deshecha` + (adjusted ? `. Tu ajuste de la ${positionLabel(draft, row, true)} se conserva` : ""));
    });
  }

  function changeState(action: "skipped" | "removed" | "postpone") {
    const id = row.positionId;
    const to = positions.find(p => p.state === "pending" && p.positionId !== id &&
      (action === "postpone" ? p.variant !== row.variant : p.variant === row.variant)) ??
      positions.find(p => p.state === "pending" && p.positionId !== id);
    const change: Edit = action === "postpone" ? { type: action, id } : { type: "state", id, state: action };
    proceed(to ? [change, select(to)] : [change], () => {
      ready(`${positionLabel(draft, row)} ${action === "postpone" ? "pospuesta" : action === "removed" ? "quitada" : "omitida"}`);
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

  const registration = (p: SessionPosition) => `Registrar ${positionLabel(draft, p, true)}` +
    (p.unit === "seconds" ? ` · ${fieldText(p, "seconds") || "—"} s` : "");
  const nextExercise = (p: SessionPosition) => `Siguiente: ${exerciseName(p).toLocaleLowerCase("es")}`;
  const action = !row ? "Añadir ejercicio" : available ? registration(row) :
    following ? nextExercise(following) : "Terminar sesión";
  // Solo para dimensionar el botón. El destino efectivo siempre lo decide nextAction.
  const upcoming = positions.find(p => p.state === "pending" && p.variant !== row?.variant);
  const longest = group.map(registration).reduce((a, b) => a.length > b.length ? a : b, "");
  const other = !!last && last.variant !== row?.variant;
  const recover = positions.filter(p => p.state === "skipped" || p.state === "removed");
  const selectedLabel = row && positionLabel(draft, row, true);
  const actionName = available ? `${action} · ${title}` :
    following ? `${action} · ${positionLabel(draft, following)}` : action;
  const modalTitle = typeof layer === "object" && layer ?
    `${layer.edit.done ? "Corregir" : "Editar propuesta de la"} ${positionLabel(draft, layer.edit, true)}` :
    layer && ({ options: "Opciones", guide: title, discard: "¿Descartar sesión?", add: "Añadir ejercicio",
      replace: "Sustituir serie", progress: "Ajustar la propuesta", switch: "Ir a otro ejercicio" })[layer];

  // En un bloqueo transitorio se conserva la visita sin publicar datos ni controles.
  if (!state.readable || state.status !== "ready" || state.failure) return null;

  // El clic táctil puede llegar después de pointerup. Conservamos el aviso y el destino
  // hasta ese clic sin prolongar permisos ni cambiar la copia.
  const recovery = <MethodRecovery paused={blocked || held} dirty={editor.volatile} failed={editor.failed}
    recovered={!layer && notice === restored && !error}
    verified={!typing && same(copy, active)} checking={editor.checking || (held && !blocked)} stillPaused={editor.stillPaused}
    resumedPause={!!editor.resumed?.paused} recover={editor.recover}
    onRecovered={() => { if (!layer && client.current()) setNotice(restored); }}
    returnFocus={() => {
      if (layer || !client.current() || !same(readableCopy(client.getSnapshot()), active)) return;
      root.current?.querySelector<HTMLElement>(review ? ".ms-review > h2" : "[data-exercise]")?.focus();
    }} />;

  return (
    <div ref={root} onPointerDownCapture={blocked ? onPointerDownCapture : undefined} onClickCapture={event => {
      if (busy && (event.target as Element).closest("button:not([data-extend])")) { event.preventDefault(); event.stopPropagation(); }
    }}>
      {comparing && (
        <section className="ms-stack ms-review">
          <h2 ref={comparisonTitle} tabIndex={-1}>{sameSelection ? "Otra pantalla actualizó la sesión" : "Comparar versiones"}</h2>
          {editor.volatile && <p className="ms-error">{risk}</p>}
          {missingPosition && <p>La posición editada ya no está disponible en esta sesión.</p>}
          {!missingPosition && !sameSelection && row && <>
            <p>{exerciseName(row)} · {positionLabel(draft, row)}</p>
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
            editor.adopt(latest, { adjustment: row.adjustment, selection });
            setReview(false);
            setPractice(null);
            focus(selection.field ? `[data-field="${selection.field}"]` : "[data-main]");
          }}>Conservar mi ajuste de la {positionLabel(draft, row, true)}</button>}
        </section>
      )}
      <div hidden={comparing}>
      {review ? <><MethodReview active={active} bindBack={bindBack} busy={busy} saving={saving} retry={retry}
        onContinue={resume} onClose={close} error={layer ? "" : error} notice={layer || notice === restored ? "" : notice} onEdit={p => show({ edit: p })}
        onDiscard={() => show("discard")} />{recovery}</> :
        <section className="ms-card">
          <div className="ms-top">
            <button type="button" data-navigate onClick={() => cannotSave ? go("Hoy") : proceed([], () => go("Hoy"))}>Volver a Hoy</button>
            {positions.length > 0 && <button type="button" onClick={() => show("switch")}>Ejercicios</button>}
          </div>
          <h2 tabIndex={-1} data-exercise>{title}</h2>
          {row && <>
            <p className="ms-count">{progressText(draft, row)}</p>
            <ol className="ms-strip" aria-label="Series del ejercicio">
              {group.map(p => <li key={p.positionId}>
                <button type="button" data-position={p.positionId}
                  aria-current={p.positionId === row.positionId && available ? "step" : undefined}
                  aria-label={`${positionLabel(draft, p)} · ${exerciseName(p)} · ${p.done ? "Hecha" : p.state === "skipped" ? "Omitida" :
                    p.state === "removed" ? "Quitada" : p.positionId === row.positionId ? "Actual" : "Pendiente"} · ${comparisonText(p)}`}
                  onClick={() => p.done ? show({ edit: p }) : jump(p)}>
                  <span>{p.done ? "✓" : p.state === "skipped" || p.state === "removed" ? "×" : ""}</span>
                  {positionLabel(draft, p)}
                </button>
              </li>)}
            </ol>
            <div className="ms-working">
              {practice ? <PracticePrompt row={practice} label={positionLabel(draft, practice)}
                onShow={() => editor.present(answer(practice.positionId, "skipped"))}
                onAnswer={value => apply(value === "skipped" ? [] : [answer(practice.positionId, value)], () => {
                    setPractice(null);
                    ready(value === "skipped" ? "Pregunta omitida" : "Respuesta guardada");
                    focus("[data-main]");
                  }, "La serie está registrada. No se pudo guardar tu respuesta.")} /> :
                practiceSpace && practiceSpace.variant === row.variant &&
                  <PracticeLayout row={practiceSpace} label={positionLabel(draft, practiceSpace)} />}
              {available ? <MethodFields row={row} rir={showRir} busy={busy} error={problem}
                selection={typing?.selection ?? active.selection}
                onChange={(adjustment, selection, cleared) => {
                  if (adjustment !== row.adjustment) {
                    setProblem(null);
                    setNotice(cleared ? "RIR sin dato" : "");
                  }
                  editor.type({ adjustment, selection }, adjustment === row.adjustment);
                }} /> :
                row.done ? <fieldset disabled aria-label={`${positionLabel(draft, row)} hecha`}>
                  <MethodFields row={{ ...row, proposal: row.done, adjustment: { rir: numberText(row.done.rir) } }}
                    rir={showRir} busy onChange={() => {}} />
                </fieldset> : <p>Sin series pendientes en este ejercicio</p>}
            </div>
            <button type="button" className="ms-technique" onClick={() => show("guide")}>Técnica y músculos</button>
          </>}
          {!row && <p>Elige tu primer ejercicio para preparar una serie.</p>}
          <div className="ms-dock">
            <p className={error ? "ms-error" : "ms-note"} role="status">{layer ? "" : error || (notice === restored ? "" : notice)}</p>
            <button type="button" className="ms-primary" data-main aria-disabled={mainDisabled}
              data-requires-write={available || undefined}
              onMouseDown={event => { if (available && (blocked || held)) event.preventDefault(); }}
              data-intent={!row ? "add" : available ? `register:${row.positionId}` : following ? `next:${following.positionId}` : "review"}
              data-register-size={longest} data-next-size={upcoming && nextExercise(upcoming)}
              aria-label={busy ? "Guardando cambios" : actionName} onClick={register}>
              <span>{busy ? "Guardando cambios" : action}</span>
            </button>
            {!available && following && <p className="ms-next">{positionLabel(draft, following)}</p>}
            <MethodRest key={last?.done?.completedAt} draft={draft} last={last} open={open} other={other}
              onUndo={undo} undoDisabled={mainDisabled}
              onExtend={() => apply([{ type: "extendRest" }], () => ready("Descanso ampliado"))}
              onFinish={() => setNotice("Descanso terminado")} />
            {recovery}
            <button type="button" className="ms-options" onClick={() => show("options")}>Opciones</button>
          </div>
          {recover.map(p => <button type="button" key={p.positionId} data-position={p.positionId} data-recover
            onClick={() => jump(p)}>Recuperar {positionLabel(draft, p, true)} · {exerciseName(p)} · {p.state === "skipped" ? "Omitida" : "Quitada"}</button>)}
        </section>}
      </div>
      {layer && modalTitle && <Sheet key={modalTitle} title={modalTitle} bindBack={bindBack}
        focusCancel={layer === "discard"} onClose={dismiss} busy={busy}
        error={conflict && error === conflictWarning ? "" : error} notice={notice}>
        {layer === "discard" && <>
          <p>Se perderán las series y los ajustes de esta sesión.</p>
          <button type="button" className="ms-danger" data-intent="discard" onClick={discard}>Descartar sesión</button>
        </>}
        {layer === "guide" && <MethodGuide row={row} />}
        {layer === "switch" && positions.map(p =>
          <button type="button" key={p.positionId} onClick={() => p.done ? show({ edit: p }) : jump(p)}>
            {exerciseName(p)} · {positionLabel(draft, p)} · {p.done ? "Hecha" : p.state === "skipped" || p.state === "removed" ?
              "Recuperar" : editText(p) || figuresText(p)}
          </button>)}
        {layer === "progress" && previous && <Progression draft={draft} row={row} previous={previous} onSave={proposal =>
          apply([{ type: "propose", id: row.positionId, proposal }], () => ready("Propuesta actualizada"))} />}
        {(layer === "add" || layer === "replace") && <SlotEditor draft={draft} busy={busy} profile={profile}
          replace={layer === "replace" ? chosen : undefined} onSave={slot => {
            const { variant, target, unit, loadMode } = slot;
            proceed([layer === "replace" ? { type: "substitute", id: row.positionId, replacement: { variant, unit, loadMode, target } }
              : { type: "add", slot }], () => { ready(""); focus("[data-exercise]"); });
          }} />}
        {typeof layer === "object" && <EditFigures row={layer.edit} label={positionLabel(draft, layer.edit)}
          advanced={advanced} busy={busy} observed={conflict} onNotice={setNotice}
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
            apply([layer.edit.done ? { type: "correct", id, adjustment, rirVisible: showEffort(layer.edit, advanced) }
              : { type: "propose", id, proposal }], () => {
              ready(`${positionLabel(draft, layer.edit)} ${layer.edit.done ? "corregida" : "actualizada"}`);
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
            proceed([{ type: "add", slot }], updated => {
              const rows = updated.draft.positions;
              const added = rows.find(p => p.positionId === slot.slotId);
              ready(added ? `${positionLabel(updated.draft, added)} añadida` : "");
              focus("[data-main]");
            });
          }}>Añadir otra serie</button>}
          <button type="button" onClick={() => show("add")}>Añadir ejercicio</button>
          {available && <>
            {canAdapt && <button type="button" onClick={() => show("progress")}>Ajustar la propuesta</button>}
            <PositionOption exercise={title} text={`Posponer ${selectedLabel}`} onClick={() => changeState("postpone")} />
            {row.adjustment ? <PositionOption exercise={title} text={`Descartar ajustes de la ${selectedLabel}`} onClick={() =>
              apply([{ type: "adjust", id: row.positionId, adjustment: null }], () => ready("Ajustes retirados"))} /> :
              <PositionOption exercise={title} text={`Sustituir ${selectedLabel}`} onClick={() => show("replace")} />}
            <PositionOption exercise={title} text={`Omitir ${selectedLabel}`} onClick={() => changeState("skipped")} />
            <PositionOption exercise={title} text={`Quitar ${selectedLabel}`} onClick={() => changeState("removed")} />
          </>}
          {row && <PreviousMark row={row} />}
          <button type="button" className="ms-primary" data-intent="review" onClick={startReview}>Terminar sesión</button>
          <button type="button" className="ms-danger" onClick={() => show("discard")}>Descartar sesión</button>
        </>}
      </Sheet>}
    </div>
  );
}
