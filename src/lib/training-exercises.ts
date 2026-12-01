/**
 * OpenRep · catálogo de ejercicios y motor de intensidades.
 *
 * Todo es determinista y puro: el mismo dato de entrada da siempre el mismo resultado, sin
 * red, sin almacenamiento y sin modelos. Un dato de entrada no válido devuelve `null`
 * («no se puede calcular»), nunca `0`.
 */

import type { MuscleId } from "./training-model.ts";

// ───────────────────────────── Catálogo ─────────────────────────────

export type MovementPattern =
  | "empuje_horizontal"
  | "empuje_vertical"
  | "tiron_horizontal"
  | "tiron_vertical"
  | "rodilla"
  | "cadera"
  | "aislamiento"
  | "core";

export type Equipment = "barra" | "mancuernas" | "maquina" | "polea" | "peso_corporal";

type ExerciseRow = readonly [
  id: string,
  name: string,
  pattern: MovementPattern,
  equipment: Equipment,
  primaryGroup: MuscleId,
  secondaryGroups: readonly MuscleId[],
];

/**
 * Cada ejercicio declara **un** grupo principal y cero o más secundarios. El `id` es estable:
 * es lo que se guarda, así que no se renombra aunque cambie el nombre visible.
 */
const EXERCISE_ROWS = [
  // Pectoral
  ["press_banca", "Press de banca", "empuje_horizontal", "barra", "pectoral", ["triceps", "deltoides"]],
  ["press_inclinado_mancuernas", "Press inclinado con mancuernas", "empuje_horizontal", "mancuernas", "pectoral", ["deltoides", "triceps"]],
  ["press_pecho_maquina", "Press de pecho en máquina", "empuje_horizontal", "maquina", "pectoral", ["triceps", "deltoides"]],
  ["fondos", "Fondos en paralelas", "empuje_horizontal", "peso_corporal", "pectoral", ["triceps", "deltoides"]],
  ["aperturas_polea", "Aperturas en polea", "aislamiento", "polea", "pectoral", []],
  // Deltoides
  ["press_militar", "Press militar", "empuje_vertical", "barra", "deltoides", ["triceps", "trapecio"]],
  ["press_hombro_mancuernas", "Press de hombro con mancuernas", "empuje_vertical", "mancuernas", "deltoides", ["triceps"]],
  ["elevaciones_laterales", "Elevaciones laterales", "aislamiento", "mancuernas", "deltoides", []],
  ["face_pull", "Face pull", "tiron_horizontal", "polea", "deltoides", ["trapecio"]],
  // Tríceps
  ["extension_triceps_polea", "Extensión de tríceps en polea", "aislamiento", "polea", "triceps", []],
  ["press_frances", "Press francés", "aislamiento", "barra", "triceps", []],
  // Dorsales
  ["dominadas", "Dominadas", "tiron_vertical", "peso_corporal", "dorsales", ["biceps", "antebrazos"]],
  ["jalon_al_pecho", "Jalón al pecho", "tiron_vertical", "polea", "dorsales", ["biceps"]],
  ["remo_con_barra", "Remo con barra", "tiron_horizontal", "barra", "dorsales", ["biceps", "trapecio", "lumbares"]],
  ["remo_en_polea", "Remo en polea baja", "tiron_horizontal", "polea", "dorsales", ["biceps", "trapecio"]],
  ["remo_mancuerna", "Remo con mancuerna", "tiron_horizontal", "mancuernas", "dorsales", ["biceps", "trapecio"]],
  // Trapecio
  ["encogimientos", "Encogimientos de hombros", "aislamiento", "mancuernas", "trapecio", ["antebrazos"]],
  // Bíceps y antebrazos
  ["curl_barra", "Curl de bíceps con barra", "aislamiento", "barra", "biceps", ["antebrazos"]],
  ["curl_mancuernas", "Curl de bíceps con mancuernas", "aislamiento", "mancuernas", "biceps", ["antebrazos"]],
  ["curl_martillo", "Curl martillo", "aislamiento", "mancuernas", "biceps", ["antebrazos"]],
  ["curl_muneca", "Curl de muñeca", "aislamiento", "barra", "antebrazos", []],
  // Cuádriceps
  ["sentadilla", "Sentadilla con barra", "rodilla", "barra", "cuadriceps", ["gluteos", "aductores", "lumbares"]],
  ["prensa", "Prensa de piernas", "rodilla", "maquina", "cuadriceps", ["gluteos"]],
  ["sentadilla_bulgara", "Sentadilla búlgara", "rodilla", "mancuernas", "cuadriceps", ["gluteos"]],
  ["zancadas", "Zancadas", "rodilla", "mancuernas", "cuadriceps", ["gluteos"]],
  ["extension_cuadriceps", "Extensión de cuádriceps", "aislamiento", "maquina", "cuadriceps", []],
  // Femorales, glúteos y lumbares
  ["peso_muerto_rumano", "Peso muerto rumano", "cadera", "barra", "femorales", ["gluteos", "lumbares"]],
  ["curl_femoral", "Curl femoral", "aislamiento", "maquina", "femorales", []],
  ["hip_thrust", "Hip thrust", "cadera", "barra", "gluteos", ["femorales"]],
  ["peso_muerto", "Peso muerto", "cadera", "barra", "gluteos", ["femorales", "lumbares", "trapecio", "antebrazos"]],
  ["hiperextensiones", "Hiperextensiones", "cadera", "peso_corporal", "lumbares", ["gluteos", "femorales"]],
  // Aductores, abductores y gemelos
  ["aduccion_maquina", "Aducción en máquina", "aislamiento", "maquina", "aductores", []],
  ["abduccion_maquina", "Abducción en máquina", "aislamiento", "maquina", "abductores", []],
  ["gemelos_de_pie", "Elevación de gemelos de pie", "aislamiento", "maquina", "gemelos", []],
  ["gemelos_sentado", "Elevación de gemelos sentado", "aislamiento", "maquina", "gemelos", []],
  // Abdominales
  ["crunch_polea", "Crunch en polea", "core", "polea", "abs", []],
  ["elevacion_piernas", "Elevación de piernas colgado", "core", "peso_corporal", "abs", []],
  ["plancha", "Plancha", "core", "peso_corporal", "abs", []],
] as const satisfies readonly ExerciseRow[];

export type ExerciseId = (typeof EXERCISE_ROWS)[number][0];

export interface Exercise {
  readonly id: ExerciseId;
  readonly name: string;
  readonly pattern: MovementPattern;
  readonly equipment: Equipment;
  /** Único grupo al que cada serie cuenta como directa. */
  readonly primaryGroup: MuscleId;
  /** Grupos que trabajan de apoyo: cada serie les cuenta como secundaria. */
  readonly secondaryGroups: readonly MuscleId[];
}

export const EXERCISES: readonly Exercise[] = Object.freeze(
  EXERCISE_ROWS.map(([id, name, pattern, equipment, primaryGroup, secondaryGroups]) =>
    Object.freeze({ id, name, pattern, equipment, primaryGroup, secondaryGroups }),
  ),
);

const BY_ID = new Map<string, Exercise>(EXERCISES.map((exercise) => [exercise.id, exercise]));

/** El ejercicio con ese `id`, o `null` si el catálogo no lo conoce. */
export function exerciseById(id: unknown): Exercise | null {
  return typeof id === "string" ? (BY_ID.get(id) ?? null) : null;
}

export const EQUIPMENT: readonly Equipment[] = Object.freeze([
  "barra",
  "mancuernas",
  "maquina",
  "polea",
  "peso_corporal",
]);

export const EQUIPMENT_LABELS: Readonly<Record<Equipment, string>> = Object.freeze({
  barra: "Barra",
  mancuernas: "Mancuernas",
  maquina: "Máquina",
  polea: "Polea",
  peso_corporal: "Peso corporal",
});

// ───────────────────────────── Sustituciones ─────────────────────────────

/**
 * Por qué un ejercicio sirve de sustituto, de mejor a peor:
 * `pattern` = mismo grupo principal y mismo patrón de movimiento · `group` = mismo grupo
 * principal con otro patrón · `secondary` = solo trabaja ese grupo de apoyo.
 */
export type SubstituteMatch = "pattern" | "group" | "secondary";

export interface Substitute {
  exercise: Exercise;
  match: SubstituteMatch;
}

export interface SubstituteOptions {
  /** Material que hoy no se puede usar (máquina ocupada, sin barra…). */
  unavailable?: readonly Equipment[];
  /** Ejercicios que no deben proponerse (por ejemplo, los ya registrados). */
  exclude?: readonly ExerciseId[];
  /** Máximo de propuestas. Por defecto, 4. */
  limit?: number;
}

/**
 * Sustitutos de un ejercicio, sin red y sin modelos: una consulta ordenada sobre el catálogo.
 *
 * Primero los que comparten grupo principal y patrón, luego los que solo comparten grupo
 * principal. Los que únicamente lo trabajan de apoyo se proponen **solo** si no queda ninguno
 * de los anteriores, y marcados como tales: no dan series directas al grupo. Dentro de cada
 * nivel va antes el que usa otro material (lo habitual es que el original esté ocupado), luego
 * el que comparte más grupos secundarios y, a igualdad, el orden del catálogo.
 */
export function substitutesFor(id: unknown, options: SubstituteOptions = {}): Substitute[] {
  const original = exerciseById(id);
  if (original === null) return [];
  const unavailable = new Set<Equipment>(options.unavailable ?? []);
  const excluded = new Set<string>(options.exclude ?? []);
  const limit = options.limit ?? 4;
  if (!Number.isInteger(limit) || limit <= 0) return [];

  const usable = EXERCISES.filter(
    (exercise) =>
      exercise.id !== original.id && !excluded.has(exercise.id) && !unavailable.has(exercise.equipment),
  );
  const shared = (exercise: Exercise) =>
    exercise.secondaryGroups.filter((group) => original.secondaryGroups.includes(group)).length;
  const order = new Map(EXERCISES.map((exercise, index) => [exercise.id, index]));
  const rank = (a: Exercise, b: Exercise) =>
    Number(a.equipment === original.equipment) - Number(b.equipment === original.equipment) ||
    shared(b) - shared(a) ||
    (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0);

  const sameGroup = usable.filter((exercise) => exercise.primaryGroup === original.primaryGroup);
  const direct: Substitute[] = [
    ...sameGroup
      .filter((exercise) => exercise.pattern === original.pattern)
      .sort(rank)
      .map((exercise) => ({ exercise, match: "pattern" as const })),
    ...sameGroup
      .filter((exercise) => exercise.pattern !== original.pattern)
      .sort(rank)
      .map((exercise) => ({ exercise, match: "group" as const })),
  ];
  if (direct.length > 0) return direct.slice(0, limit);

  return usable
    .filter((exercise) => exercise.secondaryGroups.includes(original.primaryGroup))
    .sort(rank)
    .slice(0, limit)
    .map((exercise) => ({ exercise, match: "secondary" as const }));
}

/** Series físicas de un ejercicio en una semana: enteras, de 1 a este tope. */
export const EXERCISE_SETS_MAX = 60;

// ───────────────────────────── Intensidades: e1RM, RIR y RPE ─────────────────────────────

export const LOAD_MAX_KG = 1000;
export const REPS_MAX = 30;
export const RIR_MAX = 10;
/** A partir de aquí la estimación de 1RM pierde fiabilidad. */
export const RELIABLE_REPS_TO_FAILURE = 12;

const isMultiple = (value: number, step: number) =>
  Math.abs(value / step - Math.round(value / step)) < 1e-7;

/**
 * Repeticiones hasta el fallo = repeticiones hechas + repeticiones en reserva (RIR).
 * `null` si las repeticiones no son un entero de 1 a 30 o el RIR no está en 0..10 (pasos de 0,5).
 */
export function repsToFailure(reps: unknown, rir: unknown = 0): number | null {
  if (typeof reps !== "number" || !Number.isInteger(reps) || reps < 1 || reps > REPS_MAX) return null;
  if (typeof rir !== "number" || !Number.isFinite(rir) || rir < 0 || rir > RIR_MAX) return null;
  if (!isMultiple(rir, 0.5)) return null;
  return reps + rir;
}

/** RPE equivalente a un RIR (RPE 10 = al fallo). `null` si el RIR no es válido. */
export function rpeFromRir(rir: unknown): number | null {
  return repsToFailure(1, rir) === null ? null : 10 - (rir as number);
}

/** Factor de Epley: cuántas veces el peso levantado es el 1RM. Una repetición al fallo es el 1RM. */
const epley = (toFailure: number) => (toFailure <= 1 ? 1 : 1 + toFailure / 30);

/**
 * 1RM estimado (fórmula de Epley, con el RIR sumado a las repeticiones).
 * `null` si el peso no es un número mayor que 0 o las repeticiones / el RIR no son válidos.
 */
export function estimateOneRepMax(weightKg: unknown, reps: unknown, rir: unknown = 0): number | null {
  const toFailure = repsToFailure(reps, rir);
  if (toFailure === null) return null;
  if (typeof weightKg !== "number" || !Number.isFinite(weightKg)) return null;
  if (weightKg <= 0 || weightKg > LOAD_MAX_KG) return null;
  return weightKg * epley(toFailure);
}

/** Fracción del 1RM (0..1] que corresponde a hacer `reps` dejando `rir` en reserva. */
export function fractionOfOneRepMax(reps: unknown, rir: unknown = 0): number | null {
  const toFailure = repsToFailure(reps, rir);
  return toFailure === null ? null : 1 / epley(toFailure);
}

/** Carga para hacer `reps` con `rir` en reserva, dado un 1RM. Es la inversa de `estimateOneRepMax`. */
export function loadForReps(oneRepMaxKg: unknown, reps: unknown, rir: unknown = 0): number | null {
  const fraction = fractionOfOneRepMax(reps, rir);
  if (fraction === null) return null;
  if (typeof oneRepMaxKg !== "number" || !Number.isFinite(oneRepMaxKg) || oneRepMaxKg <= 0) return null;
  return oneRepMaxKg * fraction;
}

/**
 * Redondea una carga **hacia abajo** al múltiplo de `stepKg` (discos de 1,25 kg por lado por
 * defecto). Hacia abajo a propósito: la progresión es conservadora.
 */
export function roundLoadDown(loadKg: number, stepKg: number = 2.5): number {
  if (!Number.isFinite(loadKg) || !Number.isFinite(stepKg) || stepKg <= 0) return loadKg;
  return Math.floor(loadKg / stepKg + 1e-9) * stepKg;
}
