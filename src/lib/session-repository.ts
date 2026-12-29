/**
 * OpenRep · repositorio de sesiones en vivo terminadas.
 *
 * `SessionRepository` es el único contrato que conoce el controlador: hoy lo implementan
 * `localStorage` (este archivo) y la API de la cuenta (`session-api-repository.ts`). Ninguno
 * toca las semanas (`openrep.v2`, `/api/weeks`): las sesiones son una fuente aparte del mapa
 * (contrato I5 e I6).
 *
 * Garantías del repositorio local (contrato §2.5, I3 e I1):
 *  - Una sesión cuenta una sola vez por `id`: el mismo `id` con el mismo contenido es `existing`,
 *    con otro contenido es `conflict` y no se escribe nada. Una sesión anulada sigue anulada.
 *  - La clave v1 solo permite una comprobación síncrona. Las escrituras del método usan IndexedDB.
 *  - Si el historial no se puede leer con fidelidad, se muestra lo válido y **se bloquea la
 *    escritura** hasta `replaceUnreadable()`, que copia antes el original y verifica la copia.
 *  - `null` sigue siendo `null` y `0` sigue siendo `0` en todo el recorrido.
 */

import { canonicalSession, lastMarks, parseCompletedSession, parseStoredSession } from "./live-session.ts";
import type { CompletedSession, Marks, StoredSession } from "./live-session.ts";

export const SESSIONS_KEY = "openrep.sessions.v1";
/** Copia del contenido ilegible que se guarda justo antes de sustituirlo a petición de la persona. */
export const SESSIONS_BACKUP_KEY = "openrep.sessions.v1.backup";
export const SESSIONS_VERSION = 1;

/** Sesiones por semana y por cuenta, contando las anuladas (iguales a las del servidor, §7.2). */
export const SESSIONS_PER_WEEK_MAX = 50;
export const SESSIONS_PER_ACCOUNT_MAX = 5000;
/** Las marcas se calculan sobre las últimas sesiones completadas (§8). */
export const MARKS_WINDOW = 100;

/** Lo que se necesita de `Storage` (los tests usan un doble en memoria). */
export type SessionStorage = Pick<Storage, "getItem" | "setItem">;

export type SessionFailureReason =
  | "unavailable"
  | "blocked"
  | "invalid"
  | "conflict"
  | "mismatch"
  | "limit"
  | "unauthorized"
  | "not_found";

export interface SessionFailure {
  ok: false;
  reason: SessionFailureReason;
  /** Texto para mostrar tal cual (el del servidor si lo hay). */
  message: string;
}

export type CompleteResult = { ok: true; outcome: "created" | "existing" } | SessionFailure;
/** `blocked`: el historial tiene datos que no se pueden leer; se muestra lo válido y no se escribe. */
export type WeekResult = { ok: true; sessions: CompletedSession[]; blocked: boolean } | SessionFailure;
export type MarksResult = { ok: true; marks: Marks; blocked: boolean } | SessionFailure;
export type VoidResult = { ok: true; outcome: "voided" | "already_voided" } | SessionFailure;
export type ReplaceResult = { ok: true } | SessionFailure;
export type ExportResult = { ok: true; sessions: CompletedSession[] } | SessionFailure;

export interface SessionRepository {
  /** Sesiones completadas (no anuladas) de una semana, por `startedAt` y `id`. */
  loadWeek(weekMonday: string): Promise<WeekResult>;
  /** Última marca de cada ejercicio sobre las `MARKS_WINDOW` sesiones completadas más recientes. */
  loadMarks(): Promise<MarksResult>;
  /** Guarda una sesión terminada de forma idempotente por `id`. Nunca lanza. */
  complete(session: CompletedSession): Promise<CompleteResult>;
  /** Anula una sesión (idempotente). El mapa vuelve a como estaba. */
  voidSession(id: string): Promise<VoidResult>;
  /** Sustituye un historial ilegible por lo válido, tras copiar el original y verificar la copia. */
  replaceUnreadable(): Promise<ReplaceResult>;
  /** Sesiones completadas guardadas aquí, para copiarlas a una cuenta nueva. */
  exportCompleted(): Promise<ExportResult>;
}

export const failure = (reason: SessionFailureReason, message: string): SessionFailure => ({
  ok: false,
  reason,
  message,
});

export const MESSAGE_UNAVAILABLE =
  "No se ha podido confirmar el guardado. Comprueba el historial antes de continuar.";
export const MESSAGE_BLOCKED =
  "El historial de sesiones de este navegador no se puede leer. No se ha modificado: pulsa «Guardar y sustituir» para conservar una copia y seguir.";
export const MESSAGE_BACKUP_FAILED =
  "No se ha podido crear la copia del historial anterior (puede que el navegador no tenga espacio libre), así que no se ha sustituido nada.";
const MESSAGE_CONFLICT =
  "Ya hay guardada otra versión de esta sesión. Se conserva la que había.";
const MESSAGE_LIMIT_WEEK = `Esta semana ya tiene ${SESSIONS_PER_WEEK_MAX} sesiones, contando las anuladas.`;
const MESSAGE_LIMIT_ACCOUNT = `Ya hay ${SESSIONS_PER_ACCOUNT_MAX} sesiones guardadas en este navegador.`;
const MESSAGE_NOT_FOUND = "Esa sesión no existe.";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// ───────────────────────────── Lectura del historial ─────────────────────────────

interface History {
  /** Solo las sesiones válidas, por `id`, en el orden guardado. */
  sessions: Record<string, StoredSession>;
  /** Hay datos que no se han podido leer: guardar encima perdería algo. */
  corrupt: boolean;
  /** Texto exacto guardado (`null` si no hay clave). */
  raw: string | null;
}

/** Lee y valida lo guardado. No escribe. Lanza solo si el navegador no deja leer. */
export function readHistory(storage: SessionStorage): History {
  const raw = storage.getItem(SESSIONS_KEY);
  if (raw === null) return { sessions: {}, corrupt: false, raw };
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { sessions: {}, corrupt: true, raw };
  }
  if (!isRecord(data) || data.version !== SESSIONS_VERSION || !isRecord(data.sessions)) {
    return { sessions: {}, corrupt: true, raw };
  }
  // Una clave que este esquema no conoce se perdería al volver a guardar: cuenta como descarte.
  let discarded = Object.keys(data).filter((key) => key !== "version" && key !== "sessions").length;
  const sessions: Record<string, StoredSession> = {};
  for (const [id, value] of Object.entries(data.sessions)) {
    const parsed = parseStoredSession(value);
    if (parsed.ok && parsed.session.id === id) sessions[id] = parsed.session;
    else discarded += 1;
  }
  return { sessions, corrupt: discarded > 0, raw };
}

const serialize = (sessions: Record<string, StoredSession>): string =>
  JSON.stringify({ version: SESSIONS_VERSION, sessions });

const stripStatus = (session: StoredSession): CompletedSession => {
  const { status: _status, ...rest } = session;
  void _status;
  return rest;
};

const byStart = (a: CompletedSession, b: CompletedSession): number =>
  a.startedAt === b.startedAt ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.startedAt < b.startedAt ? -1 : 1;

/** Sesiones completadas (no anuladas) de lo leído. */
const completedOf = (history: History): StoredSession[] =>
  Object.values(history.sessions).filter((session) => session.status === "completed");

// ───────────────────────────── Repositorio local ─────────────────────────────

export function createLocalSessionRepository(getStorage: () => SessionStorage | null): SessionRepository {
  /** Lo guardado ahora mismo, o el fallo si el navegador no deja leer. */
  const read = (): { storage: SessionStorage; history: History } | SessionFailure => {
    try {
      const storage = getStorage();
      if (!storage) return failure("unavailable", MESSAGE_UNAVAILABLE);
      return { storage, history: readHistory(storage) };
    } catch {
      return failure("unavailable", MESSAGE_UNAVAILABLE);
    }
  };

  const write = (storage: SessionStorage, sessions: Record<string, StoredSession>): boolean => {
    try {
      storage.setItem(SESSIONS_KEY, serialize(sessions));
      return true;
    } catch {
      return false;
    }
  };

  return {
    async loadWeek(weekMonday) {
      const state = read();
      if ("ok" in state) return state;
      const sessions = completedOf(state.history)
        .filter((session) => session.weekMonday === weekMonday)
        .map(stripStatus)
        .sort(byStart);
      return { ok: true, sessions, blocked: state.history.corrupt };
    },

    async loadMarks() {
      const state = read();
      if ("ok" in state) return state;
      const recent = completedOf(state.history)
        .sort((a, b) =>
          a.completedAt === b.completedAt ? (a.id < b.id ? 1 : -1) : a.completedAt < b.completedAt ? 1 : -1,
        )
        .slice(0, MARKS_WINDOW);
      return { ok: true, marks: lastMarks(recent), blocked: state.history.corrupt };
    },

    async complete(session) {
      const parsed = parseCompletedSession(session);
      if (!parsed.ok) return failure("invalid", parsed.error);
      const state = read();
      if ("ok" in state) return state;
      const { storage, history } = state;
      if (history.corrupt) return failure("blocked", MESSAGE_BLOCKED);

      const stored = history.sessions[parsed.session.id];
      if (stored) {
        // Mismo contenido: ya estaba (también si se anuló después). Otro contenido: no se toca nada.
        return canonicalSession(stored) === canonicalSession(parsed.session)
          ? { ok: true, outcome: "existing" }
          : failure("conflict", MESSAGE_CONFLICT);
      }

      const all = Object.values(history.sessions);
      if (all.length >= SESSIONS_PER_ACCOUNT_MAX) return failure("limit", MESSAGE_LIMIT_ACCOUNT);
      if (all.filter((item) => item.weekMonday === parsed.session.weekMonday).length >= SESSIONS_PER_WEEK_MAX) {
        return failure("limit", MESSAGE_LIMIT_WEEK);
      }

      const next = { ...history.sessions, [parsed.session.id]: { ...parsed.session, status: "completed" as const } };
      if (!write(storage, next)) return failure("unavailable", MESSAGE_UNAVAILABLE);
      return { ok: true, outcome: "created" };
    },

    async voidSession(id) {
      const state = read();
      if ("ok" in state) return state;
      const { storage, history } = state;
      if (history.corrupt) return failure("blocked", MESSAGE_BLOCKED);
      const stored = history.sessions[id];
      if (!stored) return failure("not_found", MESSAGE_NOT_FOUND);
      if (stored.status === "voided") return { ok: true, outcome: "already_voided" };
      const next = { ...history.sessions, [id]: { ...stored, status: "voided" as const } };
      if (!write(storage, next)) return failure("unavailable", MESSAGE_UNAVAILABLE);
      return { ok: true, outcome: "voided" };
    },

    async replaceUnreadable() {
      const state = read();
      if ("ok" in state) return state;
      const { storage, history } = state;
      if (!history.corrupt || history.raw === null) return { ok: true };
      // Sin copia verificada no se toca `SESSIONS_KEY`.
      try {
        let key = SESSIONS_BACKUP_KEY;
        let previous = storage.getItem(key);
        for (let n = 2; previous !== null && previous !== history.raw; n++) {
          key = `${SESSIONS_BACKUP_KEY}.${n}`;
          previous = storage.getItem(key);
        }
        if (previous === null) storage.setItem(key, history.raw);
        if (storage.getItem(key) !== history.raw) return failure("unavailable", MESSAGE_BACKUP_FAILED);
        if (storage.getItem(SESSIONS_KEY) !== history.raw) return failure("unavailable", MESSAGE_UNAVAILABLE);
      } catch {
        return failure("unavailable", MESSAGE_BACKUP_FAILED);
      }
      if (!write(storage, history.sessions)) return failure("unavailable", MESSAGE_UNAVAILABLE);
      return { ok: true };
    },

    async exportCompleted() {
      const state = read();
      if ("ok" in state) return state;
      return { ok: true, sessions: completedOf(state.history).map(stripStatus).sort(byStart) };
    },
  };
}
