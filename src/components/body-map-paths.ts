/**
 * Geometría del maniquí (dibujo propio).
 *
 * Lienzo: `viewBox="24 4 152 440"`, con el eje de simetría en x = 100. Las formas pares se
 * dibujan una sola vez en la mitad izquierda del lienzo y se reflejan con `MIRROR`.
 * Este archivo solo contiene datos: no importa nada en tiempo de ejecución, así que los
 * tests de `src/lib` pueden cargarlo directamente.
 */

import type { MuscleId, MuscleView } from "../lib/training-model.ts";

export const VIEW_BOX = "24 4 152 440";
export const MIRROR = "translate(200 0) scale(-1 1)";

/** Cabeza (elipse) y media silueta: cuello, hombro, brazo, torso y pierna. */
export const HEAD = { cx: 100, cy: 34, rx: 16, ry: 22 } as const;
export const SILHOUETTE_HALF =
  "M100 50 L91 50 C91 62 90 69 86 72 C78 75 68 75 60 78 C51 81 46 90 46 102 " +
  "C45 118 43 134 42 150 C41 164 38 176 37 190 C36 204 36 218 37 228 " +
  "C34 236 33 248 35 256 C37 262 44 262 46 256 C48 248 49 238 49 228 " +
  "C52 212 57 196 59 180 C61 164 65 146 67 124 C68 138 70 156 72 170 " +
  "C73 184 69 198 66 212 C62 230 60 252 61 274 C62 296 65 312 67 326 " +
  "C65 338 63 352 64 368 C65 386 70 400 72 414 C71 422 65 428 65 432 " +
  "C65 437 86 437 88 432 C89 424 86 418 86 412 C88 396 91 378 91 362 " +
  "C91 348 89 338 90 326 C92 300 96 262 100 234 Z";

export interface ZoneShape {
  id: MuscleId;
  /** Trazado cerrado. Si `mirror` es true, ocupa solo la mitad izquierda (x <= 100). */
  d: string;
  mirror: boolean;
  /**
   * Zona de apoyo: repite en esta vista un grupo cuyo botón accesible está en la otra.
   * Se colorea y admite clic, pero no añade una segunda parada de tabulación.
   */
  secondary?: boolean;
}

const UPPER_ARM =
  "M49 127 C55 125 61 120 65 113 C66 127 63.5 147 60 162 C56 166 50 166 46 162 C45 150 46 137 49 127 Z";
const FOREARM =
  "M45 168 C50 171 55 171 59 168 C56 186 52 206 48 226 L39 226 C38.5 208 40 188 45 168 Z";
const SHOULDER =
  "M62 80.5 C54 82 49 90 49 102 C49 110 49.5 116 50.5 121 C56 117 62 109 66 99 C67 91 66.5 85 62 80.5 Z";

export const ZONES: Readonly<Record<MuscleView, readonly ZoneShape[]>> = {
  front: [
    {
      id: "trapecio",
      secondary: true,
      mirror: true,
      d: "M91 68 C89 73 82 77 70 80 L89 82 C90.5 78 91 73 91 68 Z",
    },
    { id: "deltoides", mirror: true, d: SHOULDER },
    {
      id: "pectoral",
      mirror: true,
      d: "M71 84 C80 82 92 83 98.5 86 L98.5 119 C92 125 80 125 73 119 C69 113 68 105 68 99 C68.5 93 69 88 71 84 Z",
    },
    { id: "biceps", mirror: true, d: UPPER_ARM },
    { id: "antebrazos", mirror: true, d: FOREARM },
    {
      id: "abs",
      mirror: false,
      d: "M86 129 C92 132 108 132 114 129 L113.5 172 C112 196 106 213 100 221 C94 213 88 196 86.5 172 Z",
    },
    {
      id: "cuadriceps",
      mirror: true,
      d: "M68 224 C73 230 78 234 83 236.5 C85.5 262 87.5 290 87 316 C82 321 74 321 69.5 316 C65.5 298 63.5 270 64.5 250 C64.5 240 66 231 68 224 Z",
    },
    {
      id: "aductores",
      mirror: true,
      d: "M85.5 239 C89 240 93.5 241 97 242.5 C95 262 93 284 91 304 C89.5 284 88 260 85.5 239 Z",
    },
  ],
  back: [
    {
      id: "trapecio",
      mirror: false,
      d:
        "M92.5 62 C97 60.5 103 60.5 107.5 62 C108.5 68 110.5 72.5 114.5 74.5 C121 77.5 127 78 133 80.5 " +
        "C123 84 113.5 89 108 97 C105 112 102 128 100 142 C98 128 95 112 92 97 " +
        "C86.5 89 77 84 67 80.5 C73 78 79 77.5 85.5 74.5 C89.5 72.5 91.5 68 92.5 62 Z",
    },
    { id: "deltoides", secondary: true, mirror: true, d: SHOULDER },
    {
      id: "dorsales",
      mirror: true,
      d: "M70 91 C77 91.5 84.5 94.5 90 100.5 C93 115 96 131 98 147 C96 157 93 166 89 174 C81.5 170 76.5 164 73.5 156 C71.5 140 70 122 69.5 108 C69.2 102 69.4 96 70 91 Z",
    },
    { id: "triceps", mirror: true, d: UPPER_ARM },
    { id: "antebrazos", secondary: true, mirror: true, d: FOREARM },
    {
      id: "lumbares",
      mirror: false,
      d: "M100 151 C98 160 95.5 170 92.5 178 L89.5 200 C93 203.5 97 205 100 205 C103 205 107 203.5 110.5 200 L107.5 178 C104.5 170 102 160 100 151 Z",
    },
    {
      id: "abductores",
      mirror: true,
      d: "M73.5 186 C78 184 83 187 86.5 192 C83 199 77 205 70.5 210 C70.3 202 71.5 194 73.5 186 Z",
    },
    {
      id: "gluteos",
      mirror: true,
      d: "M69 213.5 C77 207.5 90 207.5 98 213.5 L98 240 C92 250 78 251 70 244 C66 235 66 222 69 213.5 Z",
    },
    {
      id: "femorales",
      mirror: true,
      d: "M66.5 251 C74 257.5 89 257.5 95.5 250 C94.5 272 91.5 298 88.5 318 C83.5 322 74.5 322 69.5 318 C66 298 64 272 66.5 251 Z",
    },
    {
      id: "gemelos",
      mirror: true,
      d: "M68.5 333 C74 329 83 329 88 333 C89.5 346 88.5 362 86 378 C82 383 74 383 70 378 C66.8 362 66 346 68.5 333 Z",
    },
  ],
};

/** Líneas anatómicas decorativas (no interactivas). Las pares se reflejan. */
export const DETAILS: Readonly<Record<MuscleView, readonly { d: string; mirror: boolean }[]>> = {
  front: [
    { d: "M100 133 V214", mirror: false },
    { d: "M88.5 148 H111.5", mirror: false },
    { d: "M88 165 H112", mirror: false },
    { d: "M89 183 H111", mirror: false },
    { d: "M71 327 C75 332 82 332 86 327", mirror: true },
    { d: "M77 345 C76 362 77 380 79 398", mirror: true },
  ],
  back: [
    { d: "M100 64 V138", mirror: false },
    { d: "M100 153 V203", mirror: false },
    { d: "M72 326 C77 329 82 329 87 326", mirror: true },
    { d: "M79 386 V408", mirror: true },
  ],
};
