"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { CheckCheck, CirclePlay, Flag, Plus, Trash2, TriangleAlert } from "lucide-react";

import { LIVE_LIMITS, pendingPlannedSets } from "@/lib/live-session";
import type { LiveDraft, PlannedExercise } from "@/lib/live-session";
import { exerciseById } from "@/lib/training-exercises";
import type { ExerciseId } from "@/lib/training-exercises";
import { wakeLockNote } from "@/lib/wake-lock";

import { ConfirmDialog } from "./live/ConfirmDialog";
import { ExerciseCard } from "./live/ExerciseCard";
import { ExercisePicker } from "./live/ExercisePicker";
import { RestTimer } from "./live/RestTimer";
import { SessionHistory } from "./live/SessionHistory";
import { isRepeatedTap } from "./live/session-tap";
import type { SessionClick, SessionTap } from "./live/session-tap";
import type { ActionOutcome, LiveSessionActions, LiveSessionState } from "./live/types";
import { useClock } from "./live/use-clock";
import { useWakeLock } from "./use-wake-lock";

export interface LiveSessionProps {
  state: LiveSessionState;
  actions: LiveSessionActions;
}

/** Un borrador `active` más viejo que esto pregunta «¿terminar o descartar?» antes de reanudarse. */
const STALE_MS = 12 * 60 * 60 * 1000;

/**
 * Diálogo de confirmación abierto. Los de descarte guardan el borrador que se enseñaba al abrirlos:
 * al confirmar se descarta ese y no el que haya guardado entonces (otra pestaña pudo cambiarlo).
 */
type Confirming =
  | { kind: "discard" | "finishing"; draftId: string; sets: number }
  | { kind: "unreadable" }
  | null;

const setsWord = (n: number) => (n === 1 ? "serie" : "series");

const doneCount = (draft: LiveDraft, exerciseId: ExerciseId) =>
  draft.sets.filter((set) => set.exerciseId === exerciseId).length;

/**
 * Ejercicio que se enseña: el elegido; si no, aquel donde se registró la última serie mientras le
 * queden series (así una recarga vuelve donde estabas); si no, el primero con series pendientes;
 * y, con todo hecho, el último.
 */
function pickActive(draft: LiveDraft, selected: ExerciseId | null): PlannedExercise | null {
  const pendingIn = (entry: PlannedExercise) => doneCount(draft, entry.exerciseId) < entry.target.sets;
  const chosen = draft.plan.find((entry) => entry.exerciseId === selected);
  if (chosen) return chosen;
  const lastId = draft.sets.at(-1)?.exerciseId;
  const resumed = draft.plan.find((entry) => entry.exerciseId === lastId && pendingIn(entry));
  return resumed ?? draft.plan.find(pendingIn) ?? draft.plan.at(-1) ?? null;
}

/**
 * Panel «Sesión en vivo», pensado primero para el móvil (320 y 390 px, blancos de 44 px).
 *
 * Es de presentación: recibe el estado y las acciones del controlador por props (`./live/types`),
 * así que se monta en `OpenRepApp` (P4b) sin más que pasarlos. Prioridades:
 *  1. registrar la serie de un toque (el botón no se desmonta, el foco no se pierde);
 *  2. el descanso siempre visible (barra fija con reloj propio, `RestTimer`);
 *  3. nada se pierde en silencio: borrador ilegible, cierre en curso y fallos se explican.
 */
export function LiveSession({ state, actions }: LiveSessionProps) {
  const { ready, draft, draftUnreadable } = state;
  const titleId = useId();
  const pickerId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const alertRef = useRef<HTMLParagraphElement>(null);
  const lastTap = useRef<SessionTap | null>(null);
  const hadFocus = useRef(false);
  const loaded = useRef(false);
  const reveal = useRef(false);

  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [selected, setSelected] = useState<ExerciseId | null>(null);
  const [picking, setPicking] = useState(false);
  const [confirming, setConfirming] = useState<Confirming>(null);
  const [staleSeen, setStaleSeen] = useState<string | null>(null);

  const phase = !ready
    ? "loading"
    : draftUnreadable
      ? "unreadable"
      : !draft
        ? "idle"
        : draft.status === "finishing"
          ? "finishing"
          : "active";

  const wake = useWakeLock(phase === "active");
  // Sin latido: solo para saber si el borrador es viejo al abrir o al volver a la pestaña.
  const now = useClock(null);

  // La referencia pertenece a la sesión. Sobrevive a la sustitución del botón y al
  // desmontaje de la barra. El teclado y los lectores de pantalla no tienen punto de toque.
  const sessionClick: SessionClick = (event, control, action) => {
    const tap = {
      control,
      at: performance.now(),
      point: event.detail === 0 ? null : { x: event.clientX, y: event.clientY },
    };
    if (isRepeatedTap(lastTap.current, tap)) return;
    lastTap.current = tap;
    action();
  };

  // Si el aviso no cabe junto al botón, se revela sin quitarle el foco de reintento.
  useLayoutEffect(() => {
    if (error) alertRef.current?.scrollIntoView({ block: "nearest" });
  }, [error]);

  // Si el elemento enfocado desaparece (quitar una serie, terminar…) el foco cae al <body>: se
  // devuelve al botón de registrar o, si no hay, al título del panel.
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const active = document.activeElement;
    if (hadFocus.current && (active === null || active === document.body)) {
      const target = panel.querySelector<HTMLElement>("[data-live-set-button]") ?? headingRef.current;
      target?.focus();
    }
    hadFocus.current = !!active && panel.contains(active);
  });

  const run = (action: () => ActionOutcome | Promise<ActionOutcome>, onSuccess?: () => void) => {
    setError(null);
    let outcome: ActionOutcome | Promise<ActionOutcome>;
    try {
      outcome = action();
    } catch {
      setError("No se ha podido completar la acción.");
      return;
    }
    Promise.resolve(outcome).then(
      (result) => {
        if (result && typeof result === "object" && result.ok === false) setError(result.error);
        else onSuccess?.();
      },
      () => setError("No se ha podido completar la acción."),
    );
  };

  const focusSetButton = () => {
    const panel = panelRef.current;
    const button = panel?.querySelector<HTMLElement>("[data-live-set-button]") ??
      panel?.querySelector<HTMLElement>("[data-guide-toggle]");
    button?.focus({ preventScroll: true });
  };

  const active = draft && phase === "active" ? pickActive(draft, selected) : null;
  const stale =
    phase === "active" &&
    draft !== null &&
    now > 0 &&
    now - Date.parse(draft.startedAt) > STALE_MS &&
    staleSeen !== draft.id;
  const note = wakeLockNote(wake);
  const errorNotice = error && (
    <p ref={alertRef} role="alert" className={`live-message live-message-error scroll-mb-3 ${active ? "mt-0" : ""}`}>
      <TriangleAlert aria-hidden className="mt-0.5 h-4 w-4 flex-none" />
      <span>{error}</span>
    </p>
  );

  const sets = draft?.sets.length ?? 0;
  const pending = draft ? pendingPlannedSets(draft) : 0;

  /** Sin series se descarta al momento; con series se pregunta antes, recordando qué borrador era. */
  const discardDraft = (draftId: string) =>
    sets > 0 ? setConfirming({ kind: "discard", draftId, sets }) : run(() => actions.discard(draftId));

  const restEntry = draft?.rest ? draft.plan.find((entry) => entry.exerciseId === draft.rest?.exerciseId) : undefined;

  // Solo nos desplazamos al reanudar, al elegir un ejercicio o al abrir el enlace a la sesión.
  // Los cambios de otra pestaña y los enlaces a otros paneles respetan la posición de lectura.
  useLayoutEffect(() => {
    if (!ready) return;
    const direct = location.hash === "#entrenamiento";
    const resume = draft && !location.hash && !location.search && matchMedia("(max-width: 639px)").matches;
    if (reveal.current || (!loaded.current && (direct || resume))) {
      panelRef.current?.focus({ preventScroll: true });
      panelRef.current?.scrollIntoView();
    }
    loaded.current = true;
    reveal.current = false;
  }, [ready, draft, selected, stale]);

  const controls = draft && (
    <>
      {draft.plan.length > 1 && (
        <nav aria-label="Ejercicios de la sesión" className="mt-4">
          <ul className="live-plan">
            {draft.plan.map((entry) => {
              const name = exerciseById(entry.exerciseId)?.name ?? entry.exerciseId;
              const count = doneCount(draft, entry.exerciseId);
              const current = entry.exerciseId === active?.exerciseId;
              return (
                <li key={entry.exerciseId}>
                  <button
                    type="button"
                    className="live-plan-btn"
                    aria-current={current ? "true" : undefined}
                    aria-label={`${name}: ${count} de ${entry.target.sets} ${setsWord(entry.target.sets)}`}
                    onClick={() => {
                      if (current) panelRef.current?.scrollIntoView();
                      else reveal.current = true;
                      setSelected(entry.exerciseId);
                      setPicking(false);
                    }}
                  >
                    <span className="min-w-0 flex-1 truncate">{name}</span>
                    <span className="num flex-none text-fg-soft">
                      {count}/{entry.target.sets}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>
      )}

      <div className="mt-4">
        {draft.plan.length === 0 ? (
          <>
            <p className="text-sm font-semibold">Elige tu primer ejercicio</p>
            <ExercisePicker
              inPlan={[]}
              full={false}
              marks={state.marks}
              marksReady={state.marksReady}
              onAdd={(exerciseId, target) => {
                reveal.current = true;
                setSelected(exerciseId);
                run(() => actions.addExercise(exerciseId, target));
              }}
            />
            <button type="button" className="btn live-touch mt-3 w-full" onClick={() => discardDraft(draft.id)}>
              Cancelar sesión
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="btn live-touch w-full"
              aria-expanded={picking}
              aria-controls={pickerId}
              onClick={() => setPicking((open) => !open)}
            >
              <Plus aria-hidden className="h-4 w-4" />
              {picking ? "Cerrar" : "Añadir ejercicio"}
            </button>
            <div id={pickerId} hidden={!picking} className="mt-3">
              {picking && (
                <ExercisePicker
                  inPlan={draft.plan.map((entry) => entry.exerciseId)}
                  full={draft.plan.length >= LIVE_LIMITS.planMax}
                  marks={state.marks}
                  marksReady={state.marksReady}
                  onAdd={(exerciseId, target) => {
                    reveal.current = true;
                    setSelected(exerciseId);
                    setPicking(false);
                    run(() => actions.addExercise(exerciseId, target));
                  }}
                />
              )}
            </div>
          </>
        )}
      </div>

      {draft.plan.length > 0 && (
        <div className="mt-5 space-y-2 border-t border-[color:var(--panel-border)] pt-4">
          {pending > 0 && (
            <button
              type="button"
              className="btn live-touch w-full"
              onClick={() => run(() => actions.completeAsPlanned())}
            >
              <CheckCheck aria-hidden className="h-4 w-4" />
              Completar como planificado (+{pending} {setsWord(pending)})
            </button>
          )}
          <button
            type="button"
            className="btn btn-primary live-touch w-full"
            aria-disabled={sets === 0}
            aria-describedby={sets === 0 ? `${pickerId}-hint` : undefined}
            onClick={() => {
              if (sets === 0) {
                setError("Registra al menos una serie antes de terminar.");
                return;
              }
              run(() => actions.finish());
            }}
          >
            <Flag aria-hidden className="h-4 w-4" />
            Terminar sesión ({sets} {setsWord(sets)})
          </button>
          {sets === 0 && (
            <p id={`${pickerId}-hint`} className="text-xs text-fg-soft">
              Terminar guarda solo las series hechas.
            </p>
          )}
          <button
            type="button"
            className="btn live-touch w-full"
            onClick={() => discardDraft(draft.id)}
          >
            <Trash2 aria-hidden className="h-4 w-4" />
            Descartar sesión
          </button>
        </div>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1">
        {wake === "active" && (
          <span className="tag" data-tone="ok">
            Pantalla encendida
          </span>
        )}
        {note && <p className="text-xs text-fg-soft">{note}</p>}
      </div>
      <p className="mt-2 text-xs leading-snug text-fg-soft">
        Se suma al mapa al terminar; no lo anotes también a mano.
      </p>
    </>
  );

  return (
    <>
      <section
        id="entrenamiento"
        ref={panelRef}
        tabIndex={-1}
        data-workout={!!active || undefined}
        data-rest={(!stale && !!draft?.rest) || undefined}
        aria-labelledby={titleId}
        aria-busy={phase === "loading" || state.finishing === "sending"}
        className={`panel live-panel sm:p-6 ${active ? "" : "p-4"}`}
      >
        <div className={active ? "sr-only" : undefined}>
          <p className="label">Sesión en vivo</p>
          <h2 id={titleId} ref={headingRef} tabIndex={-1} className="mt-1 text-xl font-semibold">
            Registra cada serie de un toque
          </h2>
        </div>

        {/* Anuncios: altas de serie y estado; la cuenta atrás del descanso no pasa por aquí. */}
        <p className="sr-only" role="status" aria-live="polite">
          {announcement}
        </p>
        {state.message && (
          <p role="status" className="live-message">
            {state.message}
          </p>
        )}
        {(!active || stale) && errorNotice}

        {phase === "loading" && <p className="mt-3 text-sm text-fg-soft">Cargando la sesión…</p>}

        {phase === "unreadable" && (
          <div className="notice mt-4 p-4">
            <p className="notice-title text-sm font-semibold">Hay una sesión guardada que no se puede leer</p>
            <p className="mt-1 text-sm text-fg-soft">
              Está en este navegador y esta versión no la entiende. No se toca hasta que decidas: no puedes
              empezar otra sesión mientras tanto.
            </p>
            <button type="button" className="btn live-touch mt-3" onClick={() => setConfirming({ kind: "unreadable" })}>
              <Trash2 aria-hidden className="h-4 w-4" />
              Descartarla
            </button>
          </div>
        )}

        {phase === "idle" && (
          <div className="mt-3">
            <p className="text-sm leading-relaxed text-fg-soft">
              Elige tus ejercicios y toca «Registrar serie» para iniciar el descanso. Al terminar, las
              series se suman al mapa una sola vez. Funciona sin conexión.
            </p>
            <button
              type="button"
              className="btn btn-primary live-start"
              onClick={() => {
                setSelected(null);
                setPicking(false);
                reveal.current = true;
                run(() => actions.start());
              }}
            >
              <CirclePlay aria-hidden className="h-5 w-5" />
              Empezar sesión
            </button>
          </div>
        )}

        {phase === "active" && draft && (
          <div className={active ? undefined : "mt-3"}>
            {stale && (
              <div className="notice mt-4 p-4" role="group" aria-label="Sesión antigua">
                <p className="notice-title text-sm font-semibold">Esta sesión empezó hace más de 12 horas</p>
                <p className="mt-1 text-sm text-fg-soft">¿La terminas o la descartas?</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {sets > 0 && (
                    <button type="button" className="btn btn-primary live-touch" onClick={() => run(() => actions.finish())}>
                      Terminar
                    </button>
                  )}
                  <button type="button" className="btn live-touch" onClick={() => discardDraft(draft.id)}>
                    Descartar
                  </button>
                  <button type="button" className="btn live-touch" onClick={() => { reveal.current = true; setStaleSeen(draft.id); }}>
                    Seguir con ella
                  </button>
                </div>
              </div>
            )}

            <div hidden={stale}>
              {active ? (
                <ExerciseCard
                  key={`${draft.id}-${active.exerciseId}`}
                  entry={active}
                  draft={draft}
                  mark={state.marks[active.exerciseId] ?? null}
                  marksReady={state.marksReady}
                  actions={actions}
                  run={run}
                  sessionClick={sessionClick}
                  errorNotice={!stale && errorNotice}
                  onError={setError}
                  onSetChange={(message) => {
                    setAnnouncement(message);
                    setSelected(active.exerciseId);
                  }}
                >
                  {controls}
                </ExerciseCard>
              ) : controls}
            </div>

            {/* Hueco para que la barra de descanso fija no tape los últimos controles. */}
            {draft.rest && <div className="live-rest-spacer" aria-hidden />}
          </div>
        )}

        {phase === "finishing" && draft && (
          <div className="mt-3">
            {state.finishing === "failed" ? (
              <div className="notice p-4" role="alert">
                <p className="notice-title text-sm font-semibold">No se ha podido guardar la sesión</p>
                <p className="mt-1 text-sm text-fg-soft">
                  Tus {draft.frozen?.sets.length ?? sets} {setsWord(draft.frozen?.sets.length ?? sets)} siguen en este
                  dispositivo.
                  {!state.finishIssue || state.finishIssue === "unavailable" || state.finishIssue === "unauthorized"
                    ? " Se reintenta al volver la conexión o al entrar de nuevo, o puedes hacerlo ahora."
                    : ""}
                </p>
              </div>
            ) : (
              <p className="text-sm text-fg-soft" role="status">
                Guardando la sesión ({draft.frozen?.sets.length ?? sets} {setsWord(draft.frozen?.sets.length ?? sets)})…
              </p>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                className="btn btn-primary live-touch"
                aria-disabled={state.finishing === "sending"}
                onClick={() => {
                  if (state.finishing !== "sending") run(() => actions.retry());
                }}
              >
                Reintentar
              </button>
              <button type="button" className="btn live-touch" onClick={() => setConfirming({ kind: "finishing", draftId: draft.id, sets })}>
                Descartar del navegador
              </button>
            </div>
          </div>
        )}

        {ready && state.historyBlocked && (
          <div className="notice mt-4 p-4">
            <p className="notice-title text-sm font-semibold">El historial de este navegador está dañado</p>
            <p className="mt-1 text-sm text-fg-soft">
              Se enseña lo que se puede leer y no se guarda nada nuevo hasta que lo repares. «Guardar y
              sustituir» hace antes una copia del texto original.
            </p>
            <button type="button" className="btn live-touch mt-3" onClick={() => run(() => actions.confirmReplaceHistory())}>
              Guardar y sustituir
            </button>
          </div>
        )}

        {ready && phase !== "unreadable" && (
          <SessionHistory
            week={state.week}
            sessions={state.weekSessions}
            ready={state.sessionsReady}
            offline={state.sessionsOffline}
            onVoid={(id) => {
              run(() => actions.voidSession(id));
              setAnnouncement("Sesión anulada.");
            }}
          />
        )}

        {confirming?.kind === "discard" && (
          <ConfirmDialog
            title="¿Descartar la sesión?"
            confirmLabel="Descartar sesión"
            onCancel={() => setConfirming(null)}
            onConfirm={() => {
              const { draftId } = confirming;
              setConfirming(null);
              run(() => actions.discard(draftId));
            }}
          >
            <p>
              Se pierden las {confirming.sets} {setsWord(confirming.sets)} registradas y no se suma nada al mapa.
            </p>
          </ConfirmDialog>
        )}
        {confirming?.kind === "unreadable" && (
          <ConfirmDialog
            title="¿Descartar la sesión ilegible?"
            confirmLabel="Descartarla"
            onCancel={() => setConfirming(null)}
            onConfirm={() => {
              setConfirming(null);
              run(() => actions.discardUnreadable());
            }}
          >
            <p>Se borra de este navegador y no se puede recuperar.</p>
          </ConfirmDialog>
        )}
        {confirming?.kind === "finishing" && (
          <ConfirmDialog
            title="¿Descartar del navegador?"
            confirmLabel="Descartar"
            onCancel={() => setConfirming(null)}
            onConfirm={() => {
              const { draftId } = confirming;
              setConfirming(null);
              run(() => actions.discard(draftId));
            }}
          >
            <p>
              Puede que la sesión ya se haya guardado: si es así, la verás en «Sesiones de esta semana». Si no,
              se pierde.
            </p>
          </ConfirmDialog>
        )}
      </section>

      {/* Fuera del panel: `.panel` usa backdrop-filter y haría que `position: fixed` se midiera
          contra el panel y no contra la pantalla. El envoltorio `contents` evita además que el
          `space-y-*` de `main` le ponga un margen a la barra fija. */}
      {draft?.rest && phase === "active" && !stale && (
        <div className="contents">
          <RestTimer
            rest={draft.rest}
            exerciseName={exerciseById(draft.rest.exerciseId)?.name ?? draft.rest.exerciseId}
            plannedSec={restEntry?.target.restSec ?? null}
            onExtend={(event) => sessionClick(event, "extend", () => run(() => actions.extendRest()))}
            onSkip={(event) => sessionClick(event, "skip", () => {
              run(() => actions.skipRest());
              focusSetButton();
            })}
          />
        </div>
      )}
    </>
  );
}
