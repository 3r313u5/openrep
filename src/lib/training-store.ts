/**
 * OpenRep · almacén observable (compatible con `useSyncExternalStore`).
 *
 * Une el modelo con un `TrainingRepository`. El estado de servidor es fijo (`ready: false`),
 * así que el HTML prerenderizado y la primera pasada del cliente coinciden siempre; los datos
 * reales entran después de hidratar, cuando React se suscribe.
 */

import { STORAGE_KEY, WARNING_BACKUP_FAILED } from "./storage.ts";
import type { TrainingRepository } from "./storage.ts";
import { normalizeWeek, type WeekData, type Weeks } from "./training-model.ts";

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
  pending: boolean;
  conflict: boolean;
  /** Se ha leído el servidor sin superponer las ediciones suspendidas. */
  readOnly?: boolean;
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
  pending: false,
  conflict: false,
});

export interface TrainingStore {
  subscribe(listener: () => void): () => void;
  getSnapshot(): TrainingState;
  getServerSnapshot(): TrainingState;
  /** Sustituye una semana y, si no hay bloqueo, la guarda. */
  setWeek(weekKey: string, week: WeekData, visiting?: () => boolean): Promise<boolean>;
  /** La persona acepta sustituir los datos dañados por lo que hay en pantalla. */
  confirmOverwrite(): Promise<void>;
  /** Vuelve a leer el repositorio (por ejemplo, tras un fallo de conexión). */
  reload(visiting?: () => boolean): Promise<void>;
  refresh(): Promise<void>;
}

/** Origen de los eventos `storage` y `online` (en el navegador, `window`). */
export type StorageEvents = Pick<EventTarget, "addEventListener" | "removeEventListener">;

const browserEvents = (): StorageEvents | null => (typeof window === "undefined" ? null : window);

/** Solo para escrituras de este origen. Si el navegador no ofrece exclusión se conserva la edición. */
export async function exclusive<T>(resource: string, operation: () => Promise<T>): Promise<T> {
  if (!navigator.locks) throw new Error("Este navegador no permite guardar con seguridad entre pestañas.");
  return navigator.locks.request("openrep:" + resource, operation);
}

type Edit = { base?: WeekData; value: WeekData };
type Access = { scope: string; current: () => boolean; editable?: () => boolean; verifyEdit?: () => Promise<boolean> };
const suspended = new Map<string, Map<string, Edit>>();
const same = (left?: WeekData, right?: WeekData) =>
  JSON.stringify(left && normalizeWeek(left)) === JSON.stringify(right && normalizeWeek(right));

export function createTrainingStore(
  repository: TrainingRepository,
  events: StorageEvents | null = browserEvents(),
  watchLocalStorage = true,
  access?: Access,
): TrainingStore {
  let state = INITIAL_STATE;
  const listeners = new Set<() => void>();
  let generation = 0;
  let queue = Promise.resolve();
  let original: string | null = null;
  let dirty = new Map<string, Edit>();

  const emit = (next: TrainingState) => {
    state = { ...next, pending: dirty.size > 0 };
    for (const listener of listeners) listener();
  };

  const current = () => !access || access.current();
  const editable = () => current() && (access?.editable?.() ?? true);
  const remember = () => {
    if (!access) return;
    if (dirty.size) suspended.set(access.scope, dirty);
    else suspended.delete(access.scope);
  };
  const withDirty = (fresh: Weeks): Weeks => ({
    ...fresh, ...Object.fromEntries([...dirty].map(([key, edit]) => [key, edit.value])),
  });

  // Una cola por visita. Una petición en vuelo nunca retira ediciones de la siguiente visita.
  function enqueue(save: boolean, overwrite = false, visiting?: () => boolean) {
    const visit = generation;
    const valid = () => visit === generation && current() && (!save || (editable() && (!visiting || visiting())));
    async function run() {
      if (!valid()) return;
      const before = watchLocalStorage && access ? window.localStorage.getItem(STORAGE_KEY) : null;
      const loaded = await repository.load();
      if (!valid()) return;
      if (loaded.unavailable || (loaded.empty && loaded.warning)) {
        emit({ ...state, ready: state.ready || watchLocalStorage, warning: loaded.warning, offline: true, save: dirty.size ? "failed" : state.save });
        return;
      }
      if (!editable()) {
        // Nunca proyectar una edición suspendida del modo anterior como lectura de cuenta.
        emit({ ...state, ready: true, weeks: loaded.weeks, offline: false, conflict: false, readOnly: true,
          warning: loaded.warning, blocked: loaded.corrupt, save: dirty.size ? "failed" : "idle" });
        return;
      }

      let conflict = false;
      for (const [key, edit] of dirty) {
        const actual = loaded.weeks[key];
        if (!loaded.corrupt && same(actual, edit.value)) dirty.delete(key);
        else if (!same(actual, edit.base)) conflict = true;
      }
      remember();
      if (conflict || (overwrite && (!loaded.corrupt || before !== original))) {
        emit({ ...state, ready: true, weeks: withDirty(loaded.weeks), conflict: true, save: "failed",
          warning: "La semana ha cambiado en otra pestaña. Tu edición sigue aquí y la otra versión se conserva sin cambios." });
        return;
      }
      original = before;
      const weeks = withDirty(loaded.weeks);
      const next: TrainingState = {
        ...state, ready: true, weeks, warning: loaded.warning, blocked: loaded.corrupt, readOnly: false,
        firstVisit: loaded.empty && !dirty.size, migrated: loaded.migrated, offline: false, conflict: false,
      };
      if ((!save && access) || (!dirty.size && !overwrite) || (loaded.corrupt && !overwrite)) {
        emit({ ...next, save: dirty.size ? "failed" : state.pending ? "saved" : state.save });
        return;
      }
      const sent = new Map(dirty);
      if (!valid()) return;
      const options = { dirtyWeeks: [...sent.keys()], overwrite, current: valid };
      const result = await repository.save(weeks, options);
      if (!valid()) return;
      if (result.ok) {
        for (const [key, edit] of sent) {
          const newer = dirty.get(key);
          if (newer === edit) dirty.delete(key);
          else if (newer) dirty.set(key, { ...newer, base: edit.value });
        }
        remember();
        emit({ ...next, weeks: withDirty(result.weeks), blocked: false, warning: "", migrated: false,
          save: dirty.size ? "idle" : "saved" });
      } else {
        emit({ ...state, save: "failed", blocked: result.reason !== "unavailable",
          warning: result.reason === "backup-failed" ? WARNING_BACKUP_FAILED : state.warning });
      }
    }
    queue = queue.then(() => {
      if (!valid()) return;
      return access && save ? exclusive("weeks", run) : run();
    }).catch(() => {
      if (valid()) emit({ ...state, offline: true, save: "failed",
        warning: "No se pudo acceder al almacenamiento de forma segura. Los cambios siguen en esta pantalla." });
    });
    return queue;
  }

  const onStorage = (event: Event) => {
    const { key } = event as StorageEvent;
    if (watchLocalStorage && (key === STORAGE_KEY || key === null)) void enqueue(false);
  };
  const onOnline = () => {
    if (!state.conflict && (state.offline || dirty.size)) void enqueue(watchLocalStorage && dirty.size > 0);
  };
  return {
    subscribe(listener) {
      if (!listeners.size) {
        if (access) dirty = new Map(suspended.get(access.scope));
        events?.addEventListener("storage", onStorage);
        events?.addEventListener("online", onOnline);
        void enqueue(false);
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          generation++;
          events?.removeEventListener("storage", onStorage);
          events?.removeEventListener("online", onOnline);
        }
      };
    },
    getSnapshot: () => state,
    getServerSnapshot: () => INITIAL_STATE,
    async setWeek(key, value, visiting) {
      const before = state;
      const visit = generation;
      const valid = () => visit === generation && editable() && (!visiting || visiting()) && listeners.size > 0;
      if (!state.ready || (access && state.offline) || state.conflict || !valid()) return false;
      if (access?.verifyEdit && (!await access.verifyEdit() || !valid() || state !== before)) return false;
      const prior = dirty.get(key);
      dirty.set(key, { base: prior ? prior.base : state.weeks[key], value });
      remember();
      emit({ ...state, weeks: { ...state.weeks, [key]: value }, firstVisit: false, save: "idle" });
      if (!state.blocked) await enqueue(true, false, visiting);
      return valid() && !dirty.has(key);
    },
    confirmOverwrite: () => state.ready && state.blocked ? enqueue(true, true) : Promise.resolve(),
    refresh: () => enqueue(false),
    async reload(visiting) {
      if (!editable() || !dirty.size || state.conflict) return enqueue(false);
      const visit = generation;
      if (access?.verifyEdit && (!await access.verifyEdit() || visit !== generation)) return;
      return enqueue(true, false, visiting);
    },
  };
}
