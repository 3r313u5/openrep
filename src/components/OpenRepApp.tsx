"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { CircleUserRound, Dumbbell, Sparkles, TriangleAlert, Wrench } from "lucide-react";

import { exerciseLogFromSessions } from "@/lib/live-session";
import { exerciseById, type ExerciseId } from "@/lib/training-exercises";
import {
  MUSCLES,
  addExerciseSets,
  applySession,
  demoWeek,
  emptyWeek,
  formatReading,
  formatSets,
  monday,
  muscleAccounts,
  replaceExercise,
  setExerciseSets,
  volumeFor,
  volumeSummary,
  weekRangeLabel,
} from "@/lib/training-model";
import type {
  GoalEntry,
  GoalId,
  MuscleId,
  Reading,
  SessionPlan,
  VolumeMode,
  WeekData,
} from "@/lib/training-model";
import { AccountPanel, type AuthMode } from "./AccountPanel";
import { BalancePanel } from "./BalancePanel";
import { BodyMap } from "./BodyMap";
import { DevPanel } from "./DevPanel";
import { ExercisePanel } from "./ExercisePanel";
import { PORTFOLIO_URL } from "./Header";
import { LiveSession } from "./LiveSession";
import { useSessionTaps } from "./live/session-tap";
import { purgeSessionEdit } from "./live/use-method-draft";
import { purgePlanEdit } from "./method/plan-edit";
import { useGestureScope } from "./use-gesture-layout";
import type { LiveSessionState } from "./live/types";
import { MuscleInspector } from "./MuscleInspector";
import { Modal } from "./Modal";
import { QuickSession, hasPendingQuick } from "./QuickSession";
import { StrengthCalculator } from "./StrengthCalculator";
import { SummaryStats } from "./SummaryStats";
import { TechPanel } from "./TechPanel";
import { WeekBar } from "./WeekBar";
import { WeeklyNotes } from "./navigation/WeeklyNotes";
import { Welcome } from "./Welcome";
import { SessionHistory } from "./live/SessionHistory";
import { exclusive } from "@/lib/training-store";
import { readDraft } from "@/lib/live-draft";
import { MethodHome } from "./method/MethodHome";
import { MethodPlan } from "./method/MethodPlan";
import { MethodProfileView } from "./profile/MethodProfileView";
import { ThemeToggle, useThemeSync } from "./ThemeToggle";
import { closureDetail, recoveredSession, sessionMode, sessionSource } from "./navigation/destination";
import { accountWeek, inspectLegacy } from "./navigation/account-history";
import { SessionRecovery, SessionVisit } from "./navigation/SessionVisit";
import { useNavigation, type View } from "./navigation/useNavigation";
import { MethodContext } from "./navigation/MethodContext";
import { workspace } from "./navigation/workspace";
import { isCurrent, useSession, type Session } from "./use-session";

const DEMO_WEEK = demoWeek();
const EMPTY_WEEK = emptyWeek();
const GOAL_FIELD_LABEL = { current: "actual", target: "meta" } as const;
const CHECK_MESSAGES = {
  initial: "",
  voiding: "Anulación en curso…",
  found: "La sesión aparece en el historial. Conservamos la copia hasta comprobar el cierre.",
  unknown: "Seguimos sin poder confirmarlo. Tus series siguen aquí",
  voided: "Anulación confirmada. La copia sigue en este navegador.",
  voidUnverified: "No podemos verificar el historial tras la anulación. Conservamos la copia en este navegador.",
  voidFailed: "No se pudo confirmar la anulación. Conservamos la copia en este navegador.",
};
type CheckPhase = keyof typeof CHECK_MESSAGES;

// «Semana actual» depende del reloj: en el servidor (y al hidratar) es `null`, de modo que el
// HTML prerenderizado nunca contradice al cliente. No hay nada a lo que suscribirse.
const subscribeToNothing = () => () => {};
const readCurrentWeek = () => monday();
const readServerWeek = () => null;
interface UndoStep {
  weekKey: string;
  week: WeekData;
  label: string;
}

export function OpenRepApp({ version }: { version: string }) {
  useThemeSync();
  const access = useSession();
  if (access.status !== "account" && access.status !== "guest") return <Welcome key={access.generation} access={access} />;
  return <Workspace key={access.generation} version={version} session={access} />;
}

function Workspace({ version, session }: { version: string; session: Session }) {
  const { user } = session;
  const [{ store, scope, controller, actions, method, planExit, volatile }] = useState(() => workspace(session));
  useLayoutEffect(() => planExit.observe(window), [planExit]);
  const sessionTaps = useSessionTaps();
  const { leave, revokeWrite, onPointerDownCapture, onKeyDownCapture, onKeyUpCapture } = useGestureScope();
  const subscribeMethod = useCallback((listener: () => void) => {
    // Una revocación y la siguiente lectura pueden agruparse en un solo render, incluso en Hoy.
    const unsubscribe = method.subscribe(() => {
      const snapshot = method.getSnapshot();
      if (!snapshot.writable) revokeWrite();
      purgeSessionEdit(method, snapshot);
      purgePlanEdit(method, snapshot);
      listener();
    });
    return () => {
      unsubscribe();
      if (!method.current()) {
        const snapshot = method.getSnapshot();
        purgeSessionEdit(method, snapshot);
        purgePlanEdit(method, snapshot);
      }
    };
  }, [method, revokeWrite]);
  const methodState = useSyncExternalStore(subscribeMethod, method.getSnapshot, method.getServerSnapshot);
  const source = sessionSource(methodState);
  const legacy = source === "local" || source === "legacy";
  // El cambio de modo revoca la cola anterior y vuelve a leer las semanas del titular.
  const subscribeNotes = useCallback((listener: () => void) => store.subscribe(listener), [store]);
  const state = useSyncExternalStore(source === "blocked" ? subscribeToNothing : legacy ? store.subscribe : subscribeNotes,
    store.getSnapshot, store.getServerSnapshot);
  const live = useSyncExternalStore(legacy ? controller.subscribe : controller.subscribeDraft,
    controller.getSnapshot, controller.getServerSnapshot);
  const adopted = methodState.previous === "adopted";
  const previous = adopted ? null : live.draft;
  const visit = useNavigation(method.current, methodState.active?.draft.start.sessionId ?? previous?.id);
  useLayoutEffect(() => leave, [leave, visit.key]);
  const { view, target, bindBack } = visit;
  const [transfer, setTransfer] = useState<{ key: string; message: string; busy: boolean }>();
  const transferring = useRef(false);
  const initialized = live.ready && methodState.status !== "loading";
  const methodAvailable = methodState.readable && methodState.status === "ready";
  const modeOfSession = sessionMode(methodState, previous?.status, live.draftUnreadable);
  const compatible = source === "legacy" && modeOfSession === "compatible";
  const needsAdoption = modeOfSession === "adopt";
  const unsafe = methodState.previous === "changed" || live.draftUnreadable;
  const legacySession = modeOfSession === "frozen" || compatible || modeOfSession === "unreadable";
  const tools = source !== "blocked" && ((view === "Plan" && (!!target && !target.startsWith("plan-") || compatible)) ||
    (view === "Perfil" && (!!target && target !== "perfil-historial" || compatible)));
  const historyOnly = target === "live-history-title" || (target === "previous-session" && !legacySession);
  const sessionView = view === "Sesión";
  const workout = sessionView && !historyOnly && modeOfSession === "method";
  // Solo la identidad y la revisión de la lectura interrumpida. Una sesión distinta se abre desde Hoy.
  const [interruption, setInterruption] = useState<{ key: string; sessionId: string; rev: number }>();
  const blockedEditor = interruption?.key === visit.key ? interruption : undefined;
  if (blockedEditor) {
    if (recoveredSession(methodState, blockedEditor.sessionId, blockedEditor.rev)) setInterruption(undefined);
    else if (methodState.active?.draft.start.sessionId === blockedEditor.sessionId && methodState.active.rev > blockedEditor.rev) {
      setInterruption({ ...blockedEditor, rev: methodState.active.rev });
    }
  } else if (source === "blocked" && sessionView && !historyOnly && !visit.detail && methodState.active) {
    setInterruption({ key: visit.key, sessionId: methodState.active.draft.start.sessionId, rev: methodState.active.rev });
  } else if (interruption) setInterruption(undefined);
  const directProfile = view === "Perfil" && !tools && methodAvailable;
  const visitCurrent = visit.current;
  useLayoutEffect(() => {
    if (view !== "Plan") return;
    const region = document.querySelector("main");
    if (!region) return;
    // Al retirar la lectura, el diálogo puede devolver el foco a un botón que también desaparece.
    const recoverPlan = (event: FocusEvent) => {
      const lost = event.target;
      if (!(lost instanceof HTMLElement) || !document.hasFocus()) return;
      const next = sessionSource(method.getSnapshot());
      // Al pasar a semanas se desmontan tanto la hoja de Plan como su control de apertura.
      const sheet = next === "legacy" && lost.closest('dialog[aria-labelledby="plan-sheet-title"]');
      if (!sheet && (event.relatedTarget || next !== "blocked")) return;
      queueMicrotask(() => {
        if (visitCurrent() && method.current() && region.isConnected && !lost.isConnected &&
            document.hasFocus() && document.activeElement === document.body && !document.querySelector("dialog[open]") &&
            sessionSource(method.getSnapshot()) === next) {
          region.querySelector<HTMLElement>("[data-view-title]")?.focus();
        }
      });
    };
    region.addEventListener("focusout", recoverPlan);
    return () => region.removeEventListener("focusout", recoverPlan);
  }, [method, view, visitCurrent]);
  // El teclado puede reducir el área visible después de enfocar el campo.
  useEffect(() => {
    if (!tools) return;
    const viewport = window.visualViewport;
    let height = viewport?.height ?? window.innerHeight;
    const resize = () => {
      const previous = height;
      height = viewport?.height ?? window.innerHeight;
      const field = document.activeElement;
      if (height >= previous || !method.current() ||
          !field?.matches(".workspace main input:is([type=text], [type=number], [type=date])")) return;
      const overlap = field.getBoundingClientRect().bottom + 8 - (viewport?.offsetTop ?? 0) - height;
      if (overlap > 0) window.scrollBy({ top: overlap, behavior: "instant" });
    };
    const target = viewport ?? window;
    target.addEventListener("resize", resize);
    return () => target.removeEventListener("resize", resize);
  }, [method, tools]);

  function go(next: View, anchor?: string) {
    if (!method.current()) return;
    const recovered = next === "Sesión" && !anchor && visit.detail?.kind === "pending" &&
      visit.target === "comparar-cierre" && method.getSnapshot().active;
    visit.go(next, recovered ? "libre-recuperada" : anchor);
  }
  function select(kind: "pending" | "summary", opId: string) {
    if (!method.current() || !visit.current()) return;
    const snapshot = method.getSnapshot();
    const detail = closureDetail(snapshot, kind, opId);
    const conflict = kind === "pending" &&
      snapshot.pending.find(item => item.opId === opId && item.state === "conflict");
    if (conflict && conflict.imported) return;
    const compare = view === "Hoy" && conflict;
    if (detail) visit.go("Sesión", compare ? "comparar-cierre" : undefined, detail);
  }
  const events = {
    onPending: (id: string) => select("pending", id),
    onSummary: (id: string) => select("summary", id),
  };
  async function adopt() {
    if (transferring.current || !methodState.writable || !method.current() || !visit.current()) return;
    transferring.current = true;
    setTransfer({ key: visit.key, message: "Comprobando la copia…", busy: true });
    try {
      const result = await exclusive("live-v1", async () => {
        if (!method.current() || !visit.current()) return;
        const source = readDraft(localStorage, scope);
        if (source.unreadable || JSON.stringify(source.draft) !== JSON.stringify(live.draft)) return;
        return method.adoptPrevious();
      });
      if (!method.current() || !visit.current()) return;
      if (!result?.ok || result.value === "finishing") throw new Error();
      const active = method.getSnapshot().active;
      if (previous && active?.draft.start.sessionId === previous.id) go("Sesión");
      else setTransfer({ key: visit.key, message: "Historial comprobado. Conservamos el original.", busy: false });
    } catch {
      if (method.current() && visit.current()) setTransfer({ key: visit.key,
        message: "No se pudo comprobar la copia. Conservamos el original. Vuelve a intentarlo.", busy: false });
    } finally { transferring.current = false; }
  }
  const [editing, setEditing] = useState<{ id: string; sets: number } | null>(null);
  const [quickPending, setQuickPending] = useState(() => hasPendingQuick(scope));
  const [email, setEmail] = useState("");
  const [review, setReview] = useState<{ id: string; phase: CheckPhase; busy: boolean; error?: string; revision?: number } | null>(null);
  const frozen = live.draft?.frozen;
  const { phase, busy } = review && review.id === frozen?.id &&
    (review.revision === undefined || review.revision === methodState.activityRevision)
    ? review : { phase: "initial" as const, busy: false };
  const voided = phase === "voided" || phase === "voidUnverified";
  const pendingTitle = voided ? "Copia de la sesión" : "Una sesión está por confirmar";
  const result = review && review.id === frozen?.id && review.error ? review.error : CHECK_MESSAGES[phase];
  const checkSequence = useRef(0);
  const uncertain = live.draft?.status === "finishing";
  // La consulta y la baja de la misma sesión comparten secuencia. Solo la operación
  // vigente puede sustituir el aviso o terminar la espera de esta visita.
  function begin(id: string, phase: CheckPhase) {
    const seq = ++checkSequence.current;
    setReview({ id, phase, busy: true });
    const valid = () => isCurrent(session) && seq === checkSequence.current &&
      controller.getSnapshot().draft?.frozen?.id === id;
    const finish = (phase: CheckPhase, error?: string) => {
      if (valid()) setReview({ id, phase, busy: false, error,
        revision: source === "method" ? method.getSnapshot().activityRevision : undefined });
    };
    return { valid, finish };
  }
  const check = async () => {
    if (!frozen || busy || !isCurrent(session)) return;
    const { valid, finish } = begin(frozen.id, phase);
    if (source === "method") {
      const observed = method.records && await inspectLegacy(method.records, frozen);
      return finish(observed ?? "unknown");
    }
    if (!legacy) return finish("unknown");
    const outcome = await controller.checkPending(valid);
    if (voided) return finish(outcome === "absent" ? "voided" : "voidUnverified");
    finish(outcome === "found" ? "found" : "unknown");
  };
  const historyAction = useRef<HTMLElement | null>(null);
  const recover = async (trigger: HTMLElement) => {
    if (user || !frozen || voided || busy || !isCurrent(session)) return;
    historyAction.current = trigger;
    const { finish } = begin(frozen.id, "initial");
    const outcome = await (live.historyBlocked ? actions.confirmReplaceHistory() : actions.retry());
    if (!outcome.ok) finish("initial", outcome.error);
  };
  const voidFromHistory = async (id: string) => {
    if (!isCurrent(session)) return;
    if (id !== frozen?.id) {
      await actions.voidSession(id);
      return;
    }
    if (phase === "voiding" || voided) return;
    const { finish } = begin(id, "voiding");
    const outcome = await actions.voidSession(id);
    finish(outcome.ok ? "voided" : "voidFailed");
  };
  useLayoutEffect(() => {
    const trigger = historyAction.current;
    if (!trigger || trigger.isConnected) return;
    historyAction.current = null;
    if (view !== "Sesión" || !isCurrent(session) || document.activeElement !== document.body) return;
    const next = live.draft ? document.querySelector<HTMLElement>('[aria-labelledby="live-history-title"] button') : null;
    const title = document.getElementById("live-history-title");
    if (title) title.tabIndex = -1;
    (next ?? title)?.focus();
  }, [live.weekSessions, live.draft, view, session]);
  const currentWeek = useSyncExternalStore<string | null>(
    subscribeToNothing,
    readCurrentWeek,
    readServerWeek,
  );
  const [pickedWeek, setPickedWeek] = useState<string | null>(null);
  const [selected, setSelected] = useState<MuscleId>("pectoral");
  const [mode, setMode] = useState<VolumeMode>("direct");
  const [undo, setUndo] = useState<UndoStep | null>(null);
  const [announcement, setAnnouncement] = useState("");
  // Ventana abierta desde Ajustes: entrar, crear cuenta, la ficha de la cuenta o el Panel Dev.
  const [dialog, setDialog] = useState<AuthMode | "account" | "dev" | null>(null);

  const weekKey = pickedWeek ?? currentWeek;
  const ready = source !== "blocked" && state.ready && !state.offline && !state.conflict &&
    !!state.readOnly === !legacy && weekKey !== null;
  // Consultar otra semana en Perfil no cambia el contexto de la sesión de Hoy.
  const liveWeek = view === "Hoy" || (view === "Sesión" && target !== "live-history-title") ? currentWeek : weekKey;
  useEffect(() => {
    if (legacy && liveWeek) void controller.showWeek(liveWeek);
  }, [controller, liveWeek, legacy]);
  const from = source === "method" && ((tools && view === "Perfil") || historyOnly) ? weekKey : null;
  const [retry, setRetry] = useState(0);
  const [reading, setReading] = useState<{ from: string; visit: string; rev: number; retry: number;
    value: Awaited<ReturnType<typeof accountWeek>> }>();
  const rev = methodState.activityRevision;
  useEffect(() => {
    const records = method.records;
    if (!from || !records) return;
    let active = true;
    const valid = () => active && method.records === records && method.getSnapshot().activityRevision === rev;
    void accountWeek(records, from, valid).then(value => {
      if (valid()) setReading({ from, visit: visit.key, rev, retry, value });
    });
    return () => { active = false; };
  }, [from, method, rev, retry, visit.key]);
  const account = reading && reading.from === from && reading.visit === visit.key && reading.rev === rev &&
    reading.retry === retry ? reading : undefined;
  const weeklyStatus = !account ? <p role="status">Comprobando la semana…</p> :
    !account.value ? <div className="notice p-3"><p>No se pudo verificar el historial de la semana.</p>
      <button type="button" className="btn" onClick={() => setRetry(n => n + 1)}>Volver a leer</button></div> :
      <p>{account.value.sessions === 1 ? "1 sesión" : `${account.value.sessions} sesiones`} · {weekRangeLabel(account.from)}</p>;
  const stored = weekKey ? state.weeks[weekKey] : undefined;
  // Primera visita: el mapa y el resumen enseñan una semana demo, indicada como ejemplo y sin
  // guardarla. Una semana con sesiones nunca se enseña como demo (I9): hay que haber leído las
  // sesiones y que no haya ninguna.
  const showingDemo =
    ready && legacy &&
    !stored &&
    state.firstVisit &&
    weekKey === currentWeek &&
    live.sessionsReady && live.weekSessions.length === 0;
  const week = stored ?? (showingDemo ? DEMO_WEEK : EMPTY_WEEK);
  // Lo que se edita, lo que enseñan los controles que lo editan (inspector, ejercicios y pilares) y
  // lo que restaura «Deshacer» es la semana guardada o una vacía; nunca la demo, que solo se ve en el
  // mapa y el resumen. Así la primera pulsación guarda lo que el control enseña (+1 sobre vacío = 1)
  // y no arrastra datos de ejemplo. Cargar la demo a propósito (`onDemo`) sí la guarda.
  const base = stored ?? EMPTY_WEEK;
  // Tres fuentes independientes que se suman al leer: lo anotado a mano, el registro semanal por
  // ejercicio y las sesiones en vivo terminadas. Ninguna escribe en las otras (I5, I6).
  const sessionCounts = legacy ? exerciseLogFromSessions(live.weekSessions) : undefined;
  // Los totales son siempre de series directas: cada serie física cuenta una sola vez, se mire
  // el mapa como se mire. La vista «Total contable» solo cambia el mapa.
  const summary = volumeSummary(volumeFor(week, "direct", sessionCounts));
  const mapVolume = volumeFor(week, mode, sessionCounts);
  const mapMax = mode === "direct" ? summary.max : volumeSummary(mapVolume).max;
  // El inspector edita la base: su desglose y su escala salen de ella, no de la vista de ejemplo.
  const accounts = muscleAccounts(base, sessionCounts);
  const baseMax = showingDemo ? volumeSummary(volumeFor(base, "direct", sessionCounts)).max : summary.max;
  const muscle = MUSCLES.find((item) => item.id === selected) ?? MUSCLES[0];

  const editingWeek = () => legacy && isCurrent(session) && visit.current() &&
    sessionSource(method.getSnapshot()) === source;
  const commit = async (next: WeekData, label: string) => {
    if (!ready || !weekKey || !editingWeek()) return false;
    const saved = await store.setWeek(weekKey, next, editingWeek);
    if (!editingWeek() || (!saved && !store.getSnapshot().pending)) return false;
    setUndo({ weekKey, week: base, label });
    if (saved) setAnnouncement(label);
    return saved;
  };

  const setVolume = (id: MuscleId, value: Reading, label: string) =>
    commit({ ...base, volume: { ...base.volume, [id]: value } }, label);

  const setGoal = (id: GoalId, field: keyof GoalEntry, value: Reading) =>
    commit(
      { ...base, goals: { ...base.goals, [id]: { ...base.goals[id], [field]: value } } },
      `Pilar actualizado (${GOAL_FIELD_LABEL[field]})`,
    );

  const applyPlan = (plan: SessionPlan, label: string) =>
    commit({ ...base, volume: applySession(base.volume, plan) }, label);

  const addExercise = (id: ExerciseId, sets: number, label: string) =>
    commit({ ...base, exercises: addExerciseSets(base.exercises, id, sets) }, label);

  const setExercise = (id: ExerciseId, sets: Reading, label: string) =>
    commit({ ...base, exercises: setExerciseSets(base.exercises, id, sets) }, label);

  const swapExercise = (from: ExerciseId, to: ExerciseId, label: string) =>
    commit({ ...base, exercises: replaceExercise(base.exercises, from, to) }, label);

  const undoLast = async () => {
    if (!undo || !editingWeek()) return;
    const saved = await store.setWeek(undo.weekKey, undo.week, editingWeek);
    if (!editingWeek()) return;
    if (saved) setAnnouncement(`Deshecho: ${undo.label}`);
    setUndo(null);
  };

  const goToWeek = (next: string) => {
    setPickedWeek(next === currentWeek ? null : next);
    setUndo(null);
  };

  // El formulario heredado conserva en memoria el texto todavía sin registrar.
  const inputPending = previous?.status === "active" && editing?.id === previous.id &&
    editing.sets === previous.sets.length;
  const [leaving, setLeaving] = useState(false);
  useLayoutEffect(() => {
    if (sessionView && legacySession && inputPending) return bindBack(() => setLeaving(true));
  }, [sessionView, legacySession, inputPending, bindBack]);
  function exitLegacy() {
    if (inputPending) setLeaving(true);
    else go("Hoy");
  }
  const unsaved = state.pending || quickPending || inputPending || (volatile && !!live.draft);
  function training() {
    setDialog(null);
    go("Sesión", uncertain ? "previous-session" : undefined);
  }
  const liveState: LiveSessionState = { ...live, message: live.message === "" ? null : live.message };

  const place = user ? "tu cuenta" : "este navegador";
  const status: { text: string; tone: "soft" | "ok" | "warn" } = state.offline
    ? { text: user ? "Sin conexión con tu cuenta" : "No se puede leer este navegador", tone: "warn" }
    : state.conflict
      ? { text: "Edición en conflicto", tone: "warn" }
      : !ready
        ? { text: "Cargando tus datos…", tone: "soft" }
        : state.blocked
          ? { text: "Cambios sin guardar: hay datos anteriores dañados", tone: "warn" }
          : state.save === "failed"
            ? { text: `No se pudo guardar en ${place}`, tone: "warn" }
            : showingDemo
              ? { text: "Semana de ejemplo sin guardar", tone: "soft" }
              : state.save === "saved"
                ? { text: `Guardado en ${place}`, tone: "ok" }
                : { text: `Datos de ${place}`, tone: "soft" };

  const adopting = transfer?.key === visit.key && transfer.busy;
  const migration = <>
    <p>Conservaremos los originales en este navegador.</p>
    <button className="btn btn-primary" type="button" aria-disabled={adopting} onClick={adopt}>
      {previous ? "Trasladar y reanudar sesión" : "Incorporar historial anterior"}
    </button>
    <p role="status">{transfer?.key === visit.key && transfer.message}</p>
  </>;
  const settings = (
    <section className="workspace-settings panel space-y-3 p-3">
      <h3 className="font-semibold">Tema de color</h3>
      <ThemeToggle />
      {user ? <>
        <button type="button" className="btn" onClick={() => setDialog("account")}>
          <CircleUserRound aria-hidden className="h-4 w-4" /> Tu cuenta · {user.displayName}
        </button>
        {user.role === "developer" && <button type="button" className="btn" onClick={() => setDialog("dev")}>
          <Wrench aria-hidden className="h-4 w-4" /> Panel Dev
        </button>}
      </> : <>
        <p>Invitado · Tus datos se quedan en este navegador</p>
        <button type="button" className="btn" onClick={() => setDialog("login")}>Iniciar sesión</button>
        <button type="button" className="btn" onClick={() => setDialog("register")}>Crear cuenta</button>
      </>}
      <button type="button" className="btn" onClick={() => go("Sesión", "live-history-title")}>
        Sesiones de esta semana
      </button>
      {methodAvailable && <>
        <button type="button" className="btn" onClick={() => go("Perfil", "week-title")}>Resumen y anotaciones semanales</button>
        <button type="button" className="btn" onClick={() => go("Plan", "session-title")}>Herramientas de entrenamiento</button>
        {!user && !previous && !adopted && !unsafe && methodState.writable && <details>
          <summary>Historial de la versión anterior</summary>
          {migration}
        </details>}
      </>}
    </section>
  );
  const recovery = <section className="panel space-y-3 p-4">
    {unsafe ? <p>No se pudo verificar la copia anterior. Consérvala y comprueba la sesión.</p> :
      needsAdoption ? <p>Tienes una sesión a medias en el registro anterior.</p> :
      <p>No se pudo comprobar el acceso a tus sesiones.{view !== "Plan" && " Conservamos los datos de este navegador."}</p>}
    {needsAdoption && !unsafe && methodState.writable ? migration :
      <button type="button" className="btn" onClick={() => { if (legacy) void controller.load(); void method.refresh(); }}>Volver a leer</button>}
  </section>;

  return (
    <MethodContext.Provider value={{ client: method, state: methodState, view, target, go, bindBack }}>
      <div className="workspace mx-auto w-full max-w-6xl" data-workspace={sessionView ? "session" : "tabs"}
        onPointerDownCapture={onPointerDownCapture} onKeyUpCapture={onKeyUpCapture}
        onKeyDownCapture={event => {
          onKeyDownCapture(event);
          // En un buscador, Chromium consume el primer Escape para vaciar la consulta.
          // La hoja conserva su propio manejador de cancelación y decide si puede salir.
          const field = event.target;
          if (event.key !== "Escape" || event.nativeEvent.isComposing || !(field instanceof HTMLInputElement) || field.type !== "search") return;
          const sheet = field.closest<HTMLDialogElement>("dialog[open]");
          if (sheet?.requestClose) {
            event.preventDefault();
            sheet.requestClose();
          }
        }}
        onClick={event => {
          if (event.target instanceof Element && event.target.closest('a[href="#inicio"]')) {
            event.preventDefault();
            exitLegacy();
          }
        }}>
        {dialog && dialog !== "dev" && <AccountPanel
          access={session} email={email} onEmail={setEmail} volatile={unsaved} planRevision={planExit.revision}
          initialMode={dialog === "register" ? "register" : "login"}
          guestDraft={!user && !!(previous || methodState.active)} onResume={training} onClose={() => setDialog(null)}
          onImported={() => { void store.refresh(); if (legacy) void controller.load(); void method.refresh(); }}
        />}
        {dialog === "dev" && user?.role === "developer" && (
          <DevPanel selfId={user.id} onClose={() => setDialog(null)} />
        )}
        {leaving && inputPending && sessionView && <Modal
          title="Hay cambios que solo están en esta pantalla. Si sales, se pierden" onClose={() => setLeaving(false)}>
          <div className="mt-4 grid gap-2">
            <button type="button" className="btn" onClick={() => {
              setEditing(null);
              setLeaving(false);
              go("Hoy");
            }}>Salir sin aplicar el ajuste</button>
            <button type="button" data-autofocus className="btn btn-primary" onClick={() => setLeaving(false)}>Seguir aquí</button>
          </div>
        </Modal>}

        <main className="space-y-4" aria-busy={!initialized} key={visit.key}>
          {!workout && !blockedEditor && !directProfile && (view !== "Perfil" || initialized) && (
            <h1 className={`workspace-title text-3xl font-bold ${view === "Plan" && (source === "blocked" || source === "legacy") ?
              "focus:outline-2 focus:outline-offset-3 focus:outline-[color:var(--focus-ring)]" : ""}`} data-view-title tabIndex={-1}>
              {historyOnly ? "Sesiones de esta semana" : tools && !compatible ?
                view === "Plan" ? "Herramientas de entrenamiento" : "Resumen semanal" : view}
            </h1>
          )}
          {!initialized ? <p role="status">Comprobando tus datos…</p> : blockedEditor ? (
            <SessionRecovery visit={visit} sessionId={blockedEditor.sessionId} rev={blockedEditor.rev}/>
          ) : source === "blocked" ? <>
            {recovery}
            {view === "Perfil" && settings}
            {sessionView && <button type="button" className="btn" onClick={() => go("Hoy")}>Volver a Hoy</button>}
          </> : <>
            {view === "Hoy" && (legacySession && !methodState.active ? (
              <section className="panel space-y-4 p-4 sm:p-6">
                <p className="label">{user ? "Tu cuenta" : "Invitado · en este navegador"}</p>
                <p>{!live.ready ? "Cargando la sesión…" : uncertain ? pendingTitle
                  : live.draftUnreadable ? "Hay una sesión guardada que no se puede leer"
                  : live.draft ? "Tienes una sesión a medias" : "Elige tus ejercicios y registra cada serie."}</p>
                {uncertain && <button type="button" className="btn btn-primary w-full" aria-disabled={busy}
                  onClick={check}>{busy ? "Comprobando…" : "Comprobar ahora"}</button>}
                <p role="status">{uncertain && result}</p>
                <a className={`btn live-touch w-full ${uncertain ? "" : "btn-primary"}`} href="#entrenamiento" onClick={event => {
                  event.preventDefault();
                  sessionTaps.onEntry(event);
                  training();
                }}>
                  <Dumbbell aria-hidden className="h-5 w-5" />
                  {uncertain ? "Ver sus series" : live.draft ? "Reanudar sesión" : "Ver entrenamiento"}
                </a>
              </section>
            ) : modeOfSession !== "method" ? recovery :
              <MethodHome {...events} bindBack={bindBack}/>)}

            {sessionView && (workout ? <SessionVisit visit={visit} {...events}/> :
              historyOnly ? <>
                <button type="button" className="btn" onClick={() => go("Hoy")}>Volver a Hoy</button>
                <section id="entrenamiento" className="panel p-3" tabIndex={-1}>
                  {legacy ? <SessionHistory week={live.week} sessions={live.weekSessions} ready={live.sessionsReady}
                    offline={live.sessionsOffline} onVoid={voidFromHistory} /> :
                    <div id="live-history-title">{weeklyStatus}
                      <button type="button" className="btn" onClick={() => go("Perfil", "perfil-historial")}>Ver historial</button>
                    </div>}
                </section>
              </> : !legacySession ? <>
                <button type="button" className="btn" onClick={() => go("Hoy")}>Volver a Hoy</button>
                {recovery}
              </> : (
                <div className="space-y-4" onChange={event => {
                  if (event.target instanceof HTMLInputElement && live.draft?.status === "active") {
                    setEditing({ id: live.draft.id, sets: live.draft.sets.length });
                  }
                }}>
                  <button type="button" className="btn" data-navigate onClick={exitLegacy}>Volver a Hoy</button>
                  {uncertain ? (
                    <section id="entrenamiento" tabIndex={-1} className="panel space-y-3 p-4"
                      onFocusCapture={event => {
                        if (!event.target.closest("dialog")) {
                          historyAction.current = event.target.closest('[aria-labelledby="live-history-title"] button');
                        }
                      }}>
                      <h2 className="text-xl font-semibold">{pendingTitle}</h2>
                      {!result && <p>{live.finishing === "sending" ? "Guardando sesión" : "Falta confirmar si se ha guardado."}</p>}
                      <ul>{live.draft?.sets.map(({ exerciseId, weightKg, reps }, index) => {
                        const exercise = exerciseById(exerciseId);
                        return (
                          <li key={index}>
                            Serie {index + 1}{exercise && ` · ${exercise.name}`} ·{" "}
                            {weightKg === null ? "Peso desconocido" :
                              <span className="whitespace-nowrap">{formatReading(weightKg)} kg</span>}
                            {reps === null ? " · Repeticiones sin dato" : weightKg !== null ? ` × ${reps}`
                              : ` · ${reps} ${reps === 1 ? "repetición" : "repeticiones"}`}
                          </li>
                        );
                      })}</ul>
                      <p role="status">{result}</p>
                      <button type="button" className="btn btn-primary w-full" aria-disabled={busy}
                        onClick={check}>{busy ? "Comprobando…" : "Comprobar ahora"}</button>
                      {!user && !voided && live.finishing !== "sending" && live.finishIssue !== "conflict" && <>
                        {live.historyBlocked && <p>El historial de este navegador está dañado. Guardaremos una copia del
                          original antes de conservar los registros legibles y esta sesión.</p>}
                        <button type="button" className="btn live-touch w-full" aria-disabled={busy}
                          onClick={event => recover(event.currentTarget)}>
                          {live.historyBlocked ? "Guardar y sustituir" : "Conservar en el historial"}
                        </button>
                      </>}
                      {legacy ? <SessionHistory week={live.week} sessions={live.weekSessions} ready={live.sessionsReady}
                        offline={live.sessionsOffline} onVoid={voidFromHistory} /> :
                        <button type="button" className="btn" onClick={() => go("Perfil", "perfil-historial")}>Ver historial</button>}
                    </section>
                  ) : <LiveSession state={liveState} actions={actions} taps={sessionTaps} />}
                </div>
            ))}

            {view === "Plan" && !tools && <>
              {methodAvailable ? <MethodPlan bindBack={bindBack}/> : recovery}
              {!target && <button className="btn workspace-shortcut" type="button" onClick={() => go("Plan", "session-title")}>
                Herramientas de entrenamiento
              </button>}
            </>}
            {directProfile ? <MethodProfileView settings={settings} bindBack={bindBack}/> :
              view === "Perfil" && (!tools || compatible) && settings}
            {tools && <>
              {!compatible && <button type="button" className="btn" onClick={() => go(view)}>Volver a {view}</button>}
              {!legacy ? <>
                {state.pending && <p className="notice p-3">Hay cambios anteriores sin confirmar. Se conserva la copia en esta visita.</p>}
                {state.offline ? <div className="notice space-y-2 p-3" role="alert">
                  <p>No se pudieron leer las anotaciones anteriores.</p>
                  <button type="button" className="btn" onClick={() => void store.refresh()}>Volver a leer anotaciones</button>
                </div> : !ready && <p role="status">Comprobando las anotaciones…</p>}
                {view === "Perfil" && weekKey && <WeeklyNotes monday={weekKey} current={currentWeek} onWeek={goToWeek}
                  ready={ready} notes={ready ? stored : undefined}
                  activity={account?.value ? <p>{formatSets(account.value.workSets)} de trabajo</p> : weeklyStatus} />}
                {view === "Plan" && <>
                  <button type="button" className="btn" onClick={() => go("Perfil", "week-title")}>Consultar anotaciones semanales</button>
                  <StrengthCalculator />
                </>}
                <TechPanel version={version} />
              </> : <>
              <div className="workspace-tools space-y-4">
                <WeekBar
                  weekKey={weekKey}
                  currentWeek={currentWeek}
                  ready={ready}
                  status={status}
                  undoLabel={undo?.label ?? null}
                  onWeek={goToWeek}
                  onDemo={() => commit(demoWeek(), "Semana de ejemplo cargada")}
                  onBlank={() => commit(emptyWeek(), "Semana en blanco")}
                  onUndo={undoLast}
                />
              </div>
              {legacy && live.sessionsOffline && (
                <p role="status" className="notice p-4 text-sm">
                  El mapa no incluye tus sesiones en vivo hasta que vuelva la conexión.
                </p>
              )}

              {(state.warning || state.save === "failed") && (
                <div role="alert" className="notice flex flex-wrap items-center gap-3 p-4">
                  <TriangleAlert aria-hidden className="notice-title h-5 w-5 flex-none" />
                  <div className="min-w-0 flex-1 basis-64">
                    <p className="notice-title text-sm font-semibold">
                      {state.conflict ? "Edición en conflicto" : state.save === "failed" ? "Cambios pendientes" : state.offline
                        ? user ? "Sin conexión con tu cuenta" : "Almacenamiento no disponible"
                        : state.blocked
                          ? "Datos guardados dañados"
                          : state.migrated
                            ? "Datos de una versión anterior"
                            : "Almacenamiento no disponible"}
                    </p>
                    <p className="mt-1 text-sm">{state.warning || "Hay cambios sin guardar. Siguen en esta pantalla."}</p>
                  </div>
                  {state.offline || (state.pending && !state.blocked) ? (
                    <button type="button" className="btn" onClick={() => void store.reload(editingWeek)}>
                      Reintentar
                    </button>
                  ) : (
                    state.blocked && (
                      <button type="button" className="btn" onClick={() => void store.confirmOverwrite()}>
                        Guardar y sustituir
                      </button>
                    )
                  )}
                </div>
              )}

              {view === "Perfil" && <div className="workspace-tools space-y-4">
                {showingDemo && (
                  <p className="notice p-4 text-sm">
                    <span className="notice-title font-semibold">Vista de ejemplo.</span> El resumen y el mapa
                    muestran datos de ejemplo sin guardar. Tus anotaciones empiezan en una semana en blanco.
                    Para guardar y editar el ejemplo, pulsa «Cargar semana de ejemplo».
                  </p>
                )}

                <SummaryStats summary={summary} />

                <div className="grid gap-4 sm:gap-5 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)] lg:items-start">
                  <BodyMap
                    volume={mapVolume}
                    max={mapMax}
                    mode={mode}
                    onMode={setMode}
                    selected={selected}
                    onSelect={setSelected}
                  />
                  <div className="space-y-4 sm:space-y-5">
                    <MuscleInspector
                      muscle={muscle}
                      value={base.volume[muscle.id]}
                      account={accounts[muscle.id]}
                      max={baseMax}
                      disabled={!ready}
                      onSet={(value, label) => setVolume(muscle.id, value, label)}
                    />
                  </div>
                </div>
                <BalancePanel goals={base.goals} disabled={!ready} onSet={setGoal} />
                <TechPanel version={version} />
              </div>}

              {view === "Plan" && <div className="workspace-tools space-y-4">
                <p>Prepara tu entrenamiento. Registrar una sesión rápida o añadir series aquí las suma a la semana elegida.</p>
                <QuickSession scope={scope} access={session} onPending={setQuickPending} disabled={!ready} onApply={applyPlan} />
                <div className="grid gap-4 sm:gap-5 lg:grid-cols-2 lg:items-start">
                  <ExercisePanel
                    exercises={base.exercises}
                    disabled={!ready}
                    onAdd={addExercise}
                    onSet={setExercise}
                    onReplace={swapExercise}
                  />
                  <StrengthCalculator />
                </div>
              </div>}
              </>}
            </>}
          </>}
        </main>
        {tools && (
          <footer className="mt-10 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-1 text-sm text-fg-soft">
            <p>
              <span className="font-semibold text-fg">Set2Sweat</span> · Seguimiento semanal
              de volumen y pilares de salud.
            </p>
            <p>
              <a
                href={PORTFOLIO_URL}
                target="_blank"
                rel="noreferrer"
                aria-label="Made by DM · Landing page"
                className="inline-flex items-center gap-1.5 rounded-full border border-[color:var(--panel-border)] bg-[color:var(--field-bg)] px-2.5 py-1 font-mono text-xs text-fg-soft transition-colors hover:border-[color:var(--accent)] hover:text-fg"
              >
                <span>Made by</span>
                <span
                  aria-hidden="true"
                  className="grid h-4 w-4 place-items-center rounded-full bg-gradient-to-br from-sky-400 via-violet-400 to-rose-400 text-slate-950"
                >
                  <Sparkles className="h-2.5 w-2.5" />
                </span>
                <span className="font-semibold text-fg">DM</span>
              </a>
            </p>
          </footer>
        )}
        {!sessionView && <nav className="primary-nav" aria-label="Principal">
          {(["Hoy", "Plan", "Perfil"] as const).map(item =>
            <button type="button" className="btn" key={item}
              aria-current={view === item ? "page" : undefined}
              onClick={() => go(item)}>{item}</button>)}
        </nav>}
        <p className="sr-only" role="status" aria-live="polite">{legacy && announcement}</p>
      </div>
    </MethodContext.Provider>
  );
}
