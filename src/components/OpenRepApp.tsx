"use client";

import { useState, useSyncExternalStore } from "react";
import { Sparkles, TriangleAlert } from "lucide-react";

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
import { createTrainingStore } from "@/lib/training-store";

import { BalancePanel } from "./BalancePanel";
import { BodyMap } from "./BodyMap";
import { ExercisePanel } from "./ExercisePanel";
import { Header, PORTFOLIO_URL } from "./Header";
import { MuscleInspector } from "./MuscleInspector";
import { QuickSession } from "./QuickSession";
import { StrengthCalculator } from "./StrengthCalculator";
import { SummaryStats } from "./SummaryStats";
import { TechPanel } from "./TechPanel";
import { WeekBar } from "./WeekBar";

/**
 * Único punto donde se decide la persistencia. Para pasar a una API (PostgreSQL + Redis +
 * Auth) basta con sustituir este repositorio por otro que cumpla `TrainingRepository`.
 */
const store = createTrainingStore(createLocalStorageRepository(browserStorage));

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

export function OpenRepApp() {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getServerSnapshot);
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

  const weekKey = pickedWeek ?? currentWeek;
  const ready = state.ready && weekKey !== null;
  const stored = weekKey ? state.weeks[weekKey] : undefined;
  // Primera visita: se enseña una semana demo sin guardarla; se guarda al primer cambio.
  const showingDemo = ready && !stored && state.firstVisit && weekKey === currentWeek;
  const week = stored ?? (showingDemo ? DEMO_WEEK : EMPTY_WEEK);
  const accounts = muscleAccounts(week);
  // Los totales son siempre de series directas: cada serie física cuenta una sola vez, se mire
  // el mapa como se mire. La vista «Total contable» solo cambia el mapa.
  const summary = volumeSummary(volumeFor(week, "direct"));
  const mapVolume = volumeFor(week, mode);
  const mapMax = mode === "direct" ? summary.max : volumeSummary(mapVolume).max;
  const muscle = MUSCLES.find((item) => item.id === selected) ?? MUSCLES[0];

  const commit = (next: WeekData, label: string) => {
    if (!ready || !weekKey) return;
    setUndo({ weekKey, week, label });
    store.setWeek(weekKey, next);
    setAnnouncement(label);
  };

  const setVolume = (id: MuscleId, value: Reading, label: string) =>
    commit({ ...week, volume: { ...week.volume, [id]: value } }, label);

  const setGoal = (id: GoalId, field: keyof GoalEntry, value: Reading) =>
    commit(
      { ...week, goals: { ...week.goals, [id]: { ...week.goals[id], [field]: value } } },
      `Pilar actualizado (${GOAL_FIELD_LABEL[field]})`,
    );

  const applyPlan = (plan: SessionPlan, label: string) =>
    commit({ ...week, volume: applySession(week.volume, plan) }, label);

  const addExercise = (id: ExerciseId, sets: number, label: string) =>
    commit({ ...week, exercises: addExerciseSets(week.exercises, id, sets) }, label);

  const setExercise = (id: ExerciseId, sets: Reading, label: string) =>
    commit({ ...week, exercises: setExerciseSets(week.exercises, id, sets) }, label);

  const swapExercise = (from: ExerciseId, to: ExerciseId, label: string) =>
    commit({ ...week, exercises: replaceExercise(week.exercises, from, to) }, label);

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

  const status: { text: string; tone: "soft" | "ok" | "warn" } = !ready
    ? { text: "Cargando tus datos…", tone: "soft" }
    : state.blocked
      ? { text: "Cambios sin guardar: hay datos anteriores dañados", tone: "warn" }
      : state.save === "failed"
        ? { text: "No se pudo guardar en este navegador", tone: "warn" }
        : showingDemo
          ? { text: "Semana demo: se guardará cuando cambies algo", tone: "soft" }
          : state.save === "saved"
            ? { text: "Guardado en este navegador", tone: "ok" }
            : { text: "Datos de este navegador", tone: "soft" };

  return (
    <div className="mx-auto w-full max-w-6xl px-3 pb-16 pt-3 sm:px-6 sm:pt-5">
      <Header />

      <main className="mt-8 space-y-4 sm:mt-12 sm:space-y-5">
        <section className="px-1 pb-2 sm:pb-4">
          <p className="label">Seguimiento semanal · sin cuenta, en tu navegador</p>
          <h1 className="mt-3 max-w-3xl text-[clamp(2rem,4vw+1rem,3.5rem)] font-bold leading-[1.05]">
            Tu volumen de la semana, músculo a músculo.
          </h1>
          <p className="mt-4 max-w-2xl text-base leading-relaxed text-fg-soft sm:text-lg">
            Anota series efectivas sobre el mapa corporal, registra una sesión en un clic y
            compara tu semana con seis pilares de salud y recuperación. Lo que no has registrado
            no cuenta como cero.
          </p>
        </section>

        <TechPanel />

        <WeekBar
          weekKey={weekKey}
          currentWeek={currentWeek}
          ready={ready}
          status={status}
          undoLabel={undo?.label ?? null}
          onWeek={goToWeek}
          onDemo={() => commit(demoWeek(), "Semana demo cargada")}
          onBlank={() => commit(emptyWeek(), "Semana en blanco")}
          onUndo={undoLast}
        />

        {state.warning && (
          <div role="alert" className="notice flex flex-wrap items-center gap-3 p-4">
            <TriangleAlert aria-hidden className="notice-title h-5 w-5 flex-none" />
            <div className="min-w-0 flex-1 basis-64">
              <p className="notice-title text-sm font-semibold">
                {state.blocked
                  ? "Datos guardados dañados"
                  : state.migrated
                    ? "Datos de una versión anterior"
                    : "Almacenamiento no disponible"}
              </p>
              <p className="mt-1 text-sm">{state.warning}</p>
            </div>
            {state.blocked && (
              <button type="button" className="btn" onClick={() => void store.confirmOverwrite()}>
                Guardar y sustituir
              </button>
            )}
          </div>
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
              value={week.volume[muscle.id]}
              account={accounts[muscle.id]}
              max={summary.max}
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
            exercises={week.exercises}
            disabled={!ready}
            onAdd={addExercise}
            onSet={setExercise}
            onReplace={swapExercise}
          />
          <StrengthCalculator />
        </div>

        <BalancePanel goals={week.goals} disabled={!ready} onSet={setGoal} />
      </main>

      <footer className="mt-10 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-1 text-sm text-fg-soft">
        <p>
          <span className="font-semibold text-fg">OpenRep</span> · demo de seguimiento semanal
          de volumen y pilares de salud. Tus datos no salen de este navegador.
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
