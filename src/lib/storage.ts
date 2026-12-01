/**
 * OpenRep · persistencia.
 *
 * `TrainingRepository` es el único contrato que conoce la interfaz. Hoy lo implementa
 * `localStorage`; mañana puede implementarlo una API sobre PostgreSQL (+ Redis de caché,
 * + sesión autenticada) sin tocar ni el modelo ni los componentes: por eso es asíncrono.
 *
 * Garantía central: si lo guardado no se puede leer con fidelidad, **no se sobrescribe ni
 * se borra** hasta que la persona lo pide de forma explícita (`save(…, { overwrite: true })`).
 *
 * Formatos: el actual (`openrep.v2`, seis pilares de salud) y el anterior (`openrep.v1`, seis
 * objetivos de equilibrio). El anterior solo se lee, para traer sus series; nunca se escribe.
 */

import { normalizeWeek, normalizeWeekReport, weekFromInput } from "./training-model.ts";
import type { Weeks } from "./training-model.ts";

export const STORAGE_KEY = "openrep.v2";
/** Copia del contenido ilegible que se guarda justo antes de sustituirlo a petición del usuario. */
export const BACKUP_KEY = "openrep.v2.backup";
export const SCHEMA_VERSION = 2;
/**
 * Clave del formato anterior. Mientras no exista `STORAGE_KEY` se lee para migrar; como nunca
 * se escribe ni se borra, hace de copia intacta de lo que había antes del cambio.
 */
export const LEGACY_STORAGE_KEY = "openrep.v1";
const LEGACY_SCHEMA_VERSION = 1;

/** Lo mínimo que se necesita de `Storage`: así los tests usan un doble en memoria. */
export type StorageLike = Pick<Storage, "getItem" | "setItem">;

export interface LoadResult {
  /** Semanas recuperadas (solo lo que es válido). */
  weeks: Weeks;
  /** Aviso para mostrar tal cual; cadena vacía si todo está bien. */
  warning: string;
  /** `true` si lo guardado está dañado total o parcialmente: guardar encima perdería datos. */
  corrupt: boolean;
  /** `true` si no había nada guardado (primera visita). */
  empty: boolean;
  /** `true` si lo leído viene del formato anterior (`LEGACY_STORAGE_KEY`) y aún no se ha guardado. */
  migrated: boolean;
  /**
   * `true` si no se pudo leer un repositorio remoto (sin conexión, servidor caído). No es «no hay
   * datos»: los datos existen pero no se han visto, así que editar encima podría pisarlos.
   */
  unavailable?: boolean;
}

const WARNING_UNREADABLE =
  "Los datos guardados en este navegador no se pueden leer. No se han modificado ni borrado: lo que registres ahora solo se guardará cuando pulses «Guardar y sustituir».";
const WARNING_UNAVAILABLE =
  "Este navegador no permite acceder al almacenamiento local. Puedes usar OpenRep, pero los cambios solo durarán esta visita.";
/** Aviso cuando «Guardar y sustituir» se cancela porque no se pudo conservar el original. */
export const WARNING_BACKUP_FAILED =
  "No se ha podido crear la copia de seguridad de los datos anteriores (puede que el navegador no tenga espacio libre), así que no se ha sustituido nada: lo guardado sigue intacto. Libera espacio y vuelve a pulsar «Guardar y sustituir».";
const warningPartial = (count: number) =>
  `${count === 1 ? "Un dato guardado no era válido y se muestra" : `${count} datos guardados no eran válidos y se muestran`} como «sin dato». No se ha modificado nada: lo guardado seguirá intacto hasta que pulses «Guardar y sustituir».`;

const LEGACY_KEPT = "Lo anterior sigue guardado, sin cambios, en este navegador.";
const WARNING_LEGACY_GOALS =
  "OpenRep ha sustituido los seis objetivos de equilibrio por seis pilares de salud. Tus series se conservan; los valores de los objetivos antiguos no se trasladan a los pilares.";
const WARNING_LEGACY_UNREADABLE = `Los datos de una versión anterior de OpenRep no se pueden leer. ${LEGACY_KEPT} Lo que registres ahora se guarda aparte.`;
const warningLegacyPartial = (count: number) =>
  `${count === 1 ? "Un dato de la versión anterior no era válido y se muestra" : `${count} datos de la versión anterior no eran válidos y se muestran`} como «sin dato».`;

const isProvided = (value: unknown): boolean => value !== null && value !== undefined;

const firstVisit = (): LoadResult => ({
  weeks: {},
  warning: "",
  corrupt: false,
  empty: true,
  migrated: false,
});
const unreadable = (): LoadResult => ({
  weeks: {},
  warning: WARNING_UNREADABLE,
  corrupt: true,
  empty: false,
  migrated: false,
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Lee y valida lo guardado. Nunca escribe en `storage`. */
export function loadTraining(storage: StorageLike | null | undefined): LoadResult {
  try {
    if (!storage) throw new Error("sin almacenamiento");
    return readStored(storage).result;
  } catch {
    return { ...firstVisit(), warning: WARNING_UNAVAILABLE };
  }
}

/**
 * Lo guardado en este instante: el formato actual si existe su clave y, si no, el anterior
 * migrado en memoria. Puede lanzar si el navegador no deja leer.
 */
function readStored(storage: StorageLike): { text: string | null; result: LoadResult } {
  const text = storage.getItem(STORAGE_KEY);
  if (text !== null) return { text, result: parseTraining(text) };
  return { text, result: parseLegacy(storage.getItem(LEGACY_STORAGE_KEY)) };
}

/**
 * Valida el texto guardado bajo `STORAGE_KEY`. Solo `null` (la clave no existe) es primera
 * visita: una clave que existe pero está vacía es contenido ilegible, no «nada guardado».
 */
function parseTraining(text: string): LoadResult {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return unreadable();
  }
  if (!isRecord(data) || data.version !== SCHEMA_VERSION || !isRecord(data.weeks)) {
    return unreadable();
  }

  const weeks: Weeks = {};
  // Una clave que este esquema no conoce se perdería al volver a guardar: cuenta como descarte.
  let discarded = Object.keys(data).filter((key) => key !== "version" && key !== "weeks").length;
  for (const [key, value] of Object.entries(data.weeks)) {
    if (weekFromInput(key) !== key) {
      discarded += 1; // la clave no es un lunes válido: no se puede atribuir a ninguna semana
      continue;
    }
    const report = normalizeWeekReport(value);
    weeks[key] = report.week;
    discarded += report.discarded;
  }
  return discarded > 0
    ? { weeks, warning: warningPartial(discarded), corrupt: true, empty: false, migrated: false }
    : { weeks, warning: "", corrupt: false, empty: false, migrated: false };
}

/**
 * Migra en memoria el formato anterior. Las series se traen tal cual (`null` sigue siendo
 * `null` y `0` sigue siendo `0`); los objetivos de equilibrio no tienen pilar equivalente y
 * no se trasladan.
 *
 * Nunca bloquea: guardar escribe en `STORAGE_KEY` y deja `LEGACY_STORAGE_KEY` como estaba, así
 * que nada de lo anterior se puede perder. Lo que no se pueda traer se explica en el aviso.
 */
function parseLegacy(text: string | null): LoadResult {
  if (text === null) return firstVisit();

  const failed: LoadResult = {
    weeks: {},
    warning: WARNING_LEGACY_UNREADABLE,
    corrupt: false,
    empty: false,
    migrated: true,
  };
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return failed;
  }
  if (!isRecord(data) || data.version !== LEGACY_SCHEMA_VERSION || !isRecord(data.weeks)) {
    return failed;
  }

  const weeks: Weeks = {};
  let lost = Object.keys(data).filter((key) => key !== "version" && key !== "weeks").length;
  let hadGoals = false;
  for (const [key, value] of Object.entries(data.weeks)) {
    if (weekFromInput(key) !== key) {
      lost += 1;
      continue;
    }
    let rest: unknown = value;
    if (isRecord(value)) {
      const { goals, ...others } = value;
      rest = others;
      hadGoals ||= isRecord(goals)
        ? Object.values(goals).some((entry) =>
            isRecord(entry) ? Object.values(entry).some(isProvided) : isProvided(entry),
          )
        : isProvided(goals);
    }
    const report = normalizeWeekReport(rest);
    weeks[key] = report.week;
    lost += report.discarded;
  }

  const notes = [
    hadGoals ? WARNING_LEGACY_GOALS : "",
    lost > 0 ? warningLegacyPartial(lost) : "",
  ].filter(Boolean);
  return {
    weeks,
    warning: notes.length > 0 ? [...notes, LEGACY_KEPT].join(" ") : "",
    corrupt: false,
    empty: false,
    migrated: true,
  };
}

/** Solo semanas con clave de lunes válida, ya normalizadas: exactamente lo que se escribe. */
function cleanWeeks(weeks: Weeks): Weeks {
  const clean: Weeks = {};
  for (const [key, value] of Object.entries(weeks)) {
    if (weekFromInput(key) === key) clean[key] = normalizeWeek(value);
  }
  return clean;
}

/** Serializa las semanas ya normalizadas. `null` se guarda como `null` y `0` como `0`. */
export function serializeTraining(weeks: Weeks): string {
  return JSON.stringify({ version: SCHEMA_VERSION, weeks: cleanWeeks(weeks) });
}

/** Escribe las semanas. Devuelve `false` si el navegador no deja guardar. */
export function saveTraining(storage: StorageLike | null | undefined, weeks: Weeks): boolean {
  try {
    if (!storage) return false;
    storage.setItem(STORAGE_KEY, serializeTraining(weeks));
    return true;
  } catch {
    return false;
  }
}

// ───────────────────────────── Contrato de repositorio ─────────────────────────────

export type SaveResult =
  /** `weeks`: todo lo que ha quedado guardado, incluidas las semanas escritas por otras pestañas. */
  | { ok: true; weeks: Weeks }
  /**
   * `blocked`: hay datos dañados y falta confirmación · `unavailable`: no se puede leer o
   * escribir · `backup-failed`: no se pudo copiar el original, así que no se ha sustituido.
   */
  | { ok: false; reason: "blocked" | "unavailable" | "backup-failed" };

export interface SaveOptions {
  /** Confirmación explícita de la persona para sustituir datos dañados. */
  overwrite?: boolean;
  /**
   * Semanas modificadas en esta sesión. Un guardado normal solo escribe estas, encima de lo
   * que haya guardado en ese momento; si se omite, cuentan todas las de `weeks`.
   */
  dirtyWeeks?: readonly string[];
}

export interface TrainingRepository {
  load(): Promise<LoadResult>;
  save(weeks: Weeks, options?: SaveOptions): Promise<SaveResult>;
}

/**
 * Repositorio sobre `localStorage`. La protección contra sobrescrituras vive aquí y no en la
 * interfaz: ningún componente puede guardar encima de datos dañados por descuido.
 *
 * Cada guardado relee lo que hay en ese instante (otra pestaña puede haber escrito desde la
 * última lectura) y, como `localStorage` es síncrono, leer, fusionar y escribir ocurren sin
 * que nadie pueda colarse en medio.
 */
export function createLocalStorageRepository(
  getStorage: () => StorageLike | null,
): TrainingRepository {
  return {
    async load() {
      return loadTraining(getStorage());
    },
    async save(weeks, options) {
      const storage = getStorage();
      let previous: string | null;
      let current: LoadResult;
      try {
        if (!storage) throw new Error("sin almacenamiento");
        // Sin clave actual, lo «guardado» son las semanas del formato anterior ya migradas.
        ({ text: previous, result: current } = readStored(storage));
      } catch {
        return { ok: false, reason: "unavailable" };
      }

      let next: Weeks;
      if (!current.corrupt) {
        // Lo guardado está sano: solo se escriben encima las semanas tocadas en esta sesión.
        next = { ...current.weeks };
        for (const key of options?.dirtyWeeks ?? Object.keys(weeks)) {
          if (Object.hasOwn(weeks, key)) next[key] = weeks[key];
        }
      } else if (!options?.overwrite) {
        return { ok: false, reason: "blocked" };
      } else {
        // Sustitución confirmada: antes el original se copia aparte y se comprueba la copia.
        // Sin copia verificada no se toca `STORAGE_KEY`.
        try {
          if (previous === null) throw new Error("sin original que copiar");
          storage.setItem(BACKUP_KEY, previous);
          if (storage.getItem(BACKUP_KEY) !== previous) throw new Error("copia no verificada");
        } catch {
          return { ok: false, reason: "backup-failed" };
        }
        next = weeks;
      }

      next = cleanWeeks(next);
      if (!saveTraining(storage, next)) return { ok: false, reason: "unavailable" };
      return { ok: true, weeks: next };
    },
  };
}

/** `localStorage` del navegador, o `null` si no existe o está bloqueado. */
export function browserStorage(): StorageLike | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}
