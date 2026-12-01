/**
 * OpenRep · borrador local de la sesión en curso.
 *
 * Lo que se está preparando en «Sesión rápida» (bloque elegido y reparto retocado) se guarda
 * solo en el navegador, para que una recarga, un corte de cobertura o cerrar la pestaña sin
 * querer no lo pierdan. No forma parte de los datos de entrenamiento: vive en otra clave y,
 * a diferencia de ellos, un borrador que no se puede leer simplemente se ignora.
 */

import { MUSCLES, SESSION_PRESETS, VOLUME_STEP, numeric } from "./training-model.ts";
import type { MuscleId, SessionPlan } from "./training-model.ts";

export const DRAFT_KEY = "openrep.draft.v1";
const DRAFT_VERSION = 1;

/** Tope por grupo en una sola sesión: suficiente para cualquier reparto realista. */
export const SESSION_MAX = 20;

export interface SessionDraft {
  /** `id` de uno de los `SESSION_PRESETS`. */
  presetId: string;
  /** Series por grupo, solo de los grupos de ese bloque. */
  plan: SessionPlan;
}

export type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Valida un borrador de origen desconocido. Devuelve `null` si el bloque no existe o si algún
 * dato del reparto no es válido: un borrador a medias no se «arregla», se descarta entero.
 */
export function parseDraft(raw: unknown): SessionDraft | null {
  if (!isRecord(raw) || raw.version !== DRAFT_VERSION) return null;
  const preset = SESSION_PRESETS.find((item) => item.id === raw.presetId);
  if (!preset || !isRecord(raw.plan)) return null;

  const allowed = new Set<string>(Object.keys(preset.plan));
  if (Object.keys(raw.plan).some((key) => !allowed.has(key))) return null;

  const plan: SessionPlan = {};
  for (const { id } of MUSCLES) {
    if (!allowed.has(id)) continue;
    const sets = numeric(raw.plan[id], SESSION_MAX, VOLUME_STEP);
    if (sets === null) return null; // falta el grupo o el valor no es válido
    plan[id as MuscleId] = sets;
  }
  return { presetId: preset.id, plan };
}

/** Lee el borrador guardado. `null` si no hay, no se puede leer o no es válido. Nunca escribe. */
export function loadDraft(storage: DraftStorage | null | undefined): SessionDraft | null {
  try {
    const text = storage?.getItem(DRAFT_KEY);
    return text ? parseDraft(JSON.parse(text)) : null;
  } catch {
    return null;
  }
}

/** Guarda el borrador. Devuelve `false` si no es válido o el navegador no deja escribir. */
export function saveDraft(storage: DraftStorage | null | undefined, draft: SessionDraft): boolean {
  const clean = parseDraft({ version: DRAFT_VERSION, ...draft });
  if (!storage || clean === null) return false;
  try {
    storage.setItem(DRAFT_KEY, JSON.stringify({ version: DRAFT_VERSION, ...clean }));
    return true;
  } catch {
    return false;
  }
}

/** Borra el borrador (sesión registrada o descartada). */
export function clearDraft(storage: DraftStorage | null | undefined): boolean {
  try {
    if (!storage) return false;
    storage.removeItem(DRAFT_KEY);
    return true;
  } catch {
    return false;
  }
}

/** `localStorage` del navegador, o `null` si no existe o está bloqueado. */
export function browserDraftStorage(): DraftStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** `true` si el reparto coincide con el que trae el bloque de fábrica: no hay nada que recuperar. */
export function isPristine(draft: SessionDraft): boolean {
  const preset = SESSION_PRESETS.find((item) => item.id === draft.presetId);
  if (!preset || preset.id !== SESSION_PRESETS[0].id) return false;
  const keys = Object.keys(preset.plan) as MuscleId[];
  return keys.every((id) => draft.plan[id] === preset.plan[id]);
}
