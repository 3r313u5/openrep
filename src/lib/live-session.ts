/**
 * OpenRep · dominio de la sesión en vivo.
 *
 * Puro: sin DOM, sin React y sin almacenamiento. Lo usan por igual el cliente (borrador,
 * repositorios, controlador, interfaz) y el servidor (validación de la API), así que todo lo que
 * hay aquí se puede ejecutar en Node o en el navegador.
 *
 * Reglas que atraviesan el módulo (contrato §4):
 *
 *   I1  `null` = «sin dato»        `0` = «cero explícito» (0 kg sin carga, RIR 0 al fallo,
 *       descanso 0 sin descanso). Ningún paso convierte uno en otro. No existe la serie de 0
 *       repeticiones ni el objetivo de 0 series.
 *   I2  La semana de una sesión es la de `monday(startedAt)` (reloj de Madrid) y se fija al empezar.
 *   I3  Cada sesión cuenta una sola vez por `id`.
 *
 * Todas las funciones son puras, no mutan lo que reciben y no lanzan con entradas raras: lo
 * inválido sale como `{ ok: false, error }`, `null` o un valor neutro.
 */

import { estimateOneRepMax, exerciseById } from "./training-exercises.ts";
import type { ExerciseId } from "./training-exercises.ts";
import { formatReading, monday, weekFromInput } from "./training-model.ts";
import type { ExerciseCounts } from "./training-model.ts";

// ───────────────────────────── Tipos (contrato §2.2) ─────────────────────────────

/** Ámbito de un borrador: `local` (sin cuenta) o `u:<userId opaco>`, nunca el correo. */
export type DraftScope = "local" | `u:${string}`;
export type SetSource = "tap" | "plan";

export interface SessionTarget {
  /** Entero 1..20: un ejercicio planificado siempre tiene series (ni `null` ni 0). */
  sets: number;
  /** Entero 1..30 · `null` = sin objetivo. */
  reps: number | null;
  /** 0..1000 en pasos de 0,25 · 0 = sin carga externa (explícito) · `null` = sin dato. */
  weightKg: number | null;
  /** 0..10 en pasos de 0,5 · 0 = al fallo (explícito) · `null` = sin dato. */
  rir: number | null;
  /** 0..600 en pasos de 15 · 0 = sin descanso (explícito) · `null` = sin temporizador. */
  restSec: number | null;
}

export interface SetValues {
  reps: number | null;
  weightKg: number | null;
  rir: number | null;
}

export interface PerformedSet extends SetValues {
  exerciseId: ExerciseId;
  completedAt: string;
  source: SetSource;
}

export interface PlannedExercise {
  exerciseId: ExerciseId;
  target: SessionTarget;
}

export interface CompletedSession {
  id: string;
  weekMonday: string;
  /** ISO UTC. */
  startedAt: string;
  /** ISO UTC. */
  completedAt: string;
  /** 1..15 ejercicios distintos, en orden de pantalla. */
  plan: PlannedExercise[];
  /** ≥ 1 serie; ≤ 20 por ejercicio; cada `exerciseId` está en `plan`. */
  sets: PerformedSet[];
}

export interface StoredSession extends CompletedSession {
  status: "completed" | "voided";
}

export interface LiveDraft {
  version: 1;
  id: string;
  scope: DraftScope;
  weekMonday: string;
  startedAt: string;
  plan: PlannedExercise[];
  sets: PerformedSet[];
  rest: { exerciseId: ExerciseId; endsAt: string } | null;
  status: "active" | "finishing";
  /** Solo en `finishing`: la carga exacta que se envía y reenvía. */
  frozen: CompletedSession | null;
}

export interface Mark {
  exerciseId: ExerciseId;
  sessionId: string;
  completedAt: string;
  sets: Array<SetValues & { source: SetSource }>;
  target: SessionTarget | null;
  /** Solo de series con peso > 0, repeticiones y RIR anotados; si no, `null`. */
  bestE1rmKg: number | null;
}

export type Marks = Partial<Record<ExerciseId, Mark>>;
export type LiveResult = { ok: true; draft: LiveDraft } | { ok: false; error: string };

// ───────────────────────────── Tipos y constantes añadidos por P1 ─────────────────────────────

/** Una sesión tal y como la leen los cálculos: con o sin `status` (sin él cuenta como completada). */
export type SessionRecord = CompletedSession & { status?: StoredSession["status"] };

export type ParsedSession =
  | { ok: true; session: CompletedSession }
  | { ok: false; error: string; path: string };

export type ParsedStoredSession =
  | { ok: true; session: StoredSession }
  | { ok: false; error: string; path: string };

/** Instante aceptado por las funciones con reloj: `Date`, milisegundos o texto ISO. */
export type Instant = Date | number | string;

export const LIVE_LIMITS = Object.freeze({
  planMax: 15,
  targetSetsMax: 20,
  setsPerExerciseMax: 20,
  repsMin: 1,
  repsMax: 30,
  weightMaxKg: 1000,
  weightStepKg: 0.25,
  rirMax: 10,
  rirStep: 0.5,
  restMaxSec: 600,
  restStepSec: 15,
});

/** Objetivo con el que se precarga un ejercicio sin marca previa (contrato §2.3). */
export const DEFAULT_TARGET: Readonly<SessionTarget> = Object.freeze({
  sets: 3,
  reps: 10,
  weightKg: null,
  rir: 2,
  restSec: 90,
});

export const REST_EXTEND_SEC = 15;
/** Si el reloj del dispositivo da una hora inutilizable, las funciones con reloj se acotan a este rango. */
const MIN_YEAR = 2000;
const MAX_YEAR = 2200;
const MIN_MS = Date.UTC(MIN_YEAR, 0, 1);
const MAX_MS = Date.UTC(MAX_YEAR, 11, 31, 23, 59, 59, 999);

// ───────────────────────────── Tiempo ─────────────────────────────

/** Fecha válida y del rango admitido (año 2000–2200), o `null`. */
function toDate(value: unknown): Date | null {
  let date: Date;
  if (value instanceof Date) date = new Date(value.getTime());
  else if (typeof value === "number" || typeof value === "string") date = new Date(value);
  else return null;
  const time = date.getTime();
  return Number.isFinite(time) && time >= MIN_MS && time <= MAX_MS ? date : null;
}

/** El instante dado o, si no sirve, la hora actual acotada: las funciones con reloj nunca lanzan. */
function instant(now: unknown): Date {
  const direct = toDate(now);
  if (direct) return direct;
  const current = Date.now();
  return new Date(Math.min(MAX_MS, Math.max(MIN_MS, Number.isFinite(current) ? current : MIN_MS)));
}

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

/**
 * Lunes (`YYYY-MM-DD`) de la semana ISO en la que empieza la sesión, según el reloj de Madrid.
 * `null` si la fecha no es válida o cae fuera de 2000–2200.
 */
export function sessionWeek(startedAt: Instant): string | null {
  const date = toDate(startedAt);
  return date ? monday(date) : null;
}

// ───────────────────────────── UUID ─────────────────────────────

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Parte de `crypto` que se usa; `globalThis.crypto` la cumple, y los tests pasan uno falso. */
export interface CryptoLike {
  randomUUID?: () => string;
  getRandomValues?: (array: Uint8Array) => Uint8Array;
}

/**
 * UUID v4 en minúsculas. Usa `randomUUID` si existe y, si no (HTTP por red local no es contexto
 * seguro), lo construye con `getRandomValues`. Sin ninguna de las dos, último recurso:
 * `Math.random`, que basta porque el `id` solo debe ser único dentro de la cuenta.
 */
export function newSessionId(cryptoLike?: CryptoLike | null): string {
  const source: CryptoLike | undefined =
    cryptoLike === undefined ? (globalThis as { crypto?: CryptoLike }).crypto : (cryptoLike ?? undefined);
  try {
    if (typeof source?.randomUUID === "function") {
      const value = String(source.randomUUID()).toLowerCase();
      if (UUID_V4.test(value)) return value;
    }
  } catch {
    // Cae al siguiente método.
  }
  const bytes = new Uint8Array(16);
  let filled = false;
  try {
    if (typeof source?.getRandomValues === "function") {
      source.getRandomValues(bytes);
      filled = true;
    }
  } catch {
    filled = false;
  }
  if (!filled) for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// ───────────────────────────── Lectura estricta ─────────────────────────────

/** Fallo de validación con la ruta del campo. Solo circula dentro de este módulo. */
class Invalid extends Error {
  path: string;
  constructor(path: string, message: string) {
    super(message);
    this.path = path;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const at = (base: string, key: string | number): string =>
  typeof key === "number" ? `${base}[${key}]` : base === "" ? key : `${base}.${key}`;

const onStep = (value: number, step: number): boolean =>
  Math.abs(value / step - Math.round(value / step)) < 1e-7;

/** Objeto con exactamente estas claves: una desconocida o ausente es un error. */
function strictRecord(value: unknown, path: string, keys: readonly string[]): Record<string, unknown> {
  if (!isRecord(value)) throw new Invalid(path, "Debe ser un objeto.");
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) throw new Invalid(at(path, key), "Clave desconocida.");
  }
  for (const key of keys) {
    if (!(key in value)) throw new Invalid(at(path, key), "Falta el campo.");
  }
  return value;
}

function readInt(value: unknown, path: string, min: number, max: number, message: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new Invalid(path, message);
  }
  return value + 0; // normaliza -0
}

function readStepped(
  value: unknown,
  path: string,
  max: number,
  step: number,
  message: string,
): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > max || !onStep(value, step)) {
    throw new Invalid(path, message);
  }
  return value + 0;
}

const REPS_MESSAGE = `Las repeticiones deben ser un entero de ${LIVE_LIMITS.repsMin} a ${LIVE_LIMITS.repsMax}, o quedar sin dato.`;
const WEIGHT_MESSAGE = "El peso debe estar entre 0 y 1000 kg en pasos de 0,25, o quedar sin dato.";
const RIR_MESSAGE = "El RIR debe estar entre 0 y 10 en pasos de 0,5, o quedar sin dato.";
const REST_MESSAGE = "El descanso debe estar entre 0 y 600 s en pasos de 15, o quedar sin temporizador.";
const TARGET_SETS_MESSAGE = `Las series del objetivo deben ser un entero de 1 a ${LIVE_LIMITS.targetSetsMax}.`;

const readReps = (value: unknown, path: string): number | null =>
  value === null ? null : readInt(value, path, LIVE_LIMITS.repsMin, LIVE_LIMITS.repsMax, REPS_MESSAGE);
const readWeight = (value: unknown, path: string): number | null =>
  value === null ? null : readStepped(value, path, LIVE_LIMITS.weightMaxKg, LIVE_LIMITS.weightStepKg, WEIGHT_MESSAGE);
const readRir = (value: unknown, path: string): number | null =>
  value === null ? null : readStepped(value, path, LIVE_LIMITS.rirMax, LIVE_LIMITS.rirStep, RIR_MESSAGE);
const readRest = (value: unknown, path: string): number | null =>
  value === null ? null : readStepped(value, path, LIVE_LIMITS.restMaxSec, LIVE_LIMITS.restStepSec, REST_MESSAGE);

function readExerciseId(value: unknown, path: string): ExerciseId {
  const exercise = exerciseById(value);
  if (exercise === null) throw new Invalid(path, "Ese ejercicio no está en el catálogo.");
  return exercise.id;
}

/** Texto ISO UTC estricto → su forma normalizada (`toISOString`, con milisegundos). */
function readTime(value: unknown, path: string): string {
  const date = typeof value === "string" && ISO_UTC.test(value) ? toDate(value) : null;
  if (date === null || date.toISOString().slice(0, 19) !== (value as string).slice(0, 19)) {
    throw new Invalid(path, "Debe ser una fecha ISO UTC válida (por ejemplo 2026-12-04T10:30:00Z).");
  }
  return date.toISOString();
}

function readTarget(value: unknown, path: string): SessionTarget {
  const o = strictRecord(value, path, ["sets", "reps", "weightKg", "rir", "restSec"]);
  return {
    sets: readInt(o.sets, at(path, "sets"), 1, LIVE_LIMITS.targetSetsMax, TARGET_SETS_MESSAGE),
    reps: readReps(o.reps, at(path, "reps")),
    weightKg: readWeight(o.weightKg, at(path, "weightKg")),
    rir: readRir(o.rir, at(path, "rir")),
    restSec: readRest(o.restSec, at(path, "restSec")),
  };
}

function readValues(value: unknown, path: string): SetValues {
  if (!isRecord(value)) throw new Invalid(path, "Debe ser un objeto.");
  return {
    // Un campo ausente (`undefined`) no es `null`: no pasa ningún lector.
    reps: readReps(value.reps, at(path, "reps")),
    weightKg: readWeight(value.weightKg, at(path, "weightKg")),
    rir: readRir(value.rir, at(path, "rir")),
  };
}

function readPlan(value: unknown, path: string, min: number): PlannedExercise[] {
  if (!Array.isArray(value)) throw new Invalid(path, "Debe ser una lista.");
  if (value.length < min || value.length > LIVE_LIMITS.planMax) {
    throw new Invalid(path, `El plan debe tener de ${min} a ${LIVE_LIMITS.planMax} ejercicios.`);
  }
  const seen = new Set<string>();
  return value.map((entry, index) => {
    const p = at(path, index);
    const o = strictRecord(entry, p, ["exerciseId", "target"]);
    const exerciseId = readExerciseId(o.exerciseId, at(p, "exerciseId"));
    if (seen.has(exerciseId)) throw new Invalid(at(p, "exerciseId"), "Ejercicio duplicado en el plan.");
    seen.add(exerciseId);
    return { exerciseId, target: readTarget(o.target, at(p, "target")) };
  });
}

function readSets(value: unknown, path: string, plan: readonly PlannedExercise[], min: number): PerformedSet[] {
  if (!Array.isArray(value)) throw new Invalid(path, "Debe ser una lista.");
  if (value.length < min) throw new Invalid(path, "Hace falta al menos una serie.");
  const inPlan = new Set<string>(plan.map((entry) => entry.exerciseId));
  const perExercise = new Map<string, number>();
  return value.map((entry, index) => {
    const p = at(path, index);
    const o = strictRecord(entry, p, ["exerciseId", "reps", "weightKg", "rir", "completedAt", "source"]);
    const exerciseId = readExerciseId(o.exerciseId, at(p, "exerciseId"));
    if (!inPlan.has(exerciseId)) throw new Invalid(at(p, "exerciseId"), "El ejercicio no está en el plan de la sesión.");
    const count = (perExercise.get(exerciseId) ?? 0) + 1;
    if (count > LIVE_LIMITS.setsPerExerciseMax) {
      throw new Invalid(p, `Como mucho ${LIVE_LIMITS.setsPerExerciseMax} series por ejercicio.`);
    }
    perExercise.set(exerciseId, count);
    if (o.source !== "tap" && o.source !== "plan") throw new Invalid(at(p, "source"), "La fuente debe ser «tap» o «plan».");
    return {
      exerciseId,
      reps: readReps(o.reps, at(p, "reps")),
      weightKg: readWeight(o.weightKg, at(p, "weightKg")),
      rir: readRir(o.rir, at(p, "rir")),
      completedAt: readTime(o.completedAt, at(p, "completedAt")),
      source: o.source,
    };
  });
}

const SESSION_KEYS = ["id", "weekMonday", "startedAt", "completedAt", "plan", "sets"] as const;

function readSession(
  raw: unknown,
  withStatus: boolean,
  base: string,
): { session: CompletedSession; status: StoredSession["status"] | null } {
  const o = strictRecord(raw, base, withStatus ? [...SESSION_KEYS, "status"] : SESSION_KEYS);
  if (typeof o.id !== "string" || !UUID_V4.test(o.id)) {
    throw new Invalid(at(base, "id"), "El id debe ser un UUID v4 en minúsculas.");
  }
  const startedAt = readTime(o.startedAt, at(base, "startedAt"));
  const completedAt = readTime(o.completedAt, at(base, "completedAt"));
  if (Date.parse(completedAt) < Date.parse(startedAt)) {
    throw new Invalid(at(base, "completedAt"), "La sesión no puede terminar antes de empezar.");
  }
  if (typeof o.weekMonday !== "string" || weekFromInput(o.weekMonday) !== o.weekMonday) {
    throw new Invalid(at(base, "weekMonday"), "La semana debe ser un lunes válido (YYYY-MM-DD).");
  }
  if (o.weekMonday !== sessionWeek(startedAt)) {
    throw new Invalid(at(base, "weekMonday"), "La semana no corresponde al inicio de la sesión.");
  }
  const plan = readPlan(o.plan, at(base, "plan"), 1);
  const sets = readSets(o.sets, at(base, "sets"), plan, 1);
  sets.forEach((set, index) => {
    if (Date.parse(set.completedAt) < Date.parse(startedAt) || Date.parse(set.completedAt) > Date.parse(completedAt)) {
      throw new Invalid(at(at(at(base, "sets"), index), "completedAt"), "La serie debe caer entre el inicio y el fin de la sesión.");
    }
  });
  let status: StoredSession["status"] | null = null;
  if (withStatus) {
    if (o.status !== "completed" && o.status !== "voided") {
      throw new Invalid(at(base, "status"), "El estado debe ser «completed» o «voided».");
    }
    status = o.status;
  }
  return { session: { id: o.id, weekMonday: o.weekMonday, startedAt, completedAt, plan, sets }, status };
}

function failure(error: unknown): { ok: false; error: string; path: string } {
  if (error instanceof Invalid) return { ok: false, error: error.message, path: error.path };
  return { ok: false, error: "No se puede leer la sesión.", path: "" };
}

/**
 * Valida una sesión terminada, de forma estricta (claves desconocidas = error). Devuelve la
 * sesión **normalizada** (fechas con milisegundos) para que `canonicalSession` sea estable.
 */
export function parseCompletedSession(raw: unknown): ParsedSession {
  try {
    return { ok: true, session: readSession(raw, false, "").session };
  } catch (error) {
    return failure(error);
  }
}

/** Igual que `parseCompletedSession`, pero con `status` (el formato en que se almacena). */
export function parseStoredSession(raw: unknown): ParsedStoredSession {
  try {
    const { session, status } = readSession(raw, true, "");
    return { ok: true, session: { ...session, status: status as StoredSession["status"] } };
  } catch (error) {
    return failure(error);
  }
}

/** Valida un objetivo escrito por una persona o leído de fuera. Sin tocar el borrador. */
export function parseTarget(raw: unknown): { ok: true; target: SessionTarget } | { ok: false; error: string } {
  try {
    return { ok: true, target: readTarget(raw, "") };
  } catch (error) {
    return { ok: false, error: error instanceof Invalid ? error.message : "Objetivo no válido." };
  }
}

/** Valida los valores de una serie (repeticiones, peso y RIR; `null` = sin dato). */
export function parseSetValues(raw: unknown): { ok: true; values: SetValues } | { ok: false; error: string } {
  try {
    return { ok: true, values: readValues(raw, "") };
  } catch (error) {
    return { ok: false, error: error instanceof Invalid ? error.message : "Valores no válidos." };
  }
}

/**
 * JSON con las claves en orden fijo, para comparar el contenido de un reintento. Dos sesiones
 * con el mismo contenido dan el mismo texto aunque sus objetos traigan las claves desordenadas.
 */
export function canonicalSession(session: CompletedSession): string {
  const s: Partial<CompletedSession> = isRecord(session) ? session : {};
  const list = <T>(value: T[] | undefined): T[] => (Array.isArray(value) ? value : []);
  const target = (t: Partial<SessionTarget> | undefined) => ({
    sets: t?.sets ?? null,
    reps: t?.reps ?? null,
    weightKg: t?.weightKg ?? null,
    rir: t?.rir ?? null,
    restSec: t?.restSec ?? null,
  });
  return JSON.stringify({
    id: s.id ?? null,
    weekMonday: s.weekMonday ?? null,
    startedAt: s.startedAt ?? null,
    completedAt: s.completedAt ?? null,
    plan: list(s.plan).map((entry) => ({ exerciseId: entry?.exerciseId ?? null, target: target(entry?.target) })),
    sets: list(s.sets).map((set) => ({
      exerciseId: set?.exerciseId ?? null,
      reps: set?.reps ?? null,
      weightKg: set?.weightKg ?? null,
      rir: set?.rir ?? null,
      completedAt: set?.completedAt ?? null,
      source: set?.source ?? null,
    })),
  });
}

// ───────────────────────────── Borrador ─────────────────────────────

const SCOPE_USER = /^u:[^\s@]{1,128}$/;

export function isDraftScope(value: unknown): value is DraftScope {
  return value === "local" || (typeof value === "string" && SCOPE_USER.test(value));
}

/**
 * Borrador `active` sin ejercicios. La semana se fija aquí, con el reloj de Madrid (I2). Un
 * `now` inservible se sustituye por la hora actual acotada y un `id` que no sea UUID v4 por uno
 * nuevo: empezar nunca lanza. El `scope` lo decide quien llama y no se corrige.
 */
export function startDraft(input: { id: string; scope: DraftScope; now: Instant }): LiveDraft {
  const startedAt = instant(input.now).toISOString();
  return {
    version: 1,
    id: typeof input.id === "string" && UUID_V4.test(input.id) ? input.id : newSessionId(),
    scope: input.scope,
    weekMonday: sessionWeek(startedAt) as string,
    startedAt,
    plan: [],
    sets: [],
    rest: null,
    status: "active",
    frozen: null,
  };
}

/** Borrador válido o `null`. Todo o nada: ningún dato se recupera a medias. */
export function parseLiveDraft(raw: unknown): LiveDraft | null {
  try {
    let text = raw;
    if (typeof raw === "string") text = JSON.parse(raw);
    const o = strictRecord(text, "", ["version", "id", "scope", "weekMonday", "startedAt", "plan", "sets", "rest", "status", "frozen"]);
    if (o.version !== 1) throw new Invalid("version", "Versión no admitida.");
    if (typeof o.id !== "string" || !UUID_V4.test(o.id)) throw new Invalid("id", "El id debe ser un UUID v4.");
    if (!isDraftScope(o.scope)) throw new Invalid("scope", "Ámbito no válido.");
    const startedAt = readTime(o.startedAt, "startedAt");
    if (typeof o.weekMonday !== "string" || o.weekMonday !== sessionWeek(startedAt)) {
      throw new Invalid("weekMonday", "La semana no corresponde al inicio de la sesión.");
    }
    const plan = readPlan(o.plan, "plan", 0);
    const sets = readSets(o.sets, "sets", plan, 0);
    sets.forEach((set, index) => {
      if (Date.parse(set.completedAt) < Date.parse(startedAt)) {
        throw new Invalid(`sets[${index}].completedAt`, "La serie es anterior al inicio.");
      }
    });
    let rest: LiveDraft["rest"] = null;
    if (o.rest !== null) {
      const r = strictRecord(o.rest, "rest", ["exerciseId", "endsAt"]);
      const exerciseId = readExerciseId(r.exerciseId, "rest.exerciseId");
      if (!plan.some((entry) => entry.exerciseId === exerciseId)) {
        throw new Invalid("rest.exerciseId", "El descanso es de un ejercicio que no está en el plan.");
      }
      rest = { exerciseId, endsAt: readTime(r.endsAt, "rest.endsAt") };
    }
    if (o.status !== "active" && o.status !== "finishing") throw new Invalid("status", "Estado no válido.");
    let frozen: CompletedSession | null = null;
    if (o.status === "finishing") {
      if (o.frozen === null) throw new Invalid("frozen", "Un borrador en cierre necesita su carga congelada.");
      frozen = readSession(o.frozen, false, "frozen").session;
      if (frozen.id !== o.id || frozen.startedAt !== startedAt || frozen.weekMonday !== o.weekMonday) {
        throw new Invalid("frozen", "La carga congelada no es la de este borrador.");
      }
    } else if (o.frozen !== null) {
      throw new Invalid("frozen", "Solo un borrador en cierre tiene carga congelada.");
    }
    return {
      version: 1,
      id: o.id,
      scope: o.scope,
      weekMonday: o.weekMonday,
      startedAt,
      plan,
      sets,
      rest,
      status: o.status,
      frozen,
    };
  } catch {
    return null;
  }
}

const fail = (error: string): LiveResult => ({ ok: false, error });

const NOT_ACTIVE = "La sesión ya se está guardando: no se puede cambiar.";

/** `null` si el borrador admite ediciones; si no, el motivo. */
function editError(draft: LiveDraft): string | null {
  if (!isRecord(draft) || !Array.isArray(draft.plan) || !Array.isArray(draft.sets)) return "Borrador no válido.";
  return draft.status === "active" ? null : NOT_ACTIVE;
}

const planOf = (draft: LiveDraft): PlannedExercise[] => (Array.isArray(draft?.plan) ? draft.plan : []);
const setsOf = (draft: LiveDraft): PerformedSet[] => (Array.isArray(draft?.sets) ? draft.sets : []);
const countFor = (draft: LiveDraft, exerciseId: ExerciseId): number =>
  setsOf(draft).filter((set) => set.exerciseId === exerciseId).length;

/** Añade un ejercicio al final del plan. Sin `target`, usa `DEFAULT_TARGET`. */
export function addExercise(draft: LiveDraft, exerciseId: ExerciseId, target: SessionTarget = DEFAULT_TARGET): LiveResult {
  const blocked = editError(draft);
  if (blocked) return fail(blocked);
  const exercise = exerciseById(exerciseId);
  if (exercise === null) return fail("Ese ejercicio no está en el catálogo.");
  if (draft.plan.some((entry) => entry.exerciseId === exercise.id)) return fail("Ese ejercicio ya está en la sesión.");
  if (draft.plan.length >= LIVE_LIMITS.planMax) return fail(`Una sesión admite como mucho ${LIVE_LIMITS.planMax} ejercicios.`);
  const parsed = parseTarget(target);
  if (!parsed.ok) return fail(parsed.error);
  return { ok: true, draft: { ...draft, plan: [...draft.plan, { exerciseId: exercise.id, target: parsed.target }] } };
}

/** Quita un ejercicio del plan. Si ya tiene series, no se quita (hay que quitar antes las series). */
export function removeExercise(draft: LiveDraft, exerciseId: ExerciseId): LiveResult {
  const blocked = editError(draft);
  if (blocked) return fail(blocked);
  if (!draft.plan.some((entry) => entry.exerciseId === exerciseId)) return fail("Ese ejercicio no está en la sesión.");
  if (countFor(draft, exerciseId) > 0) return fail("Ese ejercicio ya tiene series: quítalas antes de sacarlo de la sesión.");
  return { ok: true, draft: { ...draft, plan: draft.plan.filter((entry) => entry.exerciseId !== exerciseId) } };
}

/** Cambia el objetivo de un ejercicio del plan. Las series ya hechas no se tocan. */
export function setTarget(draft: LiveDraft, exerciseId: ExerciseId, target: SessionTarget): LiveResult {
  const blocked = editError(draft);
  if (blocked) return fail(blocked);
  if (!draft.plan.some((entry) => entry.exerciseId === exerciseId)) return fail("Ese ejercicio no está en la sesión.");
  const parsed = parseTarget(target);
  if (!parsed.ok) return fail(parsed.error);
  return {
    ok: true,
    draft: {
      ...draft,
      plan: draft.plan.map((entry) => (entry.exerciseId === exerciseId ? { exerciseId, target: parsed.target } : entry)),
    },
  };
}

/**
 * Valores de la próxima serie. Si el ejercicio ya tiene series en esta sesión, los de la última
 * (así se arrastran los retoques); si no, los del objetivo. Un `null` sigue siendo `null`.
 */
export function nextSetValues(draft: LiveDraft, exerciseId: ExerciseId): SetValues {
  const last = setsOf(draft)
    .filter((set) => set.exerciseId === exerciseId)
    .at(-1);
  if (last) return { reps: last.reps, weightKg: last.weightKg, rir: last.rir };
  const target = planOf(draft).find((entry) => entry.exerciseId === exerciseId)?.target;
  return target
    ? { reps: target.reps, weightKg: target.weightKg, rir: target.rir }
    : { reps: null, weightKg: null, rir: null };
}

/** Hora de una serie nueva: la de `now`, sin retroceder ante el inicio ni ante la serie anterior. */
function setTime(draft: LiveDraft, now: Date): string {
  const floor = Math.max(Date.parse(draft.startedAt) || 0, ...setsOf(draft).map((set) => Date.parse(set.completedAt) || 0));
  return new Date(Math.max(now.getTime(), floor)).toISOString();
}

/**
 * Registra una serie (`source: "tap"`). Si el objetivo del ejercicio pide descanso (`restSec > 0`)
 * arranca la cuenta atrás; con `restSec` 0 o `null` no hay temporizador.
 */
export function recordSet(draft: LiveDraft, exerciseId: ExerciseId, values: SetValues, now: Instant): LiveResult {
  const blocked = editError(draft);
  if (blocked) return fail(blocked);
  const entry = draft.plan.find((item) => item.exerciseId === exerciseId);
  if (!entry) return fail("Ese ejercicio no está en la sesión.");
  if (countFor(draft, exerciseId) >= LIVE_LIMITS.setsPerExerciseMax) {
    return fail(`Como mucho ${LIVE_LIMITS.setsPerExerciseMax} series por ejercicio.`);
  }
  const parsed = parseSetValues(values);
  if (!parsed.ok) return fail(parsed.error);
  const moment = instant(now);
  const rest = entry.target.restSec !== null && entry.target.restSec > 0
    ? { exerciseId, endsAt: new Date(moment.getTime() + entry.target.restSec * 1000).toISOString() }
    : null;
  const set: PerformedSet = { exerciseId, ...parsed.values, completedAt: setTime(draft, moment), source: "tap" };
  return { ok: true, draft: { ...draft, sets: [...draft.sets, set], rest } };
}

/**
 * Quita una serie del borrador (solo en `active`). Si era la última registrada, también se
 * cancela el descanso que había arrancado.
 */
export function removeSet(draft: LiveDraft, index: number): LiveResult {
  const blocked = editError(draft);
  if (blocked) return fail(blocked);
  if (!Number.isInteger(index) || index < 0 || index >= draft.sets.length) return fail("Esa serie no existe.");
  const last = index === draft.sets.length - 1;
  return {
    ok: true,
    draft: { ...draft, sets: draft.sets.filter((_, i) => i !== index), rest: last ? null : draft.rest },
  };
}

/** Σ max(0, objetivo.sets − series hechas) por ejercicio del plan: lo que añadiría «Completar como planificado». */
export function pendingPlannedSets(draft: LiveDraft): number {
  return planOf(draft).reduce(
    (total, entry) => total + Math.max(0, entry.target.sets - countFor(draft, entry.exerciseId)),
    0,
  );
}

/**
 * Añade las series que faltan para cumplir el plan, con los **valores del objetivo**
 * (`source: "plan"`); `null` se copia como `null` y 0 como 0. No hay descanso después.
 */
export function completeAsPlanned(draft: LiveDraft, now: Instant): LiveResult {
  const blocked = editError(draft);
  if (blocked) return fail(blocked);
  const time = setTime(draft, instant(now));
  const added: PerformedSet[] = [];
  for (const { exerciseId, target } of draft.plan) {
    const missing = Math.max(0, target.sets - countFor(draft, exerciseId));
    for (let i = 0; i < missing; i += 1) {
      added.push({ exerciseId, reps: target.reps, weightKg: target.weightKg, rir: target.rir, completedAt: time, source: "plan" });
    }
  }
  if (added.length === 0) return { ok: true, draft };
  return { ok: true, draft: { ...draft, sets: [...draft.sets, ...added], rest: null } };
}

/**
 * `active` → `finishing`: congela la carga exacta que se enviará (y reenviará). Error si no hay
 * ninguna serie o si el resultado no pasa la validación de una sesión terminada.
 */
export function freezeDraft(draft: LiveDraft, now: Instant): LiveResult {
  const blocked = editError(draft);
  if (blocked) return fail(blocked);
  if (draft.sets.length === 0) return fail("Registra al menos una serie antes de terminar.");
  const completedAt = setTime(draft, instant(now));
  const parsed = parseCompletedSession({
    id: draft.id,
    weekMonday: draft.weekMonday,
    startedAt: draft.startedAt,
    completedAt,
    plan: draft.plan,
    sets: draft.sets,
  });
  if (!parsed.ok) return fail(parsed.error);
  return { ok: true, draft: { ...draft, status: "finishing", rest: null, frozen: parsed.session } };
}

/**
 * `finishing` → `active`. Solo para el controlador, tras una respuesta que garantiza que no se
 * guardó nada (contrato §5).
 */
export function unfreezeDraft(draft: LiveDraft): LiveResult {
  if (!isRecord(draft) || draft.status !== "finishing") return fail("La sesión no se estaba guardando.");
  return { ok: true, draft: { ...draft, status: "active", frozen: null } };
}

// ───────────────────────────── Descanso ─────────────────────────────

/**
 * Milisegundos que faltan para acabar el descanso. Marcas absolutas, así que no deriva al
 * recargar ni en segundo plano; nunca es negativo. Sin descanso, 0.
 */
export function restRemainingMs(draft: LiveDraft, now: Instant): number {
  const rest = isRecord(draft) ? draft.rest : null;
  if (!rest) return 0;
  const ends = Date.parse(rest.endsAt);
  const current = toDate(now)?.getTime() ?? Date.now();
  if (!Number.isFinite(ends) || !Number.isFinite(current)) return 0;
  return Math.max(0, ends - current);
}

/** Alarga el descanso `seconds` (por defecto +15 s) desde lo que quede o desde ahora si ya acabó. Sin descanso, no cambia nada. */
export function extendRest(draft: LiveDraft, now: Instant, seconds: number = REST_EXTEND_SEC): LiveDraft {
  if (!isRecord(draft) || !draft.rest || !Number.isFinite(seconds) || seconds <= 0) return draft;
  const ends = Date.parse(draft.rest.endsAt);
  const base = Math.max(Number.isFinite(ends) ? ends : 0, instant(now).getTime());
  return { ...draft, rest: { ...draft.rest, endsAt: new Date(Math.min(MAX_MS, base + seconds * 1000)).toISOString() } };
}

/** Salta el descanso. */
export function skipRest(draft: LiveDraft): LiveDraft {
  return isRecord(draft) && draft.rest ? { ...draft, rest: null } : draft;
}

// ───────────────────────────── Mapa y marcas ─────────────────────────────

type CountableSession = { id: string; sets: ReadonlyArray<{ exerciseId: ExerciseId }>; status?: StoredSession["status"] };

/**
 * Series por ejercicio de un conjunto de sesiones. Cada `id` cuenta **una sola vez** aunque
 * venga repetido (I3) y una sesión anulada no cuenta aunque otra copia suya figure como completada.
 */
export function exerciseLogFromSessions(sessions: readonly CountableSession[]): ExerciseCounts {
  const list = Array.isArray(sessions) ? sessions : [];
  const voided = new Set<string>();
  for (const session of list) {
    if (isRecord(session) && session.status === "voided" && typeof session.id === "string") voided.add(session.id);
  }
  const counted = new Set<string>();
  const counts: ExerciseCounts = {};
  for (const session of list) {
    if (!isRecord(session) || typeof session.id !== "string") continue;
    if (voided.has(session.id) || counted.has(session.id)) continue;
    counted.add(session.id);
    for (const set of Array.isArray(session.sets) ? session.sets : []) {
      const exercise = exerciseById(set?.exerciseId);
      if (exercise) counts[exercise.id] = (counts[exercise.id] ?? 0) + 1;
    }
  }
  return counts;
}

/** `> 0` si `a` es posterior a `b`: por `completedAt` y, a igualdad, por `id` (el mayor gana). */
function compareRecency(a: { completedAt: string; id: string }, b: { completedAt: string; id: string }): number {
  const ta = Date.parse(a.completedAt);
  const tb = Date.parse(b.completedAt);
  const ka = Number.isFinite(ta) ? ta : -Infinity;
  const kb = Number.isFinite(tb) ? tb : -Infinity;
  if (ka !== kb) return ka > kb ? 1 : -1;
  return a.id === b.id ? 0 : a.id > b.id ? 1 : -1;
}

/** Marca de un ejercicio en una sesión; `null` si esa sesión no hizo ninguna serie suya. */
function markOf(session: SessionRecord, exerciseId: ExerciseId): Mark | null {
  const sets = session.sets.filter((set) => set.exerciseId === exerciseId);
  if (sets.length === 0) return null;
  let best: number | null = null;
  for (const set of sets) {
    // I1: sin peso > 0, repeticiones y RIR anotados no hay e1RM; un RIR `null` nunca vale 0.
    if (set.weightKg === null || set.weightKg <= 0 || set.reps === null || set.rir === null) continue;
    const e1rm = estimateOneRepMax(set.weightKg, set.reps, set.rir);
    if (e1rm !== null && (best === null || e1rm > best)) best = e1rm;
  }
  const target = session.plan.find((entry) => entry.exerciseId === exerciseId)?.target ?? null;
  return {
    exerciseId,
    sessionId: session.id,
    completedAt: session.completedAt,
    sets: sets.map((set) => ({ reps: set.reps, weightKg: set.weightKg, rir: set.rir, source: set.source })),
    target: target ? { ...target } : null,
    bestE1rmKg: best,
  };
}

/** Añade o sustituye la marca de cada ejercicio de la sesión si esta es igual o posterior. No muta `marks`. */
export function mergeMarks(marks: Marks, session: SessionRecord): Marks {
  const next: Marks = { ...(isRecord(marks) ? marks : {}) };
  if (!isRecord(session) || session.status === "voided" || !Array.isArray(session.sets) || !Array.isArray(session.plan)) {
    return next;
  }
  const done = new Set(session.sets.map((set) => set.exerciseId));
  for (const exerciseId of done) {
    if (exerciseById(exerciseId) === null) continue;
    const mark = markOf(session, exerciseId);
    if (mark === null) continue;
    const current = next[exerciseId];
    if (!current || compareRecency({ completedAt: mark.completedAt, id: mark.sessionId }, { completedAt: current.completedAt, id: current.sessionId }) >= 0) {
      next[exerciseId] = mark;
    }
  }
  return next;
}

/**
 * Para cada ejercicio, su última sesión completada (por `completedAt` descendente y, a igualdad,
 * por `id` descendente). Las anuladas no cuentan.
 */
export function lastMarks(sessions: readonly SessionRecord[]): Marks {
  let marks: Marks = {};
  for (const session of Array.isArray(sessions) ? sessions : []) marks = mergeMarks(marks, session);
  return marks;
}

// ───────────────────────────── Texto ─────────────────────────────

const finite = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

/**
 * «8 × 70 kg · RIR 2». Con datos sueltos, cada pieza dice lo suyo: `0 kg` es «sin carga» y
 * `null` es «—» («— reps · sin carga · RIR —»).
 */
export function formatSetValues(values: SetValues): string {
  const reps = finite(values?.reps);
  const weight = finite(values?.weightKg);
  const rir = finite(values?.rir);
  const rirText = `RIR ${rir === null ? "—" : formatReading(rir)}`;
  if (reps !== null && weight !== null && weight > 0) return `${reps} × ${formatReading(weight)} kg · ${rirText}`;
  const repsText = `${reps === null ? "—" : reps} reps`;
  const weightText = weight === null ? "— kg" : weight === 0 ? "sin carga" : `${formatReading(weight)} kg`;
  return `${repsText} · ${weightText} · ${rirText}`;
}
