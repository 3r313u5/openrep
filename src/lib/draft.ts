import type { DraftScope } from "./live-session.ts";
import { exclusive } from "./training-store.ts";
import { MUSCLES, SESSION_PRESETS, VOLUME_STEP, numeric } from "./training-model.ts";
import type { MuscleId, SessionPlan } from "./training-model.ts";

export const LEGACY_DRAFT_KEY = "openrep.draft.v1";
export const draftKey = (scope: DraftScope) => "openrep.draft.v2:" + scope;
const DRAFT_VERSION = 1;

/** Tope por grupo en una sola sesión: suficiente para cualquier reparto realista. */
export const SESSION_MAX = 20;

export interface SessionDraft {
  /** `id` de uno de los `SESSION_PRESETS`. */
  presetId: string;
  /** Series por grupo, solo de los grupos de ese bloque. */
  plan: SessionPlan;
}

export type DraftStorage = Pick<Storage, "getItem" | "setItem">;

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

export type DraftSnapshot = { revision: number; draft: SessionDraft | null };
const unreadable = "No se puede leer el borrador. El original sigue intacto.";

export function readQuick(storage: DraftStorage | null, scope: DraftScope): DraftSnapshot {
  if (!storage) throw new Error(unreadable);
  const raw = storage.getItem(draftKey(scope));
  if (raw === null) return { revision: 0, draft: null };
  const entry: unknown = JSON.parse(raw);
  if (!isRecord(entry) || entry.version !== 2 || entry.scope !== scope ||
      typeof entry.revision !== "number" || !Number.isSafeInteger(entry.revision) || entry.revision < 1) {
    throw new Error(unreadable);
  }
  const draft = parseDraft(entry.draft);
  if (entry.draft !== null && !draft) throw new Error(unreadable);
  return { revision: entry.revision, draft };
}

export function readLegacy(storage: DraftStorage | null) {
  if (!storage) throw new Error(unreadable);
  const raw = storage.getItem(LEGACY_DRAFT_KEY);
  if (raw === null) return null;
  const draft = parseDraft(JSON.parse(raw));
  if (!draft) throw new Error(unreadable);
  return draft;
}

/** Una revisión vacía tras descartar impide que una pestaña atrasada restaure el original. */
export function writeQuick(
  storage: DraftStorage | null, scope: DraftScope, revision: number, draft: SessionDraft | null,
  current: () => boolean, recover = false,
) {
  return exclusive("quick", async () => {
    if (!current() || !storage) throw new Error(unreadable);
    const previous = readQuick(storage, scope);
    if (previous.revision !== revision) throw new Error("Otra pestaña ha cambiado el borrador.");
    const clean = draft && parseDraft({ ...draft, version: DRAFT_VERSION });
    if (recover && (scope !== "local" || revision !== 0 || !draft ||
        JSON.stringify(readLegacy(storage)) !== JSON.stringify(clean))) throw new Error(unreadable);
    if (draft && !clean) throw new Error(unreadable);
    const raw = JSON.stringify({ version: 2, scope, revision: revision + 1,
      draft: clean && { ...clean, version: DRAFT_VERSION } });
    storage.setItem(draftKey(scope), raw);
    if (storage.getItem(draftKey(scope)) !== raw) throw new Error(unreadable);
    return revision + 1;
  });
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
