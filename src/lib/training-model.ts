/**
 * OpenRep · modelo de dominio puro.
 *
 * Sin DOM, sin React y sin almacenamiento: todo lo de este archivo se puede ejecutar en
 * Node, en el navegador o en un servidor. La regla que atraviesa el modelo es:
 *
 *   `null` = «sin registrar»      `0` = «cero explícito» (descanso anotado)
 *
 * Ninguna función convierte un `null` en `0` ni al revés.
 */

// ───────────────────────────── Catálogos ─────────────────────────────

export type MuscleView = "front" | "back";

const MUSCLE_ROWS = [
  ["dorsales", "Dorsales", "back"],
  ["femorales", "Femorales", "back"],
  ["cuadriceps", "Cuádriceps", "front"],
  ["aductores", "Aductores", "front"],
  ["abductores", "Abductores", "back"],
  ["gemelos", "Gemelos", "back"],
  ["gluteos", "Glúteos", "back"],
  ["biceps", "Bíceps", "front"],
  ["triceps", "Tríceps", "back"],
  ["deltoides", "Deltoides", "front"],
  ["pectoral", "Pectoral", "front"],
  ["trapecio", "Trapecio", "back"],
  ["abs", "Abdominales", "front"],
  ["lumbares", "Lumbares", "back"],
  ["antebrazos", "Antebrazos", "front"],
] as const;

export type MuscleId = (typeof MUSCLE_ROWS)[number][0];

export interface Muscle {
  readonly id: MuscleId;
  readonly label: string;
  /** Vista del mapa corporal en la que el grupo es seleccionable. */
  readonly view: MuscleView;
}

export const MUSCLES: readonly Muscle[] = Object.freeze(
  MUSCLE_ROWS.map(([id, label, view]) => Object.freeze({ id, label, view })),
);

/**
 * Los seis pilares de salud y recuperación. Cada uno se valora de 0 a 10 (actual frente a
 * meta); en el código conservan el nombre de «objetivo» (`Goal`, `goals`).
 */
const GOAL_ROWS = [
  ["sueno", "Sueño", "Sueño", "Descanso nocturno percibido y regularidad"],
  ["nutricion", "Nutrición", "Nutrición", "Adherencia a tus comidas y a la proteína"],
  ["hidratacion", "Hidratación", "Hidratación", "Hábito diario de líquidos"],
  ["pasos", "Pasos", "Pasos", "Actividad cotidiana no estructurada"],
  ["movilidad", "Movilidad", "Movilidad", "Trabajo articular y descarga"],
  ["energia", "Energía / Recuperación", "Energía", "Cómo te has sentido antes y después"],
] as const;

export type GoalId = (typeof GOAL_ROWS)[number][0];

export interface Goal {
  readonly id: GoalId;
  readonly label: string;
  /** Nombre corto para los ejes del radar. */
  readonly short: string;
  /** Qué valora la escala de 0 a 10. */
  readonly hint: string;
}

export const GOALS: readonly Goal[] = Object.freeze(
  GOAL_ROWS.map(([id, label, short, hint]) => Object.freeze({ id, label, short, hint })),
);

export const VIEW_LABELS: Readonly<Record<MuscleView, string>> = Object.freeze({
  front: "Vista frontal",
  back: "Vista trasera",
});

// ───────────────────────────── Tipos de datos ─────────────────────────────

/** Un dato semanal: número válido o `null` si nadie lo ha registrado. */
export type Reading = number | null;

export const VOLUME_MAX = 100;
export const VOLUME_STEP = 0.5;
export const GOAL_MAX = 10;
export const GOAL_STEP = 1;

export interface GoalEntry {
  current: Reading;
  target: Reading;
}

export type Volume = Record<MuscleId, Reading>;
export type Goals = Record<GoalId, GoalEntry>;

export interface WeekData {
  goals: Goals;
  volume: Volume;
}

/** Semanas indexadas por su lunes ISO (`YYYY-MM-DD`). */
export type Weeks = Record<string, WeekData>;

// ───────────────────────────── Semanas (lunes ISO, Europe/Madrid) ─────────────────────────────

const DAY_MS = 86_400_000;
const MIN_YEAR = 2000;
const MAX_YEAR = 2200;

const MADRID_DATE = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Madrid",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const toIso = (date: Date): string => date.toISOString().slice(0, 10);

/** Lunes de la semana de una fecha de calendario representada a mediodía UTC. */
function mondayOfCalendarDay(noonUtc: Date): string {
  const day = new Date(noonUtc.getTime());
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return toIso(day);
}

/** `YYYY-MM-DD` → mediodía UTC de ese día, o `null` si no es una fecha real y admitida. */
function parseCalendarDay(value: unknown): Date | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  if (year < MIN_YEAR || year > MAX_YEAR) return null;
  const date = new Date(Date.UTC(year, month - 1, day, 12));
  const real =
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  return real ? date : null;
}

/**
 * Lunes ISO (`YYYY-MM-DD`) de la semana en la que cae `date` **según el reloj de Madrid**.
 * Un domingo a las 23:30 UTC ya es lunes en Madrid y pertenece a la semana siguiente.
 */
export function monday(date: Date = new Date()): string {
  const parts = MADRID_DATE.formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  // Mediodía UTC: lejos de cualquier cambio de día, así la aritmética no depende del huso.
  return mondayOfCalendarDay(new Date(`${get("year")}-${get("month")}-${get("day")}T12:00:00Z`));
}

/** Convierte una fecha de calendario `YYYY-MM-DD` en el lunes de su semana; `null` si no es válida. */
export function weekFromInput(value: unknown): string | null {
  const day = parseCalendarDay(value);
  return day ? mondayOfCalendarDay(day) : null;
}

/** Desplaza una semana `delta` semanas. `null` si la entrada o el resultado no son válidos. */
export function shiftWeek(week: unknown, delta: number): string | null {
  const start = weekFromInput(week);
  if (start === null || !Number.isInteger(delta)) return null;
  const base = parseCalendarDay(start);
  if (base === null) return null;
  return weekFromInput(toIso(new Date(base.getTime() + delta * 7 * DAY_MS)));
}

/** Número de semana ISO 8601 del lunes dado (1–53); `null` si la semana no es válida. */
export function isoWeekNumber(week: unknown): number | null {
  const start = weekFromInput(week);
  const base = start === null ? null : parseCalendarDay(start);
  if (base === null) return null;
  // La semana ISO pertenece al año de su jueves.
  const thursday = new Date(base.getTime() + 3 * DAY_MS);
  const yearStart = Date.UTC(thursday.getUTCFullYear(), 0, 1, 12);
  return Math.floor((thursday.getTime() - yearStart) / DAY_MS / 7) + 1;
}

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

/** «30 nov – 6 dic 2026». Texto determinista (sin `Intl`) para que servidor y cliente coincidan. */
export function weekRangeLabel(week: unknown): string {
  const start = weekFromInput(week);
  const from = start === null ? null : parseCalendarDay(start);
  if (from === null) return "Semana no válida";
  const to = new Date(from.getTime() + 6 * DAY_MS);
  const month = (date: Date) => MONTHS[date.getUTCMonth()];
  const sameYear = from.getUTCFullYear() === to.getUTCFullYear();
  const sameMonth = sameYear && from.getUTCMonth() === to.getUTCMonth();
  const head = sameMonth
    ? `${from.getUTCDate()}`
    : sameYear
      ? `${from.getUTCDate()} ${month(from)}`
      : `${from.getUTCDate()} ${month(from)} ${from.getUTCFullYear()}`;
  return `${head} – ${to.getUTCDate()} ${month(to)} ${to.getUTCFullYear()}`;
}

// ───────────────────────────── Validación estricta ─────────────────────────────

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `true` si alguien escribió algo en ese campo (aunque sea inválido). */
const isProvided = (value: unknown): boolean =>
  value !== null && value !== undefined && !(typeof value === "string" && value.trim() === "");

/**
 * Valida un dato numérico. Devuelve el número si está en `0..max` y es múltiplo de `step`;
 * en cualquier otro caso devuelve `null` («sin registrar»), **nunca** `0`.
 *
 * Acepta números finitos y cadenas decimales simples («7», «7.5»). Rechaza negativos,
 * notación científica o hexadecimal, booleanos, objetos y valores fuera de paso.
 */
export function numeric(value: unknown, max: number, step: number = 1): Reading {
  let n: number;
  if (typeof value === "number") {
    n = value;
  } else if (typeof value === "string" && /^\d+(\.\d+)?$/.test(value.trim())) {
    n = Number(value.trim());
  } else {
    return null;
  }
  if (!Number.isFinite(n) || n < 0 || n > max) return null;
  if (Math.abs(n / step - Math.round(n / step)) > 1e-7) return null;
  return n + 0; // normaliza -0 a 0
}

export function emptyWeek(): WeekData {
  return {
    goals: Object.fromEntries(
      GOALS.map(({ id }) => [id, { current: null, target: null }]),
    ) as Goals,
    volume: Object.fromEntries(MUSCLES.map(({ id }) => [id, null])) as Volume,
  };
}

export interface NormalizedWeek {
  week: WeekData;
  /**
   * Datos que no sobreviven a la normalización: campos con algo escrito pero no válido (quedan
   * como «sin registrar») y claves que el modelo no conoce (no aparecen en `week`).
   */
  discarded: number;
}

/** Normaliza una semana de origen desconocido e informa de cuántos datos no eran válidos. */
export function normalizeWeekReport(raw: unknown): NormalizedWeek {
  const week = emptyWeek();
  let discarded = 0;
  const read = (value: unknown, max: number, step: number): Reading => {
    const result = numeric(value, max, step);
    if (result === null && isProvided(value)) discarded += 1;
    return result;
  };

  /** Claves que el modelo no conoce: normalizar las perdería, así que cuentan como descarte. */
  const unknownKeys = (record: Record<string, unknown>, known: readonly string[]): number =>
    Object.keys(record).filter((key) => !known.includes(key)).length;

  if (!isRecord(raw)) return { week, discarded: isProvided(raw) ? 1 : 0 };

  const goals = isRecord(raw.goals) ? raw.goals : {};
  const volume = isRecord(raw.volume) ? raw.volume : {};
  if (isProvided(raw.goals) && !isRecord(raw.goals)) discarded += 1;
  if (isProvided(raw.volume) && !isRecord(raw.volume)) discarded += 1;
  discarded += unknownKeys(raw, ["goals", "volume"]);
  discarded += unknownKeys(goals, GOALS.map(({ id }) => id));
  discarded += unknownKeys(volume, MUSCLES.map(({ id }) => id));

  for (const { id } of GOALS) {
    const entry = goals[id];
    if (isProvided(entry) && !isRecord(entry)) {
      discarded += 1;
      continue;
    }
    const fields = isRecord(entry) ? entry : {};
    discarded += unknownKeys(fields, ["current", "target"]);
    week.goals[id] = {
      current: read(fields.current, GOAL_MAX, GOAL_STEP),
      target: read(fields.target, GOAL_MAX, GOAL_STEP),
    };
  }
  for (const { id } of MUSCLES) week.volume[id] = read(volume[id], VOLUME_MAX, VOLUME_STEP);

  return { week, discarded };
}

/** Normaliza una semana: lo no válido queda en `null`, lo válido (incluido `0`) se conserva. */
export function normalizeWeek(raw: unknown): WeekData {
  return normalizeWeekReport(raw).week;
}

// ───────────────────────────── Edición de datos ─────────────────────────────

const snap = (value: number, step: number) => Math.round(value / step) * step;

/**
 * Suma `delta` a un dato respetando rango y paso.
 * Sumar sobre «sin registrar» parte de cero; **restar** sobre «sin registrar» no inventa un `0`.
 */
export function adjustReading(
  current: Reading,
  delta: number,
  max: number = VOLUME_MAX,
  step: number = VOLUME_STEP,
): Reading {
  if (!Number.isFinite(delta)) return current;
  if (current === null && delta <= 0) return null;
  return Math.min(max, Math.max(0, snap((current ?? 0) + delta, step))) + 0;
}

export type ParsedReading = { ok: true; value: Reading } | { ok: false; error: string };

/**
 * Interpreta lo que alguien teclea. Vacío = «sin dato» (válido); admite coma decimal.
 * Un valor fuera de rango o de paso es un error: no se corrige en silencio.
 */
export function parseReadingInput(
  text: string,
  max: number = VOLUME_MAX,
  step: number = VOLUME_STEP,
): ParsedReading {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, value: null };
  const value = numeric(trimmed.replace(/^(\d+),(\d+)$/, "$1.$2"), max, step);
  if (value === null) {
    return {
      ok: false,
      error: `Escribe un número entre 0 y ${max} en pasos de ${formatReading(step)}, o deja el campo vacío para «sin dato».`,
    };
  }
  return { ok: true, value };
}

/** Texto de un dato: «7,5», «0» o el texto de vacío. */
export function formatReading(value: Reading, empty: string = "sin dato"): string {
  if (value === null) return empty;
  return String(Math.round(value * 100) / 100).replace(".", ",");
}

/** «12 series», «1 serie», «0 series» o «sin dato». */
export function formatSets(value: Reading): string {
  if (value === null) return "sin dato";
  return `${formatReading(value)} ${value === 1 ? "serie" : "series"}`;
}

// ───────────────────────────── Resumen de volumen ─────────────────────────────

export interface VolumeSummary {
  /** Grupos con dato (el `0` explícito cuenta; `null` no). */
  known: number;
  /** Suma de series. `null` si no hay ningún grupo registrado: «sin datos» no es «cero». */
  total: Reading;
  /** Mayor volumen de un solo grupo; `null` sin registros. */
  max: Reading;
  /** Media por grupo registrado; `null` sin registros. */
  average: Reading;
  /** Grupos que alcanzan el máximo (vacío si el máximo es 0 o no hay datos). */
  leaders: MuscleId[];
}

export function volumeSummary(volume: Volume): VolumeSummary {
  const known = MUSCLES.filter(({ id }) => typeof volume[id] === "number");
  if (known.length === 0) return { known: 0, total: null, max: null, average: null, leaders: [] };
  const values = known.map(({ id }) => volume[id] as number);
  const total = values.reduce((sum, value) => sum + value, 0);
  const max = Math.max(...values);
  return {
    known: known.length,
    total,
    max,
    average: total / known.length,
    leaders: max > 0 ? known.filter(({ id }) => volume[id] === max).map(({ id }) => id) : [],
  };
}

// ───────────────────────────── Intensidad (color del mapa) ─────────────────────────────

export const INTENSITY_LEVELS = [1, 2, 3, 4, 5] as const;
export type IntensityLevel = (typeof INTENSITY_LEVELS)[number];
/** `unset` = sin registrar, `zero` = 0 explícito, 1–5 = tramo relativo al máximo semanal. */
export type Intensity = "unset" | "zero" | IntensityLevel;

/** Tramo de intensidad de un grupo respecto al máximo de la semana. */
export function intensity(value: Reading, weekMax: Reading): Intensity {
  if (value === null) return "unset";
  if (value === 0) return "zero";
  const top = Math.max(weekMax ?? 0, value);
  return Math.min(5, Math.max(1, Math.ceil((value / top) * 5 - 1e-9))) as IntensityLevel;
}

export interface IntensityRange {
  level: IntensityLevel;
  /** Menor y mayor volumen (en pasos de 0,5) que caen en el tramo; `null` si el tramo queda vacío. */
  from: Reading;
  to: Reading;
}

/** Rangos de series de cada tramo para la leyenda. Vacío si la semana no tiene volumen activo. */
export function intensityScale(weekMax: Reading): IntensityRange[] {
  if (weekMax === null || weekMax <= 0) return [];
  return INTENSITY_LEVELS.map((level) => {
    const lower = (weekMax * (level - 1)) / 5;
    const upper = (weekMax * level) / 5;
    const from = Math.floor(lower / VOLUME_STEP + 1e-9) * VOLUME_STEP + VOLUME_STEP;
    const to = Math.floor(upper / VOLUME_STEP + 1e-9) * VOLUME_STEP;
    return from > to ? { level, from: null, to: null } : { level, from, to };
  });
}

// ───────────────────────────── Sesión rápida ─────────────────────────────

/** Series que una sesión añade a cada grupo. */
export type SessionPlan = Partial<Record<MuscleId, number>>;

export interface SessionPreset {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
  readonly plan: Readonly<SessionPlan>;
}

export const SESSION_PRESETS: readonly SessionPreset[] = Object.freeze([
  {
    id: "empuje",
    label: "Empuje",
    hint: "Pecho, hombro y tríceps",
    plan: { pectoral: 4, deltoides: 3, triceps: 3 },
  },
  {
    id: "tiron",
    label: "Tirón",
    hint: "Espalda, bíceps y agarre",
    plan: { dorsales: 4, trapecio: 2, biceps: 3, antebrazos: 1.5, lumbares: 1 },
  },
  {
    id: "pierna",
    label: "Pierna",
    hint: "Tren inferior completo",
    plan: { cuadriceps: 4, femorales: 3, gluteos: 3, gemelos: 2, aductores: 1, abductores: 1 },
  },
  {
    id: "full",
    label: "Full Body",
    hint: "Un poco de todo",
    plan: {
      pectoral: 2,
      dorsales: 2,
      cuadriceps: 2,
      femorales: 1.5,
      gluteos: 1.5,
      deltoides: 1.5,
      biceps: 1,
      triceps: 1,
      abs: 2,
    },
  },
]);

/**
 * Suma una sesión al volumen de la semana (sin mutar la entrada).
 * Un grupo con 0 series en el plan —o con un valor no válido— **no se toca**: registrar una
 * sesión nunca convierte un «sin registrar» en un `0` explícito.
 */
export function applySession(volume: Volume, plan: SessionPlan): Volume {
  const next = { ...volume };
  for (const { id } of MUSCLES) {
    const sets = numeric(plan[id], VOLUME_MAX, VOLUME_STEP);
    if (sets === null || sets === 0) continue;
    next[id] = adjustReading(volume[id], sets);
  }
  return next;
}

/** Series y grupos que una sesión añadiría realmente. */
export function sessionTotals(plan: SessionPlan): { sets: number; groups: number } {
  let sets = 0;
  let groups = 0;
  for (const { id } of MUSCLES) {
    const value = numeric(plan[id], VOLUME_MAX, VOLUME_STEP);
    if (value === null || value === 0) continue;
    sets += value;
    groups += 1;
  }
  return { sets, groups };
}

// ───────────────────────────── Pilares de salud (actual frente a meta) ─────────────────────────────

export type GoalStatus = "unset" | "met" | "under" | "over";

/** Diferencia actual − meta; `null` si falta cualquiera de los dos datos. */
export function goalGap(entry: GoalEntry): Reading {
  return entry.current === null || entry.target === null ? null : entry.current - entry.target;
}

export function goalStatus(entry: GoalEntry): GoalStatus {
  const gap = goalGap(entry);
  if (gap === null) return "unset";
  return gap === 0 ? "met" : gap < 0 ? "under" : "over";
}

export interface BalanceSummary {
  /** Pilares con actual y meta registrados. */
  compared: number;
  /** Pilares cuyo valor actual coincide con la meta. */
  met: number;
  /** Desviación media absoluta respecto a la meta; `null` si no hay nada que comparar. */
  meanGap: Reading;
}

export function balanceSummary(goals: Goals): BalanceSummary {
  const gaps = GOALS.map(({ id }) => goalGap(goals[id])).filter(
    (gap): gap is number => gap !== null,
  );
  if (gaps.length === 0) return { compared: 0, met: 0, meanGap: null };
  return {
    compared: gaps.length,
    met: gaps.filter((gap) => gap === 0).length,
    meanGap: gaps.reduce((sum, gap) => sum + Math.abs(gap), 0) / gaps.length,
  };
}

// ───────────────────────────── Datos demo ─────────────────────────────

/**
 * Semana de ejemplo genérica (inventada, no pertenece a nadie). Incluye a propósito un `0`
 * explícito y varios «sin registrar» para que los tres estados se vean en el mapa.
 */
export function demoWeek(): WeekData {
  const week = emptyWeek();
  week.volume = {
    ...week.volume,
    dorsales: 14,
    femorales: 8,
    cuadriceps: 12,
    aductores: 0,
    abductores: null,
    gemelos: 6,
    gluteos: 9,
    biceps: 8.5,
    triceps: 9,
    deltoides: 11,
    pectoral: 13,
    trapecio: 4,
    abs: 6,
    lumbares: 3,
    antebrazos: null,
  };
  week.goals = {
    sueno: { current: 6, target: 8 },
    nutricion: { current: 5, target: 6 },
    hidratacion: { current: 8, target: 7 },
    pasos: { current: 7, target: 7 },
    movilidad: { current: 4, target: 7 },
    energia: { current: null, target: 6 },
  };
  return week;
}
