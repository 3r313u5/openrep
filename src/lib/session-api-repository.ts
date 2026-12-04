/**
 * OpenRep · repositorio de sesiones en vivo contra la API de la cuenta (`/api/sessions`).
 *
 * Cumple el mismo contrato `SessionRepository` que el local. La función que hace las peticiones
 * se recibe por parámetro (en la aplicación es `api()` del módulo de sesión, y en los tests una
 * falsa), así que este archivo no importa nada de la interfaz.
 *
 * **Nunca lanza.** Todo fallo se traduce a una razón (contrato §10.5):
 *   estado 0, 5xx o 429 → `unavailable` · 400 y 413 → `invalid` · 401 → `unauthorized` ·
 *   404 → `not_found` · 409 `session_conflict` → `conflict` · 409 `session_mismatch` →
 *   `mismatch` · 409 `sessions_limit` → `limit`.
 * Lo que no se reconoce (otro 4xx, un error sin forma de `ApiError`, una respuesta inesperada)
 * es `unavailable`: no se sabe si se guardó, así que el envío se queda pendiente y se reintenta
 * con la misma carga, que es idempotente por `id`.
 */

import type { ApiRequest } from "./api-repository.ts";
import { parseCompletedSession, parseSetValues, parseTarget } from "./live-session.ts";
import type { CompletedSession, Mark, Marks } from "./live-session.ts";
import { failure, MESSAGE_UNAVAILABLE } from "./session-repository.ts";
import type { SessionFailure, SessionFailureReason, SessionRepository } from "./session-repository.ts";
import { exerciseById } from "./training-exercises.ts";
import { weekFromInput } from "./training-model.ts";

export const SESSIONS_PATH = "/api/sessions";
export const SESSIONS_MARKS_PATH = "/api/sessions/marks";
export const sessionVoidPath = (id: string): string => `${SESSIONS_PATH}/${encodeURIComponent(id)}/void`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Traduce lo que lanza `api()` (un `ApiError` con `status`, `code` y `message`) sin importarlo:
 * la forma es lo que cuenta, y un error de otro tipo es `unavailable`.
 */
export function translateApiError(error: unknown): SessionFailure {
  const e = isRecord(error) || error instanceof Error ? (error as { status?: unknown; code?: unknown; message?: unknown }) : {};
  const status = typeof e.status === "number" ? e.status : null;
  const code = typeof e.code === "string" ? e.code : "";
  const message = typeof e.message === "string" && e.message !== "" ? e.message : MESSAGE_UNAVAILABLE;
  let reason: SessionFailureReason = "unavailable";
  if (status === null || status === 0 || status >= 500 || status === 429) reason = "unavailable";
  else if (status === 400 || status === 413) reason = "invalid";
  else if (status === 401) reason = "unauthorized";
  else if (status === 404) reason = "not_found";
  else if (status === 409 && code === "session_conflict") reason = "conflict";
  else if (status === 409 && code === "session_mismatch") reason = "mismatch";
  else if (status === 409 && code === "sessions_limit") reason = "limit";
  // Los avisos de red y de servidor usan el texto de siempre, no el técnico.
  return failure(reason, reason === "unavailable" && (status === null || status === 0) ? MESSAGE_UNAVAILABLE : message);
}

/** Una respuesta con la forma equivocada: no se sabe qué pasó en el servidor. */
const unexpected = (): SessionFailure => failure("unavailable", MESSAGE_UNAVAILABLE);

function readTime(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

/** Una marca del servidor pasada por la validación del dominio; `null` si algo no cuadra. */
function readMark(key: string, value: unknown): Mark | null {
  const exercise = exerciseById(key);
  if (exercise === null || !isRecord(value) || value.exerciseId !== exercise.id) return null;
  const completedAt = readTime(value.completedAt);
  if (typeof value.sessionId !== "string" || completedAt === null || !Array.isArray(value.sets)) return null;
  const sets: Mark["sets"] = [];
  for (const entry of value.sets) {
    if (!isRecord(entry) || (entry.source !== "tap" && entry.source !== "plan")) return null;
    const values = parseSetValues({ reps: entry.reps, weightKg: entry.weightKg, rir: entry.rir });
    if (!values.ok) return null;
    sets.push({ ...values.values, source: entry.source });
  }
  let target: Mark["target"] = null;
  if (value.target !== null) {
    const parsed = parseTarget(value.target);
    if (!parsed.ok) return null;
    target = parsed.target;
  }
  const best = value.bestE1rmKg;
  if (best !== null && !(typeof best === "number" && Number.isFinite(best) && best > 0)) return null;
  return { exerciseId: exercise.id, sessionId: value.sessionId, completedAt, sets, target, bestE1rmKg: best };
}

/** Marcas del servidor: solo las válidas, ninguna «arreglada». */
export function readMarks(raw: unknown): Marks {
  const marks: Marks = {};
  if (!isRecord(raw)) return marks;
  for (const [key, value] of Object.entries(raw)) {
    const mark = readMark(key, value);
    if (mark !== null) marks[mark.exerciseId] = mark;
  }
  return marks;
}

export function createApiSessionRepository(request: ApiRequest): SessionRepository {
  /** Ejecuta la petición y devuelve la respuesta o el fallo ya traducido. */
  const call = async <T>(path: string, init?: { method?: string; body?: unknown }): Promise<T | SessionFailure> => {
    try {
      return await request<T>(path, init);
    } catch (error) {
      return translateApiError(error);
    }
  };
  const failed = (value: unknown): value is SessionFailure =>
    isRecord(value) && value.ok === false && typeof value.reason === "string" && typeof value.message === "string";

  return {
    async loadWeek(weekMonday) {
      if (weekFromInput(weekMonday) !== weekMonday) return failure("invalid", "La semana no es un lunes válido.");
      const reply = await call<{ sessions?: unknown }>(`${SESSIONS_PATH}?week=${encodeURIComponent(weekMonday)}`);
      if (failed(reply)) return reply;
      if (!isRecord(reply) || !Array.isArray(reply.sessions)) return unexpected();
      const sessions: CompletedSession[] = [];
      for (const entry of reply.sessions) {
        // Una sesión que ya no valida se omite: nunca se convierte en otra cosa.
        const parsed = parseCompletedSession(entry);
        if (parsed.ok && parsed.session.weekMonday === weekMonday) sessions.push(parsed.session);
      }
      return { ok: true, sessions, blocked: false };
    },

    async loadMarks() {
      const reply = await call<{ marks?: unknown }>(SESSIONS_MARKS_PATH);
      if (failed(reply)) return reply;
      if (!isRecord(reply) || !isRecord(reply.marks)) return unexpected();
      return { ok: true, marks: readMarks(reply.marks), blocked: false };
    },

    async complete(session) {
      const parsed = parseCompletedSession(session);
      if (!parsed.ok) return failure("invalid", parsed.error);
      const reply = await call<{ results?: unknown }>(SESSIONS_PATH, {
        method: "POST",
        body: { sessions: [parsed.session] },
      });
      if (failed(reply)) return reply;
      const first = isRecord(reply) && Array.isArray(reply.results) && reply.results.length === 1 ? reply.results[0] : null;
      if (!isRecord(first) || first.id !== parsed.session.id) return unexpected();
      if (first.outcome !== "created" && first.outcome !== "existing") return unexpected();
      return { ok: true, outcome: first.outcome };
    },

    async voidSession(id) {
      const reply = await call<{ id?: unknown; outcome?: unknown }>(sessionVoidPath(id), { method: "POST" });
      if (failed(reply)) return reply;
      if (!isRecord(reply) || (reply.outcome !== "voided" && reply.outcome !== "already_voided")) return unexpected();
      return { ok: true, outcome: reply.outcome };
    },

    /** En la cuenta no hay historial ilegible que sustituir. */
    async replaceUnreadable() {
      return { ok: true };
    },

    /** Las sesiones de la cuenta no se copian a ninguna parte: solo se exporta lo local. */
    async exportCompleted() {
      return { ok: true, sessions: [] };
    },
  };
}
