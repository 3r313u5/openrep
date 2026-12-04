/**
 * OpenRep · controlador de la sesión en vivo (uno por ámbito).
 *
 * Une el dominio puro (`live-session.ts`), el borrador del navegador (`live-draft.ts`) y un
 * `SessionRepository` (local o de la cuenta). Es observable y compatible con
 * `useSyncExternalStore`: el estado de servidor es fijo (`ready: false`), así que el HTML
 * prerenderizado y la primera pasada del cliente coinciden; los datos reales entran después de
 * hidratar, cuando React se suscribe.
 *
 * Reglas (contrato §5 e invariantes):
 *  - El controlador solo lee, escribe y borra el borrador **de su ámbito** (`local` o `u:<id>`).
 *  - Cada cambio del borrador es lectura, modificación y escritura síncronas sobre el
 *    almacenamiento (`updateDraft`), no sobre la memoria: dos pestañas no se pisan series.
 *  - Un solo envío a la vez por sesión: un segundo `finish()` devuelve la misma promesa (K1).
 *  - Cada reintento envía **la misma carga congelada**. Los reintentos salen de eventos (`online`,
 *    volver a la pestaña, cargar la página con un borrador `finishing`) o del botón; no hay
 *    temporizadores.
 *  - Un fallo que no garantiza que no se guardó nada deja el borrador congelado; solo `invalid` y
 *    `limit` (transacción revertida) lo devuelven a `active`.
 *  - Nada de esto toca las semanas ni `openrep.v2` (I6).
 *  - Tras guardar o anular una sesión se avisa a las otras pestañas del **mismo ámbito** con una
 *    señal sin datos (`signalKey`); al recibirla, y al volver a ser visible, se releen sesiones y
 *    marcas. Las lecturas llevan número de secuencia: una respuesta vieja no pisa una nueva.
 */

import { clearDraft, draftKey, readDraft, signalKey, updateDraft } from "./live-draft.ts";
import type { LiveStorage } from "./live-draft.ts";
import {
  DEFAULT_TARGET,
  addExercise as domainAddExercise,
  completeAsPlanned as domainCompleteAsPlanned,
  extendRest as domainExtendRest,
  freezeDraft,
  mergeMarks,
  newSessionId,
  nextSetValues,
  recordSet as domainRecordSet,
  removeExercise as domainRemoveExercise,
  removeSet as domainRemoveSet,
  setTarget as domainSetTarget,
  skipRest as domainSkipRest,
  startDraft,
  unfreezeDraft,
} from "./live-session.ts";
import type {
  CompletedSession,
  DraftScope,
  Instant,
  LiveDraft,
  LiveResult,
  Marks,
  SessionTarget,
  SetValues,
} from "./live-session.ts";
import { SESSIONS_KEY } from "./session-repository.ts";
import type { CompleteResult, SessionRepository } from "./session-repository.ts";
import type { ExerciseId } from "./training-exercises.ts";
import { weekFromInput } from "./training-model.ts";

/** Fase del envío: `failed` quiere decir que la sesión sigue congelada y pendiente de reintento. */
export type FinishPhase = "idle" | "sending" | "failed";
/** Por qué quedó pendiente la sesión congelada; lo usa la interfaz para ofrecer la acción adecuada. */
export type FinishIssue = "unavailable" | "blocked" | "mismatch" | "unauthorized" | "conflict";

export interface LiveState {
  /** `false` hasta que se ha leído el borrador la primera vez. */
  ready: boolean;
  draft: LiveDraft | null;
  /** Hay un borrador guardado que esta versión no entiende: no se sobrescribe hasta descartarlo. */
  draftUnreadable: boolean;
  /** Semana que muestra la interfaz (`showWeek`). */
  week: string | null;
  /** Sesiones completadas de esa semana (las que suma el mapa). */
  weekSessions: CompletedSession[];
  /** Se han podido leer las sesiones de `week`. Gobierna el modo demo (I9). */
  sessionsReady: boolean;
  /** No se pudieron leer las sesiones (sin conexión o sin sesión): el mapa va sin ellas. */
  sessionsOffline: boolean;
  /** El historial local no se puede leer: se muestra lo válido y no se escribe. */
  historyBlocked: boolean;
  marks: Marks;
  marksReady: boolean;
  finishing: FinishPhase;
  finishIssue: FinishIssue | null;
  /** Aviso para mostrar tal cual; cadena vacía si no hay. */
  message: string;
}

export const INITIAL_LIVE_STATE: LiveState = Object.freeze({
  ready: false,
  draft: null,
  draftUnreadable: false,
  week: null,
  weekSessions: Object.freeze([]) as unknown as CompletedSession[],
  sessionsReady: false,
  sessionsOffline: false,
  historyBlocked: false,
  marks: Object.freeze({}) as Marks,
  marksReady: false,
  finishing: "idle",
  finishIssue: null,
  message: "",
});

export type ActionResult = { ok: true } | { ok: false; error: string };

/** Origen de los eventos `storage` y `online` (en el navegador, `window`). */
export type LiveEvents = Pick<EventTarget, "addEventListener" | "removeEventListener">;
/** Origen de `visibilitychange` (en el navegador, `document`). */
export type LiveDocument = LiveEvents & { visibilityState?: string };

export interface LiveControllerOptions {
  scope: DraftScope;
  /** `null` si el navegador no deja usar `localStorage`: el borrador dura solo esta visita. */
  storage: LiveStorage | null;
  repository: SessionRepository;
  /** `undefined` = `window` del navegador, si existe; `null` = no se escucha nada. */
  events?: LiveEvents | null;
  doc?: LiveDocument | null;
  now?: () => Instant;
  newId?: () => string;
}

export interface LiveController {
  readonly scope: DraftScope;
  subscribe(listener: () => void): () => void;
  getSnapshot(): LiveState;
  getServerSnapshot(): LiveState;
  /** Lee el borrador, reintenta un envío pendiente y carga sesiones y marcas. Idempotente mientras carga. */
  load(): Promise<void>;
  /** Fija la semana que se muestra y carga sus sesiones. */
  showWeek(weekMonday: string): Promise<void>;
  start(): ActionResult;
  addExercise(exerciseId: ExerciseId, target?: SessionTarget): ActionResult;
  removeExercise(exerciseId: ExerciseId): ActionResult;
  setTarget(exerciseId: ExerciseId, target: SessionTarget): ActionResult;
  /** Sin `values`, registra los de `nextSetValues` (un toque). */
  recordSet(exerciseId: ExerciseId, values?: SetValues): ActionResult;
  removeSet(index: number): ActionResult;
  extendRest(): ActionResult;
  skipRest(): ActionResult;
  /** Rellena lo pendiente con el objetivo y termina, todo en una llamada. */
  completeAsPlanned(): Promise<ActionResult>;
  /** Congela la carga y la envía. Un segundo `finish()` mientras hay uno en curso devuelve la misma promesa. */
  finish(): Promise<ActionResult>;
  /** Reenvía la misma carga congelada. */
  retry(): Promise<ActionResult>;
  /**
   * Descarta el borrador `draftId` del ámbito (la confirmación es cosa de la interfaz). Si lo
   * guardado ya es otro borrador (otra pestaña terminó y empezó otro), no se toca y da error.
   */
  discard(draftId: string): ActionResult;
  /** Descarta un borrador ilegible (acción explícita). */
  discardUnreadable(): ActionResult;
  voidSession(id: string): Promise<ActionResult>;
  /** La persona acepta sustituir un historial local ilegible; después se reintenta el envío pendiente. */
  confirmReplaceHistory(): Promise<ActionResult>;
  /** Se resuelve cuando no queda trabajo en segundo plano. Para tests y apagados ordenados. */
  whenIdle(): Promise<void>;
}

const ok = (): ActionResult => ({ ok: true });
const fail = (error: string): ActionResult => ({ ok: false, error });

const TEXT_NO_SESSION = "No hay ninguna sesión en curso.";
const TEXT_UNREADABLE = "La sesión guardada en este navegador no se puede leer. Descártala para empezar otra.";
const TEXT_UNAVAILABLE = "No se ha podido guardar el borrador en este navegador.";
const TEXT_INVALID = "No se ha podido guardar el cambio.";
const TEXT_SENDING = "Se está guardando la sesión.";
const TEXT_MISMATCH = "La sesión es de otra cuenta: se conserva aquí hasta que vuelvas a entrar con la suya.";
const TEXT_CONFLICT =
  "Ya hay guardada otra versión de esta sesión. Se conserva la que había; puedes descartar la de este navegador.";
const TEXT_UNAUTHORIZED = "Tu sesión ha caducado. La sesión en vivo se guardará cuando vuelvas a entrar con tu cuenta.";
const TEXT_MEMORY = "Este navegador no permite guardar el borrador: durará solo esta visita.";
const TEXT_DISCARD_CHANGED = "La sesión en curso ha cambiado en otra pestaña: no se ha descartado. Revísala antes de descartarla.";

const reasonText = (reason: "unreadable" | "unavailable" | "invalid"): string =>
  reason === "unreadable" ? TEXT_UNREADABLE : reason === "unavailable" ? TEXT_UNAVAILABLE : TEXT_INVALID;

/** Almacenamiento en memoria para cuando el navegador no deja usar `localStorage`. */
function createMemoryStorage(): LiveStorage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, String(value)),
    removeItem: (key) => void values.delete(key),
  };
}

const browserEvents = (): LiveEvents | null => (typeof window === "undefined" ? null : window);
const browserDocument = (): LiveDocument | null => (typeof document === "undefined" ? null : document);

const sortSessions = (list: CompletedSession[]): CompletedSession[] =>
  [...list].sort((a, b) =>
    a.startedAt === b.startedAt ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.startedAt < b.startedAt ? -1 : 1,
  );

export function createLiveController(options: LiveControllerOptions): LiveController {
  const { scope, repository } = options;
  const memoryOnly = options.storage === null || options.storage === undefined;
  const storage: LiveStorage = options.storage ?? createMemoryStorage();
  const events = options.events === undefined ? browserEvents() : options.events;
  const doc = options.doc === undefined ? browserDocument() : options.doc;
  const now = options.now ?? (() => Date.now());
  const newId = options.newId ?? (() => newSessionId());

  let state: LiveState = INITIAL_LIVE_STATE;
  const listeners = new Set<() => void>();
  /** Envío en curso (uno solo). */
  let inflight: Promise<ActionResult> | null = null;
  let loading: Promise<void> | null = null;
  /** Cada lectura de sesiones o marcas lleva un número: una respuesta vieja no pisa una nueva. */
  let weekSeq = 0;
  let marksSeq = 0;
  const background = new Set<Promise<unknown>>();

  const emit = (patch: Partial<LiveState>) => {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  };

  const track = <T>(promise: Promise<T>): Promise<T> => {
    background.add(promise);
    const done = () => void background.delete(promise);
    promise.then(done, done);
    return promise;
  };

  // ───────────────────────────── Borrador ─────────────────────────────

  /** Pone en el estado lo que hay guardado ahora mismo para este ámbito. */
  const syncDraft = () => {
    const read = readDraft(storage, scope);
    if (state.ready && state.draftUnreadable === read.unreadable && JSON.stringify(state.draft) === JSON.stringify(read.draft)) return;
    emit({ ready: true, draft: read.draft, draftUnreadable: read.unreadable });
  };

  /** Edita el borrador activo: lectura, modificación y escritura síncronas. */
  const mutate = (edit: (draft: LiveDraft) => LiveResult): ActionResult => {
    let error = "";
    const result = updateDraft(storage, scope, (current) => {
      if (current === null) {
        error = TEXT_NO_SESSION;
        return current;
      }
      const next = edit(current);
      if (!next.ok) {
        error = next.error;
        return current;
      }
      return next.draft;
    });
    if (!result.ok) return fail(reasonText(result.reason));
    if (error) {
      syncDraft();
      return fail(error);
    }
    emit({ ready: true, draft: result.draft, draftUnreadable: false, message: "" });
    return ok();
  };

  // ───────────────────────────── Lectura de sesiones y marcas ─────────────────────────────

  const loadWeekSessions = async (): Promise<void> => {
    const week = state.week;
    if (week === null) return;
    const seq = ++weekSeq;
    const result = await repository.loadWeek(week);
    if (seq !== weekSeq || state.week !== week) return;
    if (result.ok) {
      emit({
        weekSessions: sortSessions(result.sessions),
        sessionsReady: true,
        sessionsOffline: false,
        historyBlocked: result.blocked,
      });
    } else {
      emit({
        sessionsReady: false,
        sessionsOffline: true,
        historyBlocked: result.reason === "blocked" ? true : state.historyBlocked,
      });
    }
  };

  const loadMarks = async (): Promise<void> => {
    const seq = ++marksSeq;
    const result = await repository.loadMarks();
    if (seq !== marksSeq) return;
    if (result.ok) {
      emit({ marks: result.marks, marksReady: true, historyBlocked: state.historyBlocked || result.blocked });
    }
  };

  const refresh = (): Promise<void> => track(Promise.all([loadWeekSessions(), loadMarks()]).then(() => undefined));

  /**
   * Avisa a las otras pestañas de este ámbito de que sus sesiones y marcas están viejas. Solo un
   * valor que cambia (sin datos); si no se puede escribir, las demás revalidan al volver a verse.
   */
  const signalOthers = () => {
    if (memoryOnly) return;
    try {
      storage.setItem(signalKey(scope), `${now()}-${Math.random().toString(36).slice(2, 10)}`);
    } catch {
      // Sin aviso: no es un dato, solo una invalidación.
    }
  };

  // ───────────────────────────── Envío ─────────────────────────────

  /** Deja el borrador `finishing` como estaba y anota por qué sigue pendiente. */
  const pending = (issue: FinishIssue, message: string): ActionResult => {
    syncDraft();
    emit({
      finishing: "failed",
      finishIssue: issue,
      message,
      historyBlocked: issue === "blocked" ? true : state.historyBlocked,
    });
    return fail(message);
  };

  const settle = (frozen: CompletedSession, result: CompleteResult): ActionResult => {
    if (result.ok) {
      // Solo se borra este borrador: otra pestaña pudo terminarlo y empezar otro.
      updateDraft(storage, scope, (current) => (current !== null && current.id === frozen.id ? null : current));
      const after = readDraft(storage, scope);
      const known = state.weekSessions.some((session) => session.id === frozen.id);
      weekSeq += 1;
      marksSeq += 1;
      emit({
        draft: after.draft,
        draftUnreadable: after.unreadable,
        weekSessions:
          state.week === frozen.weekMonday && !known ? sortSessions([...state.weekSessions, frozen]) : state.weekSessions,
        marks: mergeMarks(state.marks, frozen),
        finishing: "idle",
        finishIssue: null,
        message: "",
        historyBlocked: false,
      });
      signalOthers();
      void refresh();
      return ok();
    }
    switch (result.reason) {
      case "invalid":
      case "limit": {
        // El servidor revirtió todo: no se guardó nada, así que la persona puede corregir la sesión.
        updateDraft(storage, scope, (current) => {
          if (current === null || current.id !== frozen.id || current.status !== "finishing") return current;
          const back = unfreezeDraft(current);
          return back.ok ? back.draft : current;
        });
        syncDraft();
        emit({ finishing: "idle", finishIssue: null, message: result.message });
        return fail(result.message);
      }
      case "mismatch":
        return pending("mismatch", TEXT_MISMATCH);
      case "unauthorized":
        return pending("unauthorized", TEXT_UNAUTHORIZED);
      case "conflict":
        return pending("conflict", TEXT_CONFLICT);
      case "blocked":
        return pending("blocked", result.message);
      default:
        // `unavailable` y cualquier otra: puede que sí se guardara, así que se reenvía la misma carga.
        return pending("unavailable", result.message);
    }
  };

  /** Envía la carga congelada del borrador. Un solo envío a la vez: el segundo recibe la misma promesa. */
  const send = (draft: LiveDraft): Promise<ActionResult> => {
    if (inflight) return inflight;
    const frozen = draft.frozen;
    if (draft.status !== "finishing" || frozen === null) return Promise.resolve(fail(TEXT_NO_SESSION));
    const run = (async (): Promise<ActionResult> => {
      let result: CompleteResult;
      try {
        result = await repository.complete(frozen);
      } catch {
        result = { ok: false, reason: "unavailable", message: TEXT_UNAVAILABLE };
      }
      return settle(frozen, result);
    })().finally(() => {
      inflight = null;
    });
    // `inflight` se fija antes de avisar a nadie: un oyente que llame a `finish()` recibe esta promesa.
    inflight = track(run);
    emit({ finishing: "sending", finishIssue: null, message: "" });
    return run;
  };

  /**
   * Congela (si hace falta) y envía. `prepare` retoca el borrador antes de congelarlo; si ya estaba
   * congelado, se reenvía tal cual: la carga no cambia entre intentos.
   */
  const begin = (prepare: (draft: LiveDraft) => LiveResult): Promise<ActionResult> => {
    if (inflight) return inflight;
    const moment = now();
    let error = "";
    const result = updateDraft(storage, scope, (current) => {
      if (current === null) {
        error = TEXT_NO_SESSION;
        return current;
      }
      if (current.status === "finishing") return current;
      const prepared = prepare(current);
      const frozen = prepared.ok ? freezeDraft(prepared.draft, moment) : prepared;
      if (!frozen.ok) {
        error = frozen.error;
        return current;
      }
      return frozen.draft;
    });
    if (!result.ok) return Promise.resolve(fail(reasonText(result.reason)));
    if (error || result.draft === null) {
      syncDraft();
      return Promise.resolve(fail(error || TEXT_NO_SESSION));
    }
    emit({ ready: true, draft: result.draft, draftUnreadable: false });
    return send(result.draft);
  };

  /** ¿Se puede reintentar sin que la persona haga nada? No si falta una decisión suya. */
  const autoRetryable = (): boolean =>
    state.finishIssue === null || state.finishIssue === "unavailable" || state.finishIssue === "unauthorized";

  const autoRetry = (): Promise<ActionResult | null> => {
    const draft = state.draft;
    if (inflight || !draft || draft.status !== "finishing" || !autoRetryable()) return Promise.resolve(null);
    return send(draft);
  };

  // ───────────────────────────── Carga y eventos ─────────────────────────────

  const load = (): Promise<void> => {
    if (loading) return loading;
    const run = (async () => {
      await null; // la primera emisión nunca ocurre dentro de `subscribe`
      syncDraft();
      if (memoryOnly && state.message === "") emit({ message: TEXT_MEMORY });
      await Promise.all([autoRetry(), loadWeekSessions(), loadMarks()]);
    })().finally(() => {
      loading = null;
    });
    loading = track(run);
    return loading;
  };

  const onStorage = (event: Event) => {
    const key = (event as StorageEvent).key;
    if (key === null || key === draftKey(scope)) syncDraft();
    if (key === null || key === SESSIONS_KEY || key === signalKey(scope)) void refresh();
  };

  /**
   * Vuelve la conexión o la pestaña: se reintenta el envío pendiente y la lectura que falló. Al
   * volver a ser visible se releen siempre sesiones y marcas: otra pestaña u otro dispositivo pudo
   * guardar o anular algo mientras tanto (sin temporizadores: solo el evento).
   */
  const onWake = (revalidate: boolean) => {
    if (!state.ready) return;
    void track(autoRetry());
    if (revalidate || state.sessionsOffline || !state.marksReady) void refresh();
  };
  const onOnline = () => onWake(false);
  const onVisibility = () => {
    if (doc?.visibilityState === "visible") onWake(true);
  };

  // ───────────────────────────── Controlador ─────────────────────────────

  return {
    scope,

    subscribe(listener) {
      if (listeners.size === 0) {
        events?.addEventListener("storage", onStorage);
        events?.addEventListener("online", onOnline);
        doc?.addEventListener("visibilitychange", onVisibility);
        void load();
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          events?.removeEventListener("storage", onStorage);
          events?.removeEventListener("online", onOnline);
          doc?.removeEventListener("visibilitychange", onVisibility);
        }
      };
    },
    getSnapshot: () => state,
    getServerSnapshot: () => INITIAL_LIVE_STATE,
    load,

    showWeek(weekMonday) {
      if (weekFromInput(weekMonday) !== weekMonday || state.week === weekMonday) return Promise.resolve();
      weekSeq += 1; // lo que venga de la semana anterior ya no sirve
      emit({ week: weekMonday, weekSessions: [], sessionsReady: false, sessionsOffline: false });
      return track(loadWeekSessions());
    },

    start() {
      let existed = false;
      const result = updateDraft(storage, scope, (current) => {
        if (current !== null) {
          existed = true;
          return current;
        }
        return startDraft({ id: newId(), scope, now: now() });
      });
      if (!result.ok) return fail(reasonText(result.reason));
      if (existed) {
        syncDraft();
        return fail("Ya hay una sesión en curso.");
      }
      emit({ ready: true, draft: result.draft, draftUnreadable: false, message: "", finishing: "idle", finishIssue: null });
      return ok();
    },

    addExercise(exerciseId, target) {
      return mutate((draft) =>
        domainAddExercise(draft, exerciseId, target ?? state.marks[exerciseId]?.target ?? DEFAULT_TARGET),
      );
    },
    removeExercise: (exerciseId) => mutate((draft) => domainRemoveExercise(draft, exerciseId)),
    setTarget: (exerciseId, target) => mutate((draft) => domainSetTarget(draft, exerciseId, target)),
    recordSet(exerciseId, values) {
      const moment = now();
      return mutate((draft) => domainRecordSet(draft, exerciseId, values ?? nextSetValues(draft, exerciseId), moment));
    },
    removeSet: (index) => mutate((draft) => domainRemoveSet(draft, index)),
    extendRest() {
      const moment = now();
      return mutate((draft) => ({ ok: true, draft: domainExtendRest(draft, moment) }));
    },
    skipRest: () => mutate((draft) => ({ ok: true, draft: domainSkipRest(draft) })),

    completeAsPlanned() {
      const moment = now();
      return begin((draft) => domainCompleteAsPlanned(draft, moment));
    },
    finish: () => begin((draft) => ({ ok: true, draft })),
    retry() {
      const draft = state.draft;
      if (inflight) return inflight;
      if (!draft || draft.status !== "finishing") return Promise.resolve(fail(TEXT_NO_SESSION));
      return send(draft);
    },

    discard(draftId) {
      if (inflight) return fail(TEXT_SENDING);
      let changed = false;
      // El id se comprueba dentro de la lectura-modificación-escritura: si otra pestaña cambió el
      // borrador mientras el diálogo estaba abierto, se descarta solo el que se confirmó.
      const result = updateDraft(storage, scope, (current) => {
        if (current === null || current.id === draftId) return null;
        changed = true;
        return current;
      });
      if (!result.ok) return fail(reasonText(result.reason));
      if (changed) {
        syncDraft();
        return fail(TEXT_DISCARD_CHANGED);
      }
      emit({ ready: true, draft: null, draftUnreadable: false, finishing: "idle", finishIssue: null, message: "" });
      return ok();
    },

    discardUnreadable() {
      if (!readDraft(storage, scope).unreadable) return fail("No hay ninguna sesión ilegible que descartar.");
      if (!clearDraft(storage, scope)) return fail(TEXT_UNAVAILABLE);
      emit({ ready: true, draft: null, draftUnreadable: false, message: "" });
      return ok();
    },

    async voidSession(id) {
      const result = await repository.voidSession(id);
      if (!result.ok) {
        emit({ message: result.message, historyBlocked: result.reason === "blocked" ? true : state.historyBlocked });
        return fail(result.message);
      }
      weekSeq += 1;
      marksSeq += 1;
      emit({ weekSessions: state.weekSessions.filter((session) => session.id !== id), message: "" });
      signalOthers();
      void refresh();
      return ok();
    },

    async confirmReplaceHistory() {
      const result = await repository.replaceUnreadable();
      if (!result.ok) {
        emit({ message: result.message });
        return fail(result.message);
      }
      emit({ historyBlocked: false, message: "" });
      void refresh();
      const draft = state.draft;
      if (draft !== null && draft.status === "finishing" && !inflight) return send(draft);
      return ok();
    },

    async whenIdle() {
      while (background.size > 0) await Promise.allSettled([...background]);
    },
  };
}
