/**
 * OpenRep · repositorio de entrenamiento contra la API de la cuenta (`/api/weeks`).
 *
 * Cumple el mismo contrato `TrainingRepository` que el de `localStorage`, así que ni el modelo
 * ni los componentes saben dónde se guardan los datos. La función que hace las peticiones se
 * recibe por parámetro: en la aplicación es la del módulo de sesión y en los tests, una falsa.
 */

import type { LoadResult, SaveOptions, SaveResult, TrainingRepository } from "./storage.ts";
import { canonicalSession, parseCompletedSession, parseLiveDraft } from "./live-session.ts";
import type { CompletedSession } from "./live-session.ts";
import { createLocalSessionRepository, SESSIONS_KEY } from "./session-repository.ts";
import { loadTraining, STORAGE_KEY, LEGACY_STORAGE_KEY } from "./storage.ts";
import { exclusive } from "./training-store.ts";
import { demoWeek, normalizeWeekReport, weekFromInput } from "./training-model.ts";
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
    const report = normalizeWeekReport(value);
    if (weekFromInput(key) !== key || !isRecord(value) || report.discarded) throw new Error("Semana ilegible");
    weeks[key] = report.week;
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
    async save(weeks, options: SaveOptions & { current?: () => boolean } = {}): Promise<SaveResult> {
      const keys = (options.dirtyWeeks ?? Object.keys(weeks)).filter((key) => Object.hasOwn(weeks, key));
      if (keys.length === 0) return { ok: true, weeks };
      try {
        let saved: Weeks = {};
        for (let start = 0; start < keys.length; start += SAVE_CHUNK) {
          if (options.current && !options.current()) return { ok: false, reason: "unavailable" };
          const chunk = Object.fromEntries(keys.slice(start, start + SAVE_CHUNK).map((key) => [key, weeks[key]]));
          const reply = await request<{ weeks?: unknown }>(WEEKS_PATH, { method: "PUT", body: { weeks: chunk } });
          saved = readWeeks(reply.weeks);
          for (const [key, value] of Object.entries(chunk)) {
            if (JSON.stringify(saved[key]) !== JSON.stringify(normalizeWeekReport(value).week)) {
              throw new Error("No se pudo verificar el guardado.");
            }
          }
        }
        return { ok: true, weeks: saved };
      } catch {
        return { ok: false, reason: "unavailable" };
      }
    },
  };
}

// Importación voluntaria. El registro contiene referencias y huellas, nunca el contenido.
// La confirmación pertenece a una revisión exacta del origen y del registro compartido.
export const IMPORT_KEY = "openrep.import.v1:local";
const SESSION_BATCH = 20;
const changed = "Los datos han cambiado. Revisa de nuevo la selección.";
const invalid = "No se puede comprobar la copia. Los originales siguen en este navegador.";
type Kind = "weeks" | "sessions";
type Link = { to: string; hash: string; phase: "pending" | "confirmed" | "inactive"; sent?: boolean };
type Journal = { version: 1; revision: number; links: Record<string, Link> };
type Item = { key: string; hash: string };
export type Preview = { revision: number; to: string; weeks: Item[]; sessions: Item[]; pending: number };

function journal(storage: Storage): Journal {
  const raw = storage.getItem(IMPORT_KEY);
  if (raw === null) return { version: 1, revision: 0, links: {} };
  const doc = JSON.parse(raw);
  if (doc?.version !== 1 || !Number.isSafeInteger(doc.revision) || doc.revision < 1 ||
      !isRecord(doc.links) || !Object.keys(doc.links).length) throw new Error(invalid);
  for (const [key, link] of Object.entries(doc.links)) {
    if (!/^(weeks|sessions):[a-z0-9-]+$/i.test(key) || !isRecord(link) ||
        typeof link.to !== "string" || !link.to || typeof link.hash !== "string" ||
        (link.sent !== undefined && typeof link.sent !== "boolean") ||
        !/^[a-f0-9]{64}$/.test(link.hash) ||
        !["pending", "confirmed", "inactive"].includes(String(link.phase))) throw new Error(invalid);
  }
  return doc;
}

async function digest(content: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
  return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, "0")).join("");
}

async function source(storage: Storage) {
  const keys = [STORAGE_KEY, LEGACY_STORAGE_KEY, SESSIONS_KEY, "openrep.live.v1:local"];
  const values = keys.map(key => storage.getItem(key));
  const unchanged = () => {
    if (keys.some((key, index) => storage.getItem(key) !== values[index])) throw new Error(changed);
  };
  const local = loadTraining(storage);
  if (local.corrupt || local.unavailable || local.warning) throw new Error(invalid);
  const history = createLocalSessionRepository(() => storage);
  const validity = await history.loadMarks();
  if (!validity.ok || validity.blocked) throw new Error(invalid);
  const result = await history.exportCompleted();
  const raw = storage.getItem("openrep.live.v1:local");
  const live = raw === null ? null : parseLiveDraft(raw);
  if (!result.ok || (raw !== null && live?.scope !== "local")) throw new Error(invalid);
  const demo = JSON.stringify(normalizeWeekReport(demoWeek()).week);
  const weeks = Object.fromEntries(Object.entries(local.weeks).filter(([, week]) => JSON.stringify(week) !== demo));
  const sessions = Object.fromEntries(result.sessions.filter(s => s.id !== live?.id).map(s => [s.id, s]));
  unchanged();
  return { weeks, sessions, unchanged };
}

type Source = Awaited<ReturnType<typeof source>>;
function fingerprint(data: Source, kind: Kind, key: string) {
  const item = data[kind][key];
  if (!item) throw new Error(changed);
  return digest(kind === "weeks" ? JSON.stringify(data.weeks[key]) : canonicalSession(data.sessions[key]));
}

type Eligible = (ids: readonly string[]) => Promise<readonly string[]>;
export async function previewImport(storage: Storage, to: string, eligible?: Eligible): Promise<Preview> {
  const log = journal(storage);
  const data = await source(storage);
  const list = (kind: Kind) => Promise.all(Object.keys(data[kind]).sort().filter(key => {
    const link = log.links[kind + ":" + key];
    return !link || link.to === to;
  }).map(async key => ({ key, hash: await fingerprint(data, kind, key) })));
  const weeks = await list("weeks");
  let sessions = await list("sessions");
  if (eligible && sessions.length) {
    const allowed = new Set(await eligible(sessions.map(s => s.key)));
    sessions = sessions.filter(s => allowed.has(s.key));
  }
  data.unchanged();
  if (journal(storage).revision !== log.revision) throw new Error(changed);
  return { revision: log.revision, to, weeks, sessions,
    pending: Object.values(log.links).filter(link => link.to === to && link.phase === "pending").length };
}

async function importWeeks(request: ApiRequest, weeks: Weeks) {
  const keys = Object.keys(weeks);
  let result;
  try {
    result = await request<{ createdMondays: string[]; existingMondays: string[] }>(
      "/api/v2/imports/weeks", { body: { weeks } });
  } catch (reason) {
    if (isRecord(reason) && reason.code === "import_conflict" && isRecord(reason.data) &&
        Array.isArray(reason.data.conflictMondays)) {
      const conflicts = keys.filter(key => (reason.data as { conflictMondays: string[] }).conflictMondays.includes(key));
      throw new Error("Conflicto. No se ha copiado este lote de semanas. " + conflicts.join(", "));
    }
    throw reason;
  }
  if (!Array.isArray(result.createdMondays) || !Array.isArray(result.existingMondays) ||
      [...result.createdMondays, ...result.existingMondays].sort().join() !== keys.sort().join()) throw new Error(invalid);
  return result;
}

type SessionDetail = (session: CompletedSession) => Promise<boolean>;

async function checkSessions(request: ApiRequest, sessions: CompletedSession[], checkAccess: () => void,
  detail?: SessionDetail) {
  const active = new Map<string, CompletedSession>();
  if (detail) {
    // En una cuenta activada el listado antiguo puede omitir correcciones y bajas.
    for (const item of sessions) {
      checkAccess();
      if (await detail(item)) active.set(item.id, item);
    }
    return active;
  }
  for (const monday of new Set(sessions.map(s => s.weekMonday))) {
    checkAccess();
    const reply = await request<{ sessions: unknown[] }>("/api/sessions?week=" + encodeURIComponent(monday));
    if (!Array.isArray(reply.sessions)) throw new Error(invalid);
    for (const value of reply.sessions) {
      const parsed = parseCompletedSession(value);
      if (!parsed.ok || parsed.session.weekMonday !== monday) throw new Error(invalid);
      active.set(parsed.session.id, parsed.session);
    }
  }
  for (const item of sessions) {
    const saved = active.get(item.id);
    if (saved && canonicalSession(saved) !== canonicalSession(item)) throw new Error("Hay otra versión de la sesión.");
  }
  return active;
}

/** Solo se llama tras confirmar. La misma exclusión cubre altas de semanas y ediciones normales. */
export function confirmImport(storage: Storage, request: ApiRequest, checkAccess: () => void,
  preview: Preview, selected: Record<Kind, boolean>, detail?: SessionDetail, eligible?: Eligible) {
  return exclusive("weeks", async () => {
    checkAccess();
    const log = journal(storage);
    if (log.revision !== preview.revision) throw new Error(changed);
    const summary = { created: 0, existing: 0, inactive: 0 };
    const persist = () => {
      checkAccess();
      if (journal(storage).revision !== log.revision) throw new Error(changed);
      log.revision++;
      const raw = JSON.stringify(log);
      storage.setItem(IMPORT_KEY, raw);
      if (storage.getItem(IMPORT_KEY) !== raw) throw new Error(invalid);
    };
    const kinds = (["weeks", "sessions"] as const).filter(kind => selected[kind] && preview[kind].length);
    if (!kinds.length) return summary;
    const verified = async (kind: Kind, items: Item[]) => {
      checkAccess();
      const data = await source(storage);
      if (kind === "sessions" && eligible) {
        const allowed = new Set(await eligible(items.map(item => item.key)));
        if (!items.every(item => allowed.has(item.key))) throw new Error(changed);
      }
      for (const { key, hash } of items) {
        const link = log.links[kind + ":" + key];
        if ((link && (link.to !== preview.to || link.hash !== hash)) ||
            await fingerprint(data, kind, key) !== hash) throw new Error(changed);
      }
      checkAccess();
      data.unchanged();
      return data;
    };
    // Distinguir las reservas anteriores de las que vamos a crear ahora. En el primer
    // envío decide el servidor sobre el lote completo, incluidos los lunes en conflicto.
    const resumingWeeks = preview.weeks.some(({ key }) => log.links["weeks:" + key]);
    for (const kind of kinds) {
      const data = await verified(kind, preview[kind]);
      for (const { key, hash } of preview[kind]) {
        log.links[kind + ":" + key] ??= { to: preview.to, hash, phase: "pending", sent: false };
      }
      if (kind === "weeks" && resumingWeeks) {
        // Un POST sin acuse puede haberse aplicado. Cotejar toda la selección bajo
        // el bloqueo antes de enviar siquiera el primer lote de esta confirmación.
        checkAccess();
        const reply = await request<{ weeks: unknown }>(WEEKS_PATH);
        checkAccess();
        data.unchanged();
        const saved = readWeeks(reply.weeks);
        const conflicts: string[] = [];
        let progress = false;
        for (const { key } of preview.weeks) {
          const link = log.links["weeks:" + key];
          if (!Object.hasOwn(saved, key) && link.phase === "pending") continue;
          // La ausencia de una semana antes confirmada no permite volver a crearla.
          if (link.phase === "inactive" || JSON.stringify(saved[key]) !== JSON.stringify(data.weeks[key])) {
            conflicts.push(key);
            continue;
          }
          if (link.phase === "pending") progress = true;
          link.phase = "confirmed";
          summary.existing++;
        }
        if (conflicts.length) {
          if (progress) persist();
          const matches = summary.existing === 1 ? "1 semana coincide" : `${summary.existing} semanas coinciden`;
          throw new Error(`Conflicto en ${conflicts.join(", ")}. ${matches}. No se ha enviado el lote.`);
        }
      }
    }
    persist();
    for (const kind of kinds) {
      const size = kind === "weeks" ? SAVE_CHUNK : SESSION_BATCH;
      for (let start = 0; start < preview[kind].length; start += size) {
        const items = preview[kind].slice(start, start + size);
        const data = await verified(kind, items);
        const link = (key: string) => log.links[kind + ":" + key];
        const fresh = items.filter(item => link(item.key).phase === "pending");
        if (kind === "weeks") {
          if (!fresh.length) continue;
          const batch = Object.fromEntries(fresh.map(({ key }) => [key, data.weeks[key]]));
          checkAccess();
          data.unchanged();
          const result = await importWeeks(request, batch);
          summary.created += result.createdMondays.length;
          summary.existing += result.existingMondays.length;
          for (const { key } of fresh) link(key).phase = "confirmed";
        } else {
          const created = new Set<string>();
          // Los índices anteriores sin "sent" también pueden haber perdido el acuse.
          const uncertain = fresh.filter(item => link(item.key).sent !== false);
          if (uncertain.length) {
            const prior = await checkSessions(request, uncertain.map(({ key }) => data.sessions[key]), checkAccess, detail);
            for (const { key } of uncertain) {
              checkAccess();
              if (!prior.has(key)) {
                if (!detail) throw new Error(invalid);
                link(key).phase = "inactive";
              } else link(key).phase = "confirmed";
            }
            data.unchanged();
            persist();
          }
          const unsent = fresh.filter(item => link(item.key).sent === false);
          if (unsent.length) {
            const sessions = unsent.map(({ key }) => data.sessions[key]);
            for (const { key } of unsent) link(key).sent = true;
            persist();
            checkAccess();
            data.unchanged();
            const reply = await request<{ results: { id: string; outcome: string }[] }>("/api/sessions", { body: { sessions } });
            if (!Array.isArray(reply.results) || reply.results.length !== unsent.length) throw new Error(invalid);
            for (const { key } of unsent) {
              const result = reply.results.find(r => r.id === key);
              if (result?.outcome === "created") created.add(key);
              else if (result?.outcome !== "existing") throw new Error(invalid);
            }
          }
          checkAccess();
          const active = await checkSessions(request, items.map(({ key }) => data.sessions[key]), checkAccess, detail);
          for (const { key } of items) {
            checkAccess();
            const valid = link(key).phase !== "inactive" && active.has(key);
            link(key).phase = valid ? "confirmed" : "inactive";
            if (!valid) summary.inactive++;
            else if (created.has(key)) summary.created++;
            else summary.existing++;
          }
        }
        data.unchanged();
        persist();
      }
    }
    return summary;
  });
}
