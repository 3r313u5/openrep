/**
 * OpenRep · almacén observable (compatible con `useSyncExternalStore`).
 *
 * Une el modelo con un `TrainingRepository`. El estado de servidor es fijo (`ready: false`),
 * así que el HTML prerenderizado y la primera pasada del cliente coinciden siempre; los datos
 * reales entran después de hidratar, cuando React se suscribe.
 */

import { STORAGE_KEY, WARNING_BACKUP_FAILED } from "./storage.ts";
import type { TrainingRepository } from "./storage.ts";
import type { WeekData, Weeks } from "./training-model.ts";

export interface TrainingState {
  /** `false` hasta que termina la primera lectura del repositorio. */
  ready: boolean;
  weeks: Weeks;
  /** Aviso de lectura (datos dañados, formato anterior o almacenamiento no disponible). */
  warning: string;
  /** Lo que se ve viene del formato anterior y todavía no se ha guardado en el actual. */
  migrated: boolean;
  /** Hay datos dañados guardados: no se escribe nada hasta `confirmOverwrite()`. */
  blocked: boolean;
  /** No había nada guardado al cargar y todavía no se ha hecho ningún cambio. */
  firstVisit: boolean;
  /** Resultado del último intento de guardado. */
  save: "idle" | "saved" | "failed";
  /** La última lectura de un repositorio remoto falló: no se sabe qué hay guardado. */
  offline: boolean;
}

export const INITIAL_STATE: TrainingState = Object.freeze({
  ready: false,
  weeks: Object.freeze({}) as Weeks,
  warning: "",
  migrated: false,
  blocked: false,
  firstVisit: false,
  save: "idle",
  offline: false,
});

export interface TrainingStore {
  subscribe(listener: () => void): () => void;
  getSnapshot(): TrainingState;
  getServerSnapshot(): TrainingState;
  /** Sustituye una semana y, si no hay bloqueo, la guarda. */
  setWeek(weekKey: string, week: WeekData): void;
  /** La persona acepta sustituir los datos dañados por lo que hay en pantalla. */
  confirmOverwrite(): Promise<void>;
  /** Vuelve a leer el repositorio (por ejemplo, tras un fallo de conexión). */
  reload(): Promise<void>;
}

/** Origen de los eventos `storage` y `online` (en el navegador, `window`). */
export type StorageEvents = Pick<EventTarget, "addEventListener" | "removeEventListener">;

const browserEvents = (): StorageEvents | null => (typeof window === "undefined" ? null : window);

export function createTrainingStore(
  repository: TrainingRepository,
  /** `null` en servidor y en tests sin navegador: no se escucha nada. */
  events: StorageEvents | null = browserEvents(),
  /**
   * `false` para un repositorio que no vive en `localStorage` (una cuenta): lo que cambie otra
   * pestaña en el almacenamiento local no le afecta.
   */
  watchLocalStorage: boolean = true,
): TrainingStore {
  let state = INITIAL_STATE;
  const listeners = new Set<() => void>();
  /** Semanas editadas aquí que todavía no constan como guardadas. */
  const dirty = new Set<string>();

  const emit = (next: TrainingState) => {
    state = next;
    for (const listener of listeners) listener();
  };

  /** Lo recién leído o guardado, más lo editado aquí que aún no se ha guardado. */
  const withDirty = (fresh: Weeks): Weeks => {
    const weeks = { ...fresh };
    for (const key of dirty) if (Object.hasOwn(state.weeks, key)) weeks[key] = state.weeks[key];
    return weeks;
  };

  const persist = async (overwrite: boolean) => {
    const sent = state.weeks;
    const sentKeys = [...dirty];
    const result = await repository.save(sent, { overwrite, dirtyWeeks: sentKeys });
    if (result.ok) {
      // Una semana reeditada mientras se guardaba sigue pendiente.
      for (const key of sentKeys) if (state.weeks[key] === sent[key]) dirty.delete(key);
      emit({
        ...state,
        weeks: withDirty(result.weeks),
        save: "saved",
        blocked: false,
        warning: "",
        migrated: false,
      });
    } else if (result.reason === "blocked") {
      emit({ ...state, blocked: true });
    } else if (result.reason === "backup-failed") {
      emit({ ...state, blocked: true, save: "failed", warning: WARNING_BACKUP_FAILED });
    } else {
      emit({ ...state, save: "failed" });
    }
  };

  /** Lee el repositorio: al arrancar y cada vez que otra pestaña cambia lo guardado. */
  const sync = async () => {
    const loaded = await repository.load();
    if (loaded.unavailable) {
      // No se ha podido leer: se conserva lo que hubiera en pantalla. Si era la primera lectura,
      // el almacén sigue sin estar listo y no se puede editar a ciegas sobre datos no vistos.
      emit({ ...state, warning: loaded.warning, offline: true });
      return;
    }
    emit({
      ...state,
      ready: true,
      weeks: withDirty(loaded.weeks),
      warning: loaded.warning,
      migrated: loaded.migrated,
      blocked: loaded.corrupt,
      firstVisit: loaded.empty && dirty.size === 0,
      offline: false,
    });
    // Si otra pestaña ha dejado sano lo guardado, lo pendiente de aquí ya se puede fusionar.
    if (!loaded.corrupt && dirty.size > 0) void persist(false);
  };

  const onStorage = (event: Event) => {
    if (!watchLocalStorage) return;
    const { key } = event as StorageEvent;
    if (key === STORAGE_KEY || key === null) void sync(); // `null`: se vació todo el almacenamiento
  };

  /** Vuelve la conexión: se reintenta la lectura fallida o el guardado que quedó pendiente. */
  const onOnline = () => {
    if (state.offline) void sync();
    else if (state.ready && !state.blocked && dirty.size > 0) void persist(false);
  };

  return {
    subscribe(listener) {
      if (listeners.size === 0) {
        // Primera lectura, o puesta al día de lo que cambió mientras nadie escuchaba.
        events?.addEventListener("storage", onStorage);
        events?.addEventListener("online", onOnline);
        void sync();
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          events?.removeEventListener("storage", onStorage);
          events?.removeEventListener("online", onOnline);
        }
      };
    },
    getSnapshot: () => state,
    getServerSnapshot: () => INITIAL_STATE,
    setWeek(weekKey, week) {
      if (!state.ready) return;
      dirty.add(weekKey);
      emit({ ...state, weeks: { ...state.weeks, [weekKey]: week }, firstVisit: false });
      if (!state.blocked) void persist(false);
    },
    async confirmOverwrite() {
      if (state.ready) await persist(true);
    },
    reload: sync,
  };
}
