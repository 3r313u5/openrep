/**
 * Invariante de accesibilidad: cada combinación texto/fondo que usa la interfaz debe dar
 * >= 4.5:1 (WCAG AA) en el tema oscuro y en el claro.
 *
 * El test lee los tokens directamente de `src/app/globals.css`, compone las capas
 * translúcidas (panel sobre fondo, campo sobre panel…) y mide el contraste real.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

type Rgba = [number, number, number, number];
type Tokens = Record<string, string>;

const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");

function tokensOf(selector: string): Tokens {
  const start = css.indexOf(`${selector} {`);
  assert.notEqual(start, -1, `no se encuentra el bloque ${selector}`);
  const block = css.slice(start, css.indexOf("\n}", start));
  const tokens: Tokens = {};
  for (const match of block.matchAll(/(--[\w-]+):\s*([^;]+);/g)) tokens[match[1]] = match[2].trim();
  return tokens;
}

function parseColor(value: string): Rgba {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex) {
    const n = parseInt(hex[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1];
  }
  const rgba = /^rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)$/.exec(value);
  if (rgba) return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3]), Number(rgba[4])];
  throw new Error(`color no reconocido: ${value}`);
}

/** Compone `top` (posiblemente translúcido) sobre `bottom` (opaco). */
function over(top: Rgba, bottom: Rgba): Rgba {
  const a = top[3];
  return [0, 1, 2].map((i) => top[i] * a + bottom[i] * (1 - a)).concat(1) as Rgba;
}

function luminance([r, g, b]: Rgba): number {
  const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const THEMES: Array<[string, Tokens]> = [
  ["oscuro", tokensOf(":root")],
  ["claro", { ...tokensOf(":root"), ...tokensOf('html[data-theme="light"]') }],
];

for (const [name, tokens] of THEMES) {
  const color = (token: string) => {
    assert.ok(tokens[token], `falta el token ${token}`);
    return parseColor(tokens[token]);
  };
  const layers = (...stack: string[]) =>
    stack.map(color).reduce((bottom, top) => over(top, bottom));

  // Fondos reales sobre los que se pinta texto (de abajo arriba).
  const backgrounds: Record<string, Rgba> = {
    "página": color("--bg"),
    "página con halo": layers("--bg", "--glow-a", "--glow-b"),
    "panel (arriba)": layers("--bg", "--panel-top"),
    "panel (abajo)": layers("--bg", "--panel-bottom"),
    "panel con halo": layers("--bg", "--glow-a", "--glow-b", "--panel-top"),
    "barra de navegación": layers("--bg", "--nav-bg"),
    "campo o botón": layers("--bg", "--panel-top", "--field-bg"),
    "botón en hover": layers("--bg", "--panel-top", "--hover-bg"),
    "chip seleccionado": layers("--bg", "--panel-top", "--accent-soft"),
    "aviso": layers("--bg", "--warn-soft"),
    "aviso con botón": layers("--bg", "--warn-soft", "--field-bg"),
  };
  const texts = ["--fg", "--fg-soft", "--accent", "--ok", "--warn", "--danger"];

  describe(`contraste AA · tema ${name}`, () => {
    for (const [where, background] of Object.entries(backgrounds)) {
      test(`textos sobre ${where}`, () => {
        for (const token of texts) {
          const ratio = contrast(color(token), background);
          assert.ok(ratio >= 4.5, `${token} sobre ${where}: ${ratio.toFixed(2)}:1`);
        }
      });
    }

    test("botón principal y opción de tema activa (texto invertido)", () => {
      const primary = contrast(color("--accent-ink"), color("--accent"));
      assert.ok(primary >= 4.5, `--accent-ink sobre --accent: ${primary.toFixed(2)}:1`);
      // brightness(1.08) en hover aclara el fondo: se comprueba el peor caso.
      const hover = color("--accent").map((v, i) => (i < 3 ? Math.min(255, v * 1.08) : v)) as Rgba;
      const hovered = contrast(color("--accent-ink"), hover);
      assert.ok(hovered >= 4.5, `botón principal en hover: ${hovered.toFixed(2)}:1`);
      const inverted = contrast(color("--bg"), color("--fg"));
      assert.ok(inverted >= 4.5, `--bg sobre --fg: ${inverted.toFixed(2)}:1`);
      const selection = contrast(color("--accent-ink"), color("--accent"));
      assert.ok(selection >= 4.5);
    });

    test("apertura, cronómetro, rutina y estados de la tira de series", () => {
      for (const [front, back] of [
        ["--fg-soft", "--workout-top"],
        ["--workout-title", "--workout-top"],
        ["--workout-highlight", "--workout-top"],
        ["--accent", "--workout-top"],
        ["--fg-soft", "--workout-empty"],
        ["--accent-ink", "--accent"],
      ]) {
        const ratio = contrast(color(front), color(back));
        assert.ok(ratio >= 4.5, `${front} sobre ${back}: ${ratio.toFixed(2)}:1`);
      }
    });

    test("el mapa distingue sus estados sin depender de un único tono", () => {
      const ramp = ["--lvl-1", "--lvl-2", "--lvl-3", "--lvl-4", "--lvl-5"].map((t) =>
        luminance(color(t)),
      );
      // La escala es monótona en luminosidad: se lee también en escala de grises.
      const direction = Math.sign(ramp[4] - ramp[0]);
      for (let i = 1; i < ramp.length; i += 1) {
        assert.equal(Math.sign(ramp[i] - ramp[i - 1]), direction, `tramo ${i} → ${i + 1}`);
      }
      // El contorno de cada zona se ve sobre la silueta (>= 3:1, WCAG 1.4.11).
      for (const edge of ["--zone-edge", "--zone-select", "--focus-ring"]) {
        const ratio = contrast(color(edge), color("--body-fill"));
        assert.ok(ratio >= 3, `${edge} sobre la silueta: ${ratio.toFixed(2)}:1`);
      }
      // «0 explícito» es un relleno sólido distinto del fondo de «sin registrar».
      assert.notEqual(tokens["--zone-zero"], tokens["--zone-unset-bg"]);
    });
  });
}
