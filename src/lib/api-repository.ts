/**
 * OpenRep · repositorio de entrenamiento contra la API de la cuenta (`/api/weeks`).
 *
 * Cumple el mismo contrato `TrainingRepository` que el de `localStorage`, así que ni el modelo
 * ni los componentes saben dónde se guardan los datos. La función que hace las peticiones se
 * recibe por parámetro: en la aplicación es la del módulo de sesión y en los tests, una falsa.
 */

import type { LoadResult, SaveResult, TrainingRepository } from "./storage.ts";
import { normalizeWeek, weekFromInput } from "./training-model.ts";
import type { Weeks } from "./training-model.ts";

export type ApiRequest = <T>(path: string, init?: { method?: string; body?: unknown }) => Promise<T>;

export const WEEKS_PATH = "/api/weeks";
/** Semanas por petición al guardar; por debajo del tope que acepta el servidor (60). */
export const SAVE_CHUNK = 50;

export const WARNING_ACCOUNT_UNAVAILABLE =
  "No se han podido cargar los datos de tu cuenta. Hasta que carguen no se puede editar, para no escribir encima de lo que ya tienes guardado.";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Lo que devuelve el servidor, pasado por la validación del dominio. */
function readWeeks(raw: unknown): Weeks {
  if (!isRecord(raw)) throw new Error("respuesta sin semanas");
  const weeks: Weeks = {};
  for (const [key, value] of Object.entries(raw)) {
    if (weekFromInput(key) === key) weeks[key] = normalizeWeek(value);
  }
  return weeks;
}

export function createApiRepository(request: ApiRequest): TrainingRepository {
  return {
    async load(): Promise<LoadResult> {
      try {
        const weeks = readWeeks((await request<{ weeks?: unknown }>(WEEKS_PATH)).weeks);
        return { weeks, warning: "", corrupt: false, empty: Object.keys(weeks).length === 0, migrated: false };
      } catch {
        return {
          weeks: {},
          warning: WARNING_ACCOUNT_UNAVAILABLE,
          corrupt: false,
          empty: false,
          migrated: false,
          unavailable: true,
        };
      }
    },

    /**
     * Envía solo las semanas modificadas; el servidor sustituye cada una entera y devuelve todas
     * las de la cuenta. Si falla, no se da nada por guardado y el almacén lo reintenta después.
     */
    async save(weeks, options = {}): Promise<SaveResult> {
      const keys = (options.dirtyWeeks ?? Object.keys(weeks)).filter((key) => Object.hasOwn(weeks, key));
      if (keys.length === 0) return { ok: true, weeks };
      try {
        let saved: Weeks = {};
        for (let start = 0; start < keys.length; start += SAVE_CHUNK) {
          const chunk = Object.fromEntries(keys.slice(start, start + SAVE_CHUNK).map((key) => [key, weeks[key]]));
          const reply = await request<{ weeks?: unknown }>(WEEKS_PATH, { method: "PUT", body: { weeks: chunk } });
          saved = readWeeks(reply.weeks);
        }
        return { ok: true, weeks: saved };
      } catch {
        return { ok: false, reason: "unavailable" };
      }
    },
  };
}
