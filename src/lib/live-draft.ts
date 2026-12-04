/**
 * OpenRep · borrador de la sesión en vivo en el navegador.
 *
 * Una clave por ámbito: `openrep.live.v1:local` (sin cuenta) y `openrep.live.v1:u:<userId>` (con
 * cuenta). Cada ámbito solo lee, escribe y borra la suya: el borrador de una cuenta nunca se
 * ofrece ni se termina en otra, y salir y volver a entrar en la misma cuenta lo recupera.
 *
 * Reglas (contrato §2.5 e I7):
 *  - Cada cambio es lectura, modificación y escritura **síncronas** sobre `localStorage`, nunca
 *    sobre la memoria: dos pestañas no se pisan las series.
 *  - Un borrador que esta versión no entiende no se sobrescribe: hay que descartarlo a mano.
 *  - Un borrador guardado bajo la clave de un ámbito pero que declara otro se trata como
 *    ilegible, no como propio.
 */

import { parseLiveDraft } from "./live-session.ts";
import type { DraftScope, LiveDraft } from "./live-session.ts";

export const LIVE_DRAFT_PREFIX = "openrep.live.v1:";

/** Lo que se necesita de `Storage` para el borrador (los tests usan un doble en memoria). */
export type LiveStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type DraftReadResult = {
  draft: LiveDraft | null;
  /** Hay texto guardado que no es un borrador válido de este ámbito: no se toca hasta descartarlo. */
  unreadable: boolean;
};

export type DraftUpdateResult =
  | { ok: true; draft: LiveDraft | null }
  | { ok: false; reason: "unreadable" | "unavailable" | "invalid" };

export const draftKey = (scope: DraftScope): string => `${LIVE_DRAFT_PREFIX}${scope}`;

/**
 * Señal de invalidación entre pestañas del mismo ámbito: tras guardar o anular una sesión se
 * escribe aquí un valor sin datos (instante y ruido) para que el evento `storage` avise a las
 * otras pestañas de que sus lecturas de sesiones y marcas están viejas. Nunca lleva entrenamiento.
 */
export const LIVE_SIGNAL_PREFIX = "openrep.live.signal.v1:";
export const signalKey = (scope: DraftScope): string => `${LIVE_SIGNAL_PREFIX}${scope}`;

/** Lee el borrador del ámbito. No escribe nunca. Un `storage` que lanza cuenta como «sin borrador». */
export function readDraft(storage: LiveStorage | null | undefined, scope: DraftScope): DraftReadResult {
  let text: string | null;
  try {
    if (!storage) return { draft: null, unreadable: false };
    text = storage.getItem(draftKey(scope));
  } catch {
    return { draft: null, unreadable: false };
  }
  if (text === null) return { draft: null, unreadable: false };
  const draft = parseLiveDraft(text);
  if (draft === null || draft.scope !== scope) return { draft: null, unreadable: true };
  return { draft, unreadable: false };
}

/**
 * Lee, modifica y escribe el borrador del ámbito en una sola tarea síncrona.
 *
 * `edit` recibe el borrador actual (o `null`) y devuelve el siguiente: `null` lo borra y devolver
 * el mismo objeto recibido no escribe nada. Si lo guardado es ilegible, `edit` ni se llama.
 * Lo que `edit` devuelva tiene que pasar `parseLiveDraft` y llevar el ámbito de este borrador;
 * si no, no se escribe.
 */
export function updateDraft(
  storage: LiveStorage | null | undefined,
  scope: DraftScope,
  edit: (current: LiveDraft | null) => LiveDraft | null,
): DraftUpdateResult {
  if (!storage) return { ok: false, reason: "unavailable" };
  const read = readDraft(storage, scope);
  if (read.unreadable) return { ok: false, reason: "unreadable" };
  let next: LiveDraft | null;
  try {
    next = edit(read.draft);
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (next === read.draft) return { ok: true, draft: read.draft };
  try {
    if (next === null) {
      storage.removeItem(draftKey(scope));
      return { ok: true, draft: null };
    }
    const text = JSON.stringify(next);
    const clean = parseLiveDraft(text);
    if (clean === null || clean.scope !== scope) return { ok: false, reason: "invalid" };
    storage.setItem(draftKey(scope), text);
    return { ok: true, draft: clean };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}

/** Borra el borrador del ámbito, también si es ilegible (acción explícita). `false` si no se pudo. */
export function clearDraft(storage: LiveStorage | null | undefined, scope: DraftScope): boolean {
  try {
    if (!storage) return false;
    storage.removeItem(draftKey(scope));
    return true;
  } catch {
    return false;
  }
}

/** `localStorage` del navegador, o `null` si no existe o está bloqueado. */
export function browserLiveStorage(): LiveStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}
