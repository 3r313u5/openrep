"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { CircleUserRound, Dumbbell, LogIn, LogOut, Sparkles, TriangleAlert, UserPlus, Wrench } from "lucide-react";

import { createApiRepository } from "@/lib/api-repository";
import { browserLiveStorage } from "@/lib/live-draft";
import { INITIAL_LIVE_STATE, createLiveController } from "@/lib/live-controller";
import type { LiveController } from "@/lib/live-controller";
import { exerciseLogFromSessions } from "@/lib/live-session";
import type { DraftScope } from "@/lib/live-session";
import { createApiSessionRepository } from "@/lib/session-api-repository";
import { createLocalSessionRepository } from "@/lib/session-repository";
import { browserStorage, createLocalStorageRepository } from "@/lib/storage";
import type { ExerciseId } from "@/lib/training-exercises";
import {
  MUSCLES,
  addExerciseSets,
  applySession,
  demoWeek,
  emptyWeek,
  monday,
  muscleAccounts,
  replaceExercise,
  setExerciseSets,
  volumeFor,
  volumeSummary,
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
import { INITIAL_STATE, createTrainingStore } from "@/lib/training-store";
import type { TrainingStore } from "@/lib/training-store";

import { AccountPanel, errorText } from "./AccountPanel";
import type { AuthMode } from "./AccountPanel";
import { BalancePanel } from "./BalancePanel";
import { BodyMap } from "./BodyMap";
import { DevPanel } from "./DevPanel";
import { ExercisePanel } from "./ExercisePanel";
import { Header, PORTFOLIO_URL } from "./Header";
import { LiveSession } from "./LiveSession";
import { useSessionTaps } from "./live/session-tap";
import type { LiveSessionState } from "./live/types";
import { MuscleInspector } from "./MuscleInspector";
import { QuickSession } from "./QuickSession";
import { StrengthCalculator } from "./StrengthCalculator";
import { SummaryStats } from "./SummaryStats";
import { TechPanel } from "./TechPanel";
import { WeekBar } from "./WeekBar";
import { Welcome } from "./Welcome";
import { api, signOut, useSession } from "./use-session";
import type { Session } from "./use-session";

/**
 * Único punto donde se decide la persistencia. Sin sesión, los datos viven en `localStorage`;
 * con sesión, en la cuenta, a través de la API. Los dos repositorios cumplen el mismo contrato
 * `TrainingRepository`, así que el resto de la interfaz no distingue uno de otro.
 */
const localRepository = createLocalStorageRepository(browserStorage);
const localStore = createTrainingStore(localRepository);
/** Sesiones en vivo terminadas sin cuenta: viven en `openrep.sessions.v1`, aparte de las semanas. */
const localSessionRepository = createLocalSessionRepository(browserStorage);

/** Mientras no se sabe si hay sesión no se enseña ningún dato: ni los locales ni los de la cuenta. */
const pendingStore: TrainingStore = {
  subscribe: () => () => {},
  getSnapshot: () => INITIAL_STATE,
  getServerSnapshot: () => INITIAL_STATE,
  setWeek: () => {},
  confirmOverwrite: async () => {},
  reload: async () => {},
};

const DEMO_WEEK = demoWeek();
const EMPTY_WEEK = emptyWeek();
const GOAL_FIELD_LABEL = { current: "actual", target: "meta" } as const;

// «Semana actual» depende del reloj: en el servidor (y al hidratar) es `null`, de modo que el
// HTML prerenderizado nunca contradice al cliente. No hay nada a lo que suscribirse.
const subscribeToNothing = () => () => {};
const readCurrentWeek = () => monday();
const readServerWeek = () => null;
// `true` solo en el navegador ya hidratado: lo que depende de `localStorage` espera a esto.
const readHydrated = () => true;
const readNotHydrated = () => false;

interface UndoStep {
  weekKey: string;
  week: WeekData;
  label: string;
}

export function OpenRepApp({ version }: { version: string }) {
  const session = useSession();
  const userId = session.user?.id ?? null;
  // Un almacén por cuenta: al cambiar de cuenta no queda en memoria nada de la anterior.
  const accountStore = useMemo(
    () => (userId ? createTrainingStore(createApiRepository(api), undefined, false) : null),
    [userId],
  );
  const store = session.status === "loading" ? pendingStore : (accountStore ?? localStore);
  // Un controlador de sesión en vivo por ámbito (`local` o `u:<id>`), igual que el almacén de la
  // cuenta. Cada petición de una cuenta declara su id (`as`): una sesión guardada pertenece al
  // ámbito que la inició aunque la cookie o la cuenta actual de esta pestaña cambien después. El
  // borrador de una cuenta queda en su clave al salir y solo esa cuenta lo vuelve a ver.
  const liveLoading = session.status === "loading";
  const live = useMemo<LiveController | null>(() => {
    if (liveLoading) return null;
    const scope: DraftScope = userId ? `u:${userId}` : "local";
    const repository = userId
      ? createApiSessionRepository(<T,>(path: string, init?: { method?: string; body?: unknown }) =>
          api<T>(path, { ...init, as: userId }),
        )
      : localSessionRepository;
    return createLiveController({ scope, storage: browserLiveStorage(), repository });
  }, [liveLoading, userId]);
  // Vive fuera del espacio de trabajo para sobrevivir al cambio de cuenta que anuncia.
  const [accountNotice, setAccountNotice] = useState("");
  // La clave monta de nuevo el espacio de trabajo al entrar o salir de una cuenta: semana
  // elegida, «Deshacer» y paneles abiertos no pasan de una cuenta a otra.
  return (
    <Workspace
      key={userId ?? "local"}
      version={version}
      store={store}
      live={live}
      session={session}
      accountNotice={accountNotice}
      onAccountNotice={setAccountNotice}
    />
  );
}

interface WorkspaceProps {
  version: string;
  store: TrainingStore;
  /** `null` mientras no se sabe si hay sesión: no se enseña ninguna sesión en vivo. */
  live: LiveController | null;
  session: Session;
  /** Resultado de la última acción de cuenta (entrar, crear, salir), para enseñarlo. */
  accountNotice: string;
  onAccountNotice: (message: string) => void;
}

const readInitialLive = () => INITIAL_LIVE_STATE;

function Workspace({ version, store, live: controller, session, accountNotice, onAccountNotice }: WorkspaceProps) {
  const { user } = session;
  const sessionTaps = useSessionTaps();
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getServerSnapshot);
  const live = useSyncExternalStore(
    controller?.subscribe ?? subscribeToNothing,
    controller?.getSnapshot ?? readInitialLive,
    controller?.getServerSnapshot ?? readInitialLive,
  );
  const currentWeek = useSyncExternalStore<string | null>(
    subscribeToNothing,
    readCurrentWeek,
    readServerWeek,
  );
  const hydrated = useSyncExternalStore(subscribeToNothing, readHydrated, readNotHydrated);
  const [pickedWeek, setPickedWeek] = useState<string | null>(null);
  const [selected, setSelected] = useState<MuscleId>("pectoral");
  const [mode, setMode] = useState<VolumeMode>("direct");
  const [undo, setUndo] = useState<UndoStep | null>(null);
  const [announcement, setAnnouncement] = useState("");
  // Ventana abierta desde la barra: entrar, crear cuenta, la ficha de la cuenta o el Panel Dev.
  const [dialog, setDialog] = useState<AuthMode | "account" | "dev" | null>(null);
  const [leaving, setLeaving] = useState(false);
  const welcome = useRef<HTMLDialogElement>(null);

  const weekKey = pickedWeek ?? currentWeek;
  const ready = state.ready && weekKey !== null;
  // La semana que se mira es también la de las sesiones que suma el mapa.
  useEffect(() => {
    if (controller && weekKey) void controller.showWeek(weekKey);
  }, [controller, weekKey]);
  const stored = weekKey ? state.weeks[weekKey] : undefined;
  // Primera visita: el mapa y el resumen enseñan una semana demo, indicada como ejemplo y sin
  // guardarla. Una semana con sesiones nunca se enseña como demo (I9): hay que haber leído las
  // sesiones y que no haya ninguna.
  const showingDemo =
    ready &&
    !stored &&
    state.firstVisit &&
    weekKey === currentWeek &&
    live.sessionsReady &&
    live.weekSessions.length === 0;
  const week = stored ?? (showingDemo ? DEMO_WEEK : EMPTY_WEEK);
  // Lo que se edita, lo que enseñan los controles que lo editan (inspector, ejercicios y pilares) y
  // lo que restaura «Deshacer» es la semana guardada o una vacía; nunca la demo, que solo se ve en el
  // mapa y el resumen. Así la primera pulsación guarda lo que el control enseña (+1 sobre vacío = 1)
  // y no arrastra datos de ejemplo. Cargar la demo a propósito (`onDemo`) sí la guarda.
  const base = stored ?? EMPTY_WEEK;
  // Tres fuentes independientes que se suman al leer: lo anotado a mano, el registro semanal por
  // ejercicio y las sesiones en vivo terminadas. Ninguna escribe en las otras (I5, I6).
  const sessionCounts = exerciseLogFromSessions(live.weekSessions);
  // Los totales son siempre de series directas: cada serie física cuenta una sola vez, se mire
  // el mapa como se mire. La vista «Total contable» solo cambia el mapa.
  const summary = volumeSummary(volumeFor(week, "direct", sessionCounts));
  const mapVolume = volumeFor(week, mode, sessionCounts);
  const mapMax = mode === "direct" ? summary.max : volumeSummary(mapVolume).max;
  // El inspector edita la base: su desglose y su escala salen de ella, no de la vista de ejemplo.
  const accounts = muscleAccounts(base, sessionCounts);
  const baseMax = showingDemo ? volumeSummary(volumeFor(base, "direct", sessionCounts)).max : summary.max;
  const muscle = MUSCLES.find((item) => item.id === selected) ?? MUSCLES[0];

  const commit = (next: WeekData, label: string) => {
    if (!ready || !weekKey) return;
    setUndo({ weekKey, week: base, label });
    store.setWeek(weekKey, next);
    setAnnouncement(label);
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

  const undoLast = () => {
    if (!undo) return;
    store.setWeek(undo.weekKey, undo.week);
    setAnnouncement(`Deshecho: ${undo.label}`);
    setUndo(null);
  };

  const goToWeek = (next: string) => {
    setPickedWeek(next === currentWeek ? null : next);
    setUndo(null);
  };

  const openDialog = (next: AuthMode | "account" | "dev") => {
    setDialog(next);
    onAccountNotice("");
  };

  const leave = async () => {
    setLeaving(true);
    try {
      await signOut();
      onAccountNotice("Sesión cerrada. Ves los datos de este navegador.");
    } catch (reason) {
      onAccountNotice(errorText(reason));
      setLeaving(false);
    }
  };

  // El controlador de P2 ya cumple el contrato de la interfaz (`live/types.ts`): el estado solo
  // cambia el aviso vacío por `null`.
  const liveState: LiveSessionState = { ...live, message: live.message === "" ? null : live.message };

  const place = user ? "tu cuenta" : "este navegador";
  const status: { text: string; tone: "soft" | "ok" | "warn" } = state.offline && !state.ready
    ? { text: "Sin conexión con tu cuenta", tone: "warn" }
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

  return (
    <div className="mx-auto w-full max-w-6xl px-3 pb-16 pt-3 sm:px-6 sm:pt-5">
      <Welcome
        dialog={welcome}
        onEntry={sessionTaps.onEntry}
        ready={live.ready}
        resume={!!live.draft || live.draftUnreadable || !!accountNotice}
      />
      <Header onWelcome={() => welcome.current?.showModal()}>
        {/* Sin servidor de datos no hay cuentas: la cabecera queda como en la demo local. */}
        {session.status === "ready" && session.backendConfigured && (
          <nav aria-label="Cuenta" className="flex min-w-0 items-center gap-1 sm:gap-2">
            {user ? (
              <>
                {user.role === "developer" && (
                  <button
                    type="button"
                    className="btn btn-sm bar-btn"
                    aria-label="Panel Dev"
                    title="Panel Dev"
                    onClick={() => openDialog("dev")}
                  >
                    <Wrench aria-hidden className="h-4 w-4 flex-none" />
                    <span className="hidden sm:inline">Panel Dev</span>
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-sm bar-btn max-w-[9.5rem]"
                  aria-label={`Tu cuenta: ${user.displayName}`}
                  title={user.email}
                  onClick={() => openDialog("account")}
                >
                  <CircleUserRound aria-hidden className="h-4 w-4 flex-none" />
                  <span className="hidden truncate sm:inline">{user.displayName}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-sm bar-btn"
                  aria-label="Cerrar sesión"
                  title="Cerrar sesión"
                  disabled={leaving}
                  onClick={leave}
                >
                  <LogOut aria-hidden className="h-4 w-4 flex-none" />
                  <span className="hidden lg:inline">Cerrar sesión</span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="btn btn-sm bar-btn"
                  aria-label="Iniciar sesión"
                  title="Iniciar sesión"
                  onClick={() => openDialog("login")}
                >
                  <LogIn aria-hidden className="h-4 w-4 flex-none" />
                  <span>Iniciar sesión</span>
                </button>
                <button
                  type="button"
                  className="btn btn-sm bar-btn btn-primary"
                  aria-label="Crear cuenta"
                  title="Crear cuenta"
                  onClick={() => openDialog("register")}
                >
                  <UserPlus aria-hidden className="h-4 w-4 flex-none" />
                  <span>Crear cuenta</span>
                </button>
              </>
            )}
          </nav>
        )}
      </Header>

      {accountNotice && (
        <p role="status" className="mt-4 px-1 text-sm text-fg-soft">
          {accountNotice}
        </p>
      )}

      {session.backendConfigured && dialog !== null && dialog !== "dev" && (
        <AccountPanel
          user={user}
          initialMode={dialog === "register" ? "register" : "login"}
          loadLocal={() => localRepository.load()}
          loadLocalSessions={() => localSessionRepository.exportCompleted()}
          onNotice={onAccountNotice}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "dev" && user?.role === "developer" && (
        <DevPanel selfId={user.id} onClose={() => setDialog(null)} />
      )}

      <main className="mt-5 space-y-4 sm:mt-8 sm:space-y-5">
        <section className="px-1 pb-2 sm:pb-4">
          <p className="label">
            {user ? "Seguimiento semanal · en tu cuenta" : "Seguimiento semanal · sin cuenta, en tu navegador"}
          </p>
          <h1 className="mt-3 max-w-3xl text-[clamp(2rem,4vw+1rem,3.5rem)] font-bold leading-[1.05]">
            Tu volumen de la semana, músculo a músculo.
          </h1>
          {controller && (
            <a className="btn btn-primary live-touch mt-4" href="#entrenamiento" onClick={sessionTaps.onEntry}>
              <Dumbbell aria-hidden className="h-5 w-5" />
              {live.draft ? "Continuar entrenamiento" : "Ver entrenamiento"}
            </a>
          )}
          <p className="mt-4 max-w-2xl text-base leading-relaxed text-fg-soft sm:text-lg">
            Anota series efectivas sobre el mapa corporal, registra una sesión en un clic y
            compara tu semana con seis pilares de salud y recuperación. Lo que no has registrado
            no cuenta como cero.
          </p>
        </section>

        <TechPanel version={version} />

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

        {/* Debajo de la barra de semanas: es lo primero que se usa en el móvil. */}
        {controller && (
          <LiveSession state={liveState} actions={controller} taps={sessionTaps} />
        )}

        {live.sessionsOffline && (
          <p role="status" className="notice p-4 text-sm">
            El mapa no incluye tus sesiones en vivo hasta que vuelva la conexión.
          </p>
        )}

        {state.warning && (
          <div role="alert" className="notice flex flex-wrap items-center gap-3 p-4">
            <TriangleAlert aria-hidden className="notice-title h-5 w-5 flex-none" />
            <div className="min-w-0 flex-1 basis-64">
              <p className="notice-title text-sm font-semibold">
                {state.offline
                  ? "Sin conexión con tu cuenta"
                  : state.blocked
                    ? "Datos guardados dañados"
                    : state.migrated
                      ? "Datos de una versión anterior"
                      : "Almacenamiento no disponible"}
              </p>
              <p className="mt-1 text-sm">{state.warning}</p>
            </div>
            {state.offline ? (
              <button type="button" className="btn" onClick={() => void store.reload()}>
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
            {/* La clave cambia al hidratar: el componente se monta de nuevo y lee su borrador. */}
            <QuickSession
              key={hydrated ? "client" : "server"}
              restore={hydrated}
              disabled={!ready}
              onApply={applyPlan}
            />
          </div>
        </div>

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

        <BalancePanel goals={base.goals} disabled={!ready} onSet={setGoal} />
      </main>

      <footer className="mt-10 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-1 text-sm text-fg-soft">
        <p>
          <span className="font-semibold text-fg">Set2Sweat</span> · Seguimiento semanal
          de volumen y pilares de salud.{" "}
          {user ? "Tus datos se guardan en tu cuenta." : "Tus datos no salen de este navegador."}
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

      {/* Anuncia cada cambio a lectores de pantalla sin mover el foco. */}
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
    </div>
  );
}
