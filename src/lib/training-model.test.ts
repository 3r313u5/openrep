import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  GOALS,
  MUSCLES,
  SESSION_PRESETS,
  VOLUME_MAX,
  VOLUME_STEP,
  adjustReading,
  applySession,
  balanceSummary,
  demoWeek,
  emptyWeek,
  formatReading,
  formatSets,
  goalGap,
  goalStatus,
  intensity,
  intensityScale,
  isoWeekNumber,
  monday,
  normalizeWeek,
  normalizeWeekReport,
  numeric,
  parseReadingInput,
  sessionTotals,
  shiftWeek,
  volumeSummary,
  weekFromInput,
  weekRangeLabel,
} from "./training-model.ts";
import {
  BACKUP_KEY,
  LEGACY_STORAGE_KEY,
  STORAGE_KEY,
  WARNING_BACKUP_FAILED,
  createLocalStorageRepository,
  loadTraining,
  saveTraining,
  serializeTraining,
} from "./storage.ts";
import { createTrainingStore } from "./training-store.ts";

/** Doble de `localStorage` en memoria que registra cada escritura. */
function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  const writes: string[] = [];
  return {
    data,
    writes,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      writes.push(key);
      data.set(key, value);
    },
  };
}

/**
 * Doble con cuota: como un navegador real, rechaza con `QuotaExceededError` la escritura que
 * haría superar `limit` caracteres en total y deja el valor anterior como estaba.
 */
function quotaStorage(limit: number, initial: Record<string, string> = {}) {
  const storage = memoryStorage(initial);
  return {
    ...storage,
    setItem: (key: string, value: string) => {
      let total = key.length + value.length;
      for (const [k, v] of storage.data) if (k !== key) total += k.length + v.length;
      if (total > limit) throw new DOMException("sin espacio", "QuotaExceededError");
      storage.setItem(key, value);
    },
  };
}

const WEEK = "2026-11-30"; // lunes
const NEXT_WEEK = "2026-12-07"; // el lunes siguiente

describe("catálogos", () => {
  test("15 grupos musculares únicos, cada uno con su vista", () => {
    assert.equal(MUSCLES.length, 15);
    assert.equal(new Set(MUSCLES.map((m) => m.id)).size, 15);
    assert.deepEqual(
      MUSCLES.map((m) => m.id),
      [
        "dorsales", "femorales", "cuadriceps", "aductores", "abductores", "gemelos", "gluteos",
        "biceps", "triceps", "deltoides", "pectoral", "trapecio", "abs", "lumbares", "antebrazos",
      ],
    );
    for (const muscle of MUSCLES) assert.ok(muscle.view === "front" || muscle.view === "back");
    assert.equal(MUSCLES.filter((m) => m.view === "front").length, 7);
    assert.equal(MUSCLES.filter((m) => m.view === "back").length, 8);
  });

  test("6 pilares de salud y recuperación", () => {
    assert.deepEqual(
      GOALS.map((g) => g.id),
      ["sueno", "nutricion", "hidratacion", "pasos", "movilidad", "energia"],
    );
    assert.deepEqual(
      GOALS.map((g) => g.label),
      ["Sueño", "Nutrición", "Hidratación", "Pasos", "Movilidad", "Energía / Recuperación"],
    );
    for (const goal of GOALS) assert.ok(goal.short && goal.hint, `${goal.id}: nombre corto y ayuda`);
  });

  test("las sesiones rápidas solo reparten series válidas a grupos existentes", () => {
    const ids = new Set<string>(MUSCLES.map((m) => m.id));
    assert.deepEqual(
      SESSION_PRESETS.map((p) => p.label),
      ["Empuje", "Tirón", "Pierna", "Full Body"],
    );
    for (const preset of SESSION_PRESETS) {
      for (const [id, sets] of Object.entries(preset.plan)) {
        assert.ok(ids.has(id), `${preset.id}: grupo desconocido ${id}`);
        assert.equal(numeric(sets, VOLUME_MAX, VOLUME_STEP), sets);
        assert.ok(sets > 0);
      }
    }
  });
});

describe("null frente a 0", () => {
  test("numeric distingue «sin registrar» de «cero explícito»", () => {
    assert.equal(numeric(null, 100, 0.5), null);
    assert.equal(numeric(undefined, 100, 0.5), null);
    assert.equal(numeric("", 100, 0.5), null);
    assert.equal(numeric("   ", 100, 0.5), null);
    assert.equal(numeric(0, 100, 0.5), 0);
    assert.equal(numeric("0", 100, 0.5), 0);
    assert.ok(Object.is(numeric(-0, 100, 0.5), 0), "-0 se normaliza a 0");
  });

  test("una semana vacía es toda null, nunca 0", () => {
    const week = emptyWeek();
    for (const { id } of MUSCLES) assert.equal(week.volume[id], null);
    for (const { id } of GOALS) assert.deepEqual(week.goals[id], { current: null, target: null });
  });

  test("normalizeWeek conserva el 0 y no inventa ceros", () => {
    const week = normalizeWeek({
      volume: { pectoral: 0, dorsales: null, biceps: "", gemelos: 7.5 },
      goals: { sueno: { current: 0, target: null }, nutricion: { target: 0 } },
    });
    assert.equal(week.volume.pectoral, 0);
    assert.equal(week.volume.dorsales, null);
    assert.equal(week.volume.biceps, null);
    assert.equal(week.volume.gemelos, 7.5);
    assert.equal(week.volume.abs, null, "un grupo ausente queda sin registrar");
    assert.deepEqual(week.goals.sueno, { current: 0, target: null });
    assert.deepEqual(week.goals.nutricion, { current: null, target: 0 });
  });

  test("guardar y volver a leer mantiene null y 0 tal cual", () => {
    const storage = memoryStorage();
    const week = emptyWeek();
    week.volume.pectoral = 0;
    week.volume.dorsales = 12.5;
    week.goals.hidratacion = { current: 0, target: 7 };

    assert.equal(saveTraining(storage, { [WEEK]: week }), true);
    const raw = JSON.parse(storage.data.get(STORAGE_KEY) ?? "");
    assert.equal(raw.version, 2);
    assert.strictEqual(raw.weeks[WEEK].volume.pectoral, 0);
    assert.strictEqual(raw.weeks[WEEK].volume.abs, null);

    const loaded = loadTraining(storage);
    assert.equal(loaded.corrupt, false);
    assert.equal(loaded.warning, "");
    assert.deepEqual(loaded.weeks, { [WEEK]: week });
  });

  test("restar sobre «sin registrar» no crea un 0; sumar parte de cero", () => {
    assert.equal(adjustReading(null, -0.5), null);
    assert.equal(adjustReading(null, 0), null);
    assert.equal(adjustReading(null, 0.5), 0.5);
    assert.equal(adjustReading(0, -0.5), 0);
    assert.equal(adjustReading(0.5, -0.5), 0);
    assert.equal(adjustReading(99.5, 3), 100, "se limita al máximo");
    assert.equal(adjustReading(4, 1, 10, 1), 5);
    assert.equal(adjustReading(10, 1, 10, 1), 10);
  });

  test("el texto distingue los tres estados", () => {
    assert.equal(formatSets(null), "sin dato");
    assert.equal(formatSets(0), "0 series");
    assert.equal(formatSets(1), "1 serie");
    assert.equal(formatSets(7.5), "7,5 series");
    assert.equal(formatReading(null, "—"), "—");
  });
});

describe("series efectivas: pasos de 0,5 en 0..100", () => {
  test("acepta múltiplos de 0,5 dentro del rango", () => {
    for (const value of [0, 0.5, 1, 7.5, 42, 99.5, 100]) {
      assert.equal(numeric(value, VOLUME_MAX, VOLUME_STEP), value);
    }
    assert.equal(numeric("7.5", VOLUME_MAX, VOLUME_STEP), 7.5);
    assert.equal(numeric(" 12 ", VOLUME_MAX, VOLUME_STEP), 12);
  });

  test("rechaza valores inválidos devolviendo null, no 0", () => {
    const invalid: unknown[] = [
      -0.5, -1, 100.5, 101, 0.25, 7.3, 1e3, NaN, Infinity, -Infinity,
      "abc", "7,5", "1e1", "0x10", "-1", "+5", "5.", ".5", "7.5.1",
      true, false, [], [5], {}, { value: 5 }, () => 5,
    ];
    for (const value of invalid) {
      assert.equal(numeric(value, VOLUME_MAX, VOLUME_STEP), null, `debería rechazar ${String(value)}`);
    }
  });

  test("los objetivos usan pasos enteros en 0..10", () => {
    assert.equal(numeric(10, 10), 10);
    assert.equal(numeric(0, 10), 0);
    assert.equal(numeric(10.5, 10), null);
    assert.equal(numeric(7.5, 10), null);
    assert.equal(numeric(11, 10), null);
  });

  test("la entrada tecleada se valida sin corregir en silencio", () => {
    assert.deepEqual(parseReadingInput(""), { ok: true, value: null });
    assert.deepEqual(parseReadingInput("  "), { ok: true, value: null });
    assert.deepEqual(parseReadingInput("0"), { ok: true, value: 0 });
    assert.deepEqual(parseReadingInput("7,5"), { ok: true, value: 7.5 });
    assert.deepEqual(parseReadingInput("7.5"), { ok: true, value: 7.5 });
    for (const text of ["7,3", "101", "-1", "doce", "1,5,5"]) {
      const parsed = parseReadingInput(text);
      assert.equal(parsed.ok, false, `debería rechazar «${text}»`);
      if (!parsed.ok) assert.match(parsed.error, /entre 0 y 100 en pasos de 0,5/);
    }
  });
});

describe("semanas: lunes ISO en Europe/Madrid", () => {
  test("monday() devuelve el lunes de la semana", () => {
    assert.equal(monday(new Date("2026-12-01T10:00:00Z")), "2026-11-30"); // martes
    assert.equal(monday(new Date("2026-11-30T12:00:00Z")), "2026-11-30"); // lunes
    assert.equal(monday(new Date("2026-12-06T12:00:00Z")), "2026-11-30"); // domingo
    assert.match(monday(), /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(new Date(`${monday()}T12:00:00Z`).getUTCDay(), 1);
  });

  test("monday() usa el reloj de Madrid, no UTC", () => {
    // Invierno (UTC+1): domingo 23:30 UTC ya es lunes 00:30 en Madrid.
    assert.equal(monday(new Date("2026-12-06T22:30:00Z")), "2026-11-30");
    assert.equal(monday(new Date("2026-12-06T23:30:00Z")), "2026-12-07");
    // Verano (UTC+2): el cambio de semana llega una hora antes en UTC.
    assert.equal(monday(new Date("2026-06-28T21:30:00Z")), "2026-06-22");
    assert.equal(monday(new Date("2026-06-28T22:30:00Z")), "2026-06-29");
  });

  test("weekFromInput() normaliza cualquier día a su lunes", () => {
    assert.equal(weekFromInput("2026-11-30"), "2026-11-30");
    assert.equal(weekFromInput("2026-12-03"), "2026-11-30");
    assert.equal(weekFromInput("2026-12-06"), "2026-11-30");
    assert.equal(weekFromInput("2027-01-01"), "2026-12-28", "cruza el cambio de año");
    assert.equal(weekFromInput("2028-02-29"), "2028-02-28", "día bisiesto");
  });

  test("weekFromInput() rechaza fechas imposibles o mal formadas", () => {
    const invalid: unknown[] = [
      "", "2026-02-30", "2027-02-29", "2026-13-01", "2026-00-10", "2026-1-5", "30-11-2026",
      "2026-11-30T00:00:00Z", "1999-12-27", "2201-01-05", "hoy", null, undefined, 20261130,
    ];
    for (const value of invalid) {
      assert.equal(weekFromInput(value), null, `debería rechazar ${String(value)}`);
    }
  });

  test("shiftWeek() avanza y retrocede semanas completas", () => {
    assert.equal(shiftWeek("2026-11-30", 1), "2026-12-07");
    assert.equal(shiftWeek("2026-11-30", -1), "2026-11-23");
    assert.equal(shiftWeek("2026-11-30", 0), "2026-11-30");
    assert.equal(shiftWeek("2026-12-28", 1), "2027-01-04", "cambio de año");
    assert.equal(shiftWeek("2026-03-23", 1), "2026-03-30", "cambio a horario de verano");
    assert.equal(shiftWeek("2026-10-19", 1), "2026-10-26", "cambio a horario de invierno");
    assert.equal(shiftWeek("2026-12-02", 1), "2026-12-07", "normaliza antes de desplazar");
    assert.equal(shiftWeek("no-es-fecha", 1), null);
    assert.equal(shiftWeek("2026-11-30", 0.5), null);
    assert.equal(shiftWeek("2000-01-03", -1), null, "no sale del rango admitido");
  });

  test("número de semana ISO y etiqueta legible", () => {
    assert.equal(isoWeekNumber("2026-11-30"), 49);
    assert.equal(isoWeekNumber("2026-12-28"), 53);
    assert.equal(isoWeekNumber("2027-01-04"), 1);
    assert.equal(isoWeekNumber("2025-12-29"), 1, "la semana 1 de 2026 empieza en diciembre de 2025");
    assert.equal(isoWeekNumber("nada"), null);
    assert.equal(weekRangeLabel("2026-12-07"), "7 – 13 dic 2026");
    assert.equal(weekRangeLabel("2026-11-30"), "30 nov – 6 dic 2026");
    assert.equal(weekRangeLabel("2026-12-28"), "28 dic 2026 – 3 ene 2027");
  });
});

describe("normalizeWeek()", () => {
  test("cualquier entrada produce una semana completa y válida", () => {
    for (const raw of [null, undefined, 42, "texto", [], {}, { volume: [], goals: "x" }]) {
      const week = normalizeWeek(raw);
      assert.deepEqual(week, emptyWeek());
    }
  });

  test("descarta lo inválido campo a campo y conserva lo válido", () => {
    const { week, discarded } = normalizeWeekReport({
      volume: { pectoral: 12, dorsales: 7.3, biceps: -2, gemelos: "9.5", inventado: 5 },
      goals: {
        sueno: { current: 8, target: 11 },
        nutricion: "mucho",
        hidratacion: { current: 6.5, target: 7 },
      },
    });
    assert.equal(week.volume.pectoral, 12);
    assert.equal(week.volume.gemelos, 9.5);
    assert.equal(week.volume.dorsales, null);
    assert.equal(week.volume.biceps, null);
    assert.equal("inventado" in week.volume, false, "no admite grupos desconocidos");
    assert.deepEqual(week.goals.sueno, { current: 8, target: null });
    assert.deepEqual(week.goals.nutricion, { current: null, target: null });
    assert.deepEqual(week.goals.hidratacion, { current: null, target: 7 });
    assert.equal(discarded, 6, "7.3, -2, «inventado», meta 11, «mucho» y 6.5");
  });

  test("una clave desconocida cuenta como descarte en cualquier nivel", () => {
    const clean = demoWeek();
    const cases: [string, unknown][] = [
      ["raíz", { ...clean, notas: "pierna pesada" }],
      ["volume", { ...clean, volume: { pectoral: 2, desconocido: 7 } }],
      ["goals", { ...clean, goals: { ...clean.goals, ocio: { current: 7, target: 8 } } }],
      ["pilar", { ...clean, goals: { ...clean.goals, sueno: { current: 5, target: 6, nota: 1 } } }],
      ["valor nulo", { ...clean, volume: { ...clean.volume, desconocido: null } }],
    ];
    for (const [where, raw] of cases) {
      assert.equal(normalizeWeekReport(raw).discarded, 1, `clave desconocida en ${where}`);
    }
    const { week, discarded } = normalizeWeekReport({ volume: { pectoral: 2, desconocido: 7 } });
    assert.equal(discarded, 1);
    assert.equal(week.volume.pectoral, 2, "lo válido se conserva");
    assert.equal("desconocido" in week.volume, false);
  });

  test("una semana limpia no informa de descartes", () => {
    assert.equal(normalizeWeekReport(demoWeek()).discarded, 0);
    assert.equal(normalizeWeekReport(emptyWeek()).discarded, 0);
    assert.equal(normalizeWeekReport(undefined).discarded, 0);
    assert.equal(normalizeWeekReport("basura").discarded, 1);
  });

  test("es idempotente y no comparte referencias con la entrada", () => {
    const demo = demoWeek();
    const once = normalizeWeek(demo);
    assert.deepEqual(once, demo);
    assert.deepEqual(normalizeWeek(once), once);
    once.volume.pectoral = 99;
    once.goals.nutricion.current = 1;
    assert.equal(demo.volume.pectoral, 13);
    assert.equal(demo.goals.nutricion.current, 5);
  });
});

describe("volumeSummary()", () => {
  test("sin registros no hay total ni media: «sin datos» no es «cero»", () => {
    assert.deepEqual(volumeSummary(emptyWeek().volume), {
      known: 0, total: null, max: null, average: null, leaders: [],
    });
  });

  test("solo ceros explícitos: total 0 con grupos registrados y sin líderes", () => {
    const volume = emptyWeek().volume;
    volume.pectoral = 0;
    volume.abs = 0;
    assert.deepEqual(volumeSummary(volume), {
      known: 2, total: 0, max: 0, average: 0, leaders: [],
    });
  });

  test("total, máximo por grupo, grupos registrados y media", () => {
    const volume = emptyWeek().volume;
    volume.pectoral = 12;
    volume.dorsales = 12;
    volume.biceps = 4.5;
    volume.gemelos = 0;
    const summary = volumeSummary(volume);
    assert.equal(summary.known, 4);
    assert.equal(summary.total, 28.5);
    assert.equal(summary.max, 12);
    assert.equal(summary.average, 7.125, "la media divide entre grupos registrados, no entre 15");
    assert.deepEqual(summary.leaders, ["dorsales", "pectoral"]);
  });

  test("la semana demo cuadra", () => {
    const summary = volumeSummary(demoWeek().volume);
    assert.equal(summary.known, 13);
    assert.equal(summary.total, 103.5);
    assert.equal(summary.max, 14);
    assert.deepEqual(summary.leaders, ["dorsales"]);
  });
});

describe("intensidad del mapa", () => {
  test("tres estados: sin registrar, cero explícito y escala activa", () => {
    assert.equal(intensity(null, 14), "unset");
    assert.equal(intensity(0, 14), "zero");
    assert.equal(intensity(0, null), "zero");
    assert.equal(intensity(14, 14), 5);
    assert.equal(intensity(0.5, 14), 1);
    assert.equal(intensity(7, 14), 3);
    assert.equal(intensity(2, 10), 1, "el límite superior del tramo pertenece al tramo");
    assert.equal(intensity(2.5, 10), 2);
    assert.equal(intensity(5, null), 5, "sin máximo conocido, el propio valor es el máximo");
  });

  test("la leyenda coincide con el tramo que recibe cada valor", () => {
    assert.deepEqual(intensityScale(null), []);
    assert.deepEqual(intensityScale(0), []);
    assert.deepEqual(intensityScale(10), [
      { level: 1, from: 0.5, to: 2 },
      { level: 2, from: 2.5, to: 4 },
      { level: 3, from: 4.5, to: 6 },
      { level: 4, from: 6.5, to: 8 },
      { level: 5, from: 8.5, to: 10 },
    ]);
    for (const max of [0.5, 1, 3.5, 14, 33, 100]) {
      for (const range of intensityScale(max)) {
        if (range.from === null || range.to === null) continue;
        assert.equal(intensity(range.from, max), range.level, `max ${max}, desde ${range.from}`);
        assert.equal(intensity(range.to, max), range.level, `max ${max}, hasta ${range.to}`);
      }
    }
    assert.deepEqual(intensityScale(0.5).map((r) => r.from), [null, null, null, null, 0.5]);
  });
});

describe("sesión rápida", () => {
  test("suma el reparto al bloque y deja intacto el resto", () => {
    const before = emptyWeek().volume;
    before.pectoral = 6;
    before.aductores = 0;
    const after = applySession(before, { pectoral: 4, deltoides: 3, triceps: 3 });
    assert.equal(after.pectoral, 10);
    assert.equal(after.deltoides, 3, "sin registrar + 3 = 3");
    assert.equal(after.triceps, 3);
    assert.equal(after.aductores, 0);
    assert.equal(after.dorsales, null);
    assert.equal(before.pectoral, 6, "no muta la entrada");
  });

  test("0 series o valores inválidos en el plan no registran nada", () => {
    const before = emptyWeek().volume;
    const after = applySession(before, { pectoral: 0, biceps: 0.3, abs: -1, gemelos: 2 });
    assert.equal(after.pectoral, null, "un 0 en el plan no se convierte en 0 explícito");
    assert.equal(after.biceps, null);
    assert.equal(after.abs, null);
    assert.equal(after.gemelos, 2);
    assert.deepEqual(sessionTotals({ pectoral: 0, biceps: 0.3, gemelos: 2, abs: 1.5 }), {
      sets: 3.5, groups: 2,
    });
  });

  test("no supera el máximo de 100", () => {
    const before = emptyWeek().volume;
    before.dorsales = 98;
    assert.equal(applySession(before, { dorsales: 4 }).dorsales, 100);
  });
});

describe("pilares de salud: actual frente a meta", () => {
  test("actual frente a meta, con null si falta un dato", () => {
    assert.equal(goalGap({ current: 6, target: 8 }), -2);
    assert.equal(goalGap({ current: 0, target: 0 }), 0);
    assert.equal(goalGap({ current: null, target: 6 }), null);
    assert.equal(goalGap({ current: 6, target: null }), null);
    assert.equal(goalStatus({ current: 7, target: 7 }), "met");
    assert.equal(goalStatus({ current: 0, target: 0 }), "met");
    assert.equal(goalStatus({ current: 4, target: 7 }), "under");
    assert.equal(goalStatus({ current: 8, target: 7 }), "over");
    assert.equal(goalStatus({ current: null, target: 7 }), "unset");
  });

  test("resumen de los pilares", () => {
    assert.deepEqual(balanceSummary(emptyWeek().goals), { compared: 0, met: 0, meanGap: null });
    // demo: −2, −1, +1, 0, −3 y un pilar sin dato actual.
    assert.deepEqual(balanceSummary(demoWeek().goals), { compared: 5, met: 1, meanGap: 1.4 });
  });
});

describe("loadTraining(): datos guardados", () => {
  test("sin nada guardado: primera visita, sin avisos", () => {
    assert.deepEqual(loadTraining(memoryStorage()), {
      weeks: {}, warning: "", corrupt: false, empty: true, migrated: false,
    });
  });

  test("JSON corrupto: aviso claro y ni una sola escritura", () => {
    const broken = '{"version":2,"weeks":{"2026-11-30":{"volume":{"pectoral":12';
    const storage = memoryStorage({ [STORAGE_KEY]: broken });
    const loaded = loadTraining(storage);
    assert.equal(loaded.corrupt, true);
    assert.equal(loaded.empty, false);
    assert.deepEqual(loaded.weeks, {});
    assert.match(loaded.warning, /no se pueden leer/i);
    assert.match(loaded.warning, /No se han modificado ni borrado/);
    assert.deepEqual(storage.writes, []);
    assert.equal(storage.data.get(STORAGE_KEY), broken, "lo guardado sigue intacto");
  });

  test("formato no reconocido también se trata como corrupción", () => {
    const cases = [
      "null", "[]", '"texto"', "42", "{}", '{"version":1,"weeks":{}}', '{"version":3,"weeks":{}}',
      '{"version":2}', '{"version":2,"weeks":[]}', '{"version":2,"weeks":null}',
    ];
    for (const text of cases) {
      const storage = memoryStorage({ [STORAGE_KEY]: text });
      const loaded = loadTraining(storage);
      assert.equal(loaded.corrupt, true, `debería marcar corrupto: ${text}`);
      assert.notEqual(loaded.warning, "");
      assert.deepEqual(storage.writes, []);
    }
  });

  test("una clave que existe pero está vacía es corrupción, no primera visita", async () => {
    const storage = memoryStorage({ [STORAGE_KEY]: "" });
    const loaded = loadTraining(storage);
    assert.deepEqual(
      { weeks: loaded.weeks, corrupt: loaded.corrupt, empty: loaded.empty },
      { weeks: {}, corrupt: true, empty: false },
    );
    assert.match(loaded.warning, /no se pueden leer/i);

    const repository = createLocalStorageRepository(() => storage);
    assert.deepEqual(await repository.save({ [WEEK]: demoWeek() }), { ok: false, reason: "blocked" });
    assert.deepEqual(storage.writes, []);
    assert.equal(storage.data.get(STORAGE_KEY), "", "la clave vacía no se pisa sin confirmación");
  });

  test("claves desconocidas: avisa y protege lo guardado en vez de borrarlas", async () => {
    const week = (extra: object) => ({ volume: { pectoral: 2 }, goals: {}, ...extra });
    const cases: [string, unknown][] = [
      ["volume", { version: 2, weeks: { [WEEK]: { volume: { pectoral: 2, desconocido: 7 } } } }],
      // Un objetivo del formato anterior dentro del formato actual es una clave desconocida más.
      ["goals", { version: 2, weeks: { [WEEK]: week({ goals: { ocio: { current: 7 } } }) } }],
      ["pilar", { version: 2, weeks: { [WEEK]: week({ goals: { sueno: { current: 5, nota: 1 } } }) } }],
      ["raíz de la semana", { version: 2, weeks: { [WEEK]: week({ notas: "pierna pesada" }) } }],
      ["raíz del documento", { version: 2, weeks: { [WEEK]: week({}) }, ajustes: { tema: "claro" } }],
    ];
    for (const [where, data] of cases) {
      const text = JSON.stringify(data);
      const storage = memoryStorage({ [STORAGE_KEY]: text });
      const loaded = loadTraining(storage);
      assert.equal(loaded.corrupt, true, `clave desconocida en ${where}`);
      assert.match(loaded.warning, /^Un dato guardado no era válido/, where);
      assert.equal(loaded.weeks[WEEK].volume.pectoral, 2, "lo válido se sigue mostrando");

      const repository = createLocalStorageRepository(() => storage);
      const saved = await repository.save({ [NEXT_WEEK]: demoWeek() }, { dirtyWeeks: [NEXT_WEEK] });
      assert.deepEqual(saved, { ok: false, reason: "blocked" }, where);
      assert.equal(storage.data.get(STORAGE_KEY), text, `intacto con clave desconocida en ${where}`);
    }
  });

  test("corrupción parcial: recupera lo válido, avisa y bloquea", () => {
    const text = JSON.stringify({
      version: 2,
      weeks: {
        "2026-11-30": { volume: { pectoral: 12, dorsales: 7.3, abs: 0 }, goals: {} },
        "2026-12-01": { volume: { pectoral: 5 } }, // martes: clave no válida
      },
    });
    const storage = memoryStorage({ [STORAGE_KEY]: text });
    const loaded = loadTraining(storage);
    assert.equal(loaded.corrupt, true);
    assert.match(loaded.warning, /^2 datos guardados no eran válidos/);
    assert.deepEqual(Object.keys(loaded.weeks), ["2026-11-30"]);
    assert.equal(loaded.weeks["2026-11-30"].volume.pectoral, 12);
    assert.equal(loaded.weeks["2026-11-30"].volume.abs, 0);
    assert.equal(loaded.weeks["2026-11-30"].volume.dorsales, null, "7.3 no pasa a 0 ni se redondea");
    assert.deepEqual(storage.writes, []);
  });

  test("almacenamiento no disponible: aviso sin bloqueo", () => {
    const throwing = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("SecurityError");
      },
    };
    for (const storage of [null, undefined, throwing]) {
      const loaded = loadTraining(storage);
      assert.equal(loaded.corrupt, false);
      assert.equal(loaded.empty, true);
      assert.match(loaded.warning, /solo durarán esta visita/);
    }
    assert.equal(saveTraining(throwing, {}), false);
    assert.equal(saveTraining(null, {}), false);
  });

  test("serializeTraining nunca escribe claves ni valores inválidos", () => {
    const dirty = { [WEEK]: { volume: { pectoral: 7.3, abs: 0 } }, "2026-12-01": emptyWeek() };
    const parsed = JSON.parse(serializeTraining(dirty as never));
    assert.deepEqual(Object.keys(parsed.weeks), [WEEK]);
    assert.strictEqual(parsed.weeks[WEEK].volume.pectoral, null);
    assert.strictEqual(parsed.weeks[WEEK].volume.abs, 0);
  });
});

describe("TrainingRepository sobre localStorage", () => {
  test("con datos corruptos no guarda hasta recibir confirmación explícita", async () => {
    const broken = "{esto no es json";
    const storage = memoryStorage({ [STORAGE_KEY]: broken });
    const repository = createLocalStorageRepository(() => storage);
    const week = demoWeek();

    assert.equal((await repository.load()).corrupt, true);
    assert.deepEqual(await repository.save({ [WEEK]: week }), { ok: false, reason: "blocked" });
    assert.equal(storage.data.get(STORAGE_KEY), broken);
    assert.deepEqual(storage.writes, []);

    assert.deepEqual(await repository.save({ [WEEK]: week }, { overwrite: true }), {
      ok: true,
      weeks: { [WEEK]: week },
    });
    assert.equal(storage.data.get(BACKUP_KEY), broken, "lo ilegible se conserva como copia");
    assert.deepEqual(storage.writes, [BACKUP_KEY, STORAGE_KEY], "primero la copia, luego el dato");
    assert.deepEqual(loadTraining(storage).weeks, { [WEEK]: week });

    // Una vez sustituido, los guardados normales vuelven a funcionar (y no borran semanas).
    assert.deepEqual(await repository.save({}), { ok: true, weeks: { [WEEK]: week } });
  });

  test("«Guardar y sustituir» no toca el original si la copia no cabe (cuota)", async () => {
    const original = `{"version":2,"weeks":{"${WEEK}":{"notas":"${"x".repeat(4000)}`; // JSON cortado
    const replacement = { [WEEK]: demoWeek() };
    const shorter = serializeTraining(replacement);
    assert.ok(shorter.length < original.length, "el valor nuevo es más corto que el original");

    // Cabe el original y cabría el valor nuevo, pero no el original más su copia.
    const storage = quotaStorage(original.length + 200, { [STORAGE_KEY]: original });
    const repository = createLocalStorageRepository(() => storage);
    assert.equal((await repository.load()).corrupt, true);

    const result = await repository.save(replacement, { overwrite: true });
    assert.deepEqual(result, { ok: false, reason: "backup-failed" });
    assert.equal(storage.data.get(STORAGE_KEY), original, "el original sigue intacto");
    assert.equal(storage.data.has(BACKUP_KEY), false);
    assert.deepEqual(storage.writes, [], "no se llegó a escribir nada");
    assert.equal((await repository.load()).corrupt, true, "sigue bloqueado");

    // Con espacio para la copia, la misma orden sí sustituye.
    const roomy = quotaStorage(original.length * 3, { [STORAGE_KEY]: original });
    const saved = await createLocalStorageRepository(() => roomy).save(replacement, { overwrite: true });
    assert.equal(saved.ok, true);
    assert.equal(roomy.data.get(BACKUP_KEY), original);
    assert.equal(roomy.data.get(STORAGE_KEY), shorter);
  });

  test("«Guardar y sustituir» tampoco sigue si la copia no se puede verificar", async () => {
    const broken = "{roto";
    const storage = memoryStorage({ [STORAGE_KEY]: broken });
    const lossy = {
      ...storage,
      // Acepta la escritura de la copia sin error, pero guarda otra cosa.
      setItem: (key: string, value: string) =>
        storage.setItem(key, key === BACKUP_KEY ? value.slice(0, 2) : value),
    };
    const repository = createLocalStorageRepository(() => lossy);
    assert.deepEqual(await repository.save({ [WEEK]: demoWeek() }, { overwrite: true }), {
      ok: false,
      reason: "backup-failed",
    });
    assert.equal(storage.data.get(STORAGE_KEY), broken);
    assert.equal(storage.writes.includes(STORAGE_KEY), false);
  });

  test("dos repositorios sobre el mismo almacenamiento no se pisan las semanas", async () => {
    const storage = memoryStorage();
    const a = createLocalStorageRepository(() => storage);
    const b = createLocalStorageRepository(() => storage);
    const weekA = demoWeek();
    const weekB = emptyWeek();
    weekB.volume.gemelos = 0;
    weekB.goals.nutricion = { current: 3, target: null };

    // Las dos pestañas cargan antes de que ninguna haya guardado nada.
    assert.equal((await a.load()).empty, true);
    assert.equal((await b.load()).empty, true);

    assert.deepEqual(await a.save({ [WEEK]: weekA }, { dirtyWeeks: [WEEK] }), {
      ok: true,
      weeks: { [WEEK]: weekA },
    });
    // B no ha visto la semana de A: su memoria solo tiene la suya.
    assert.deepEqual(await b.save({ [NEXT_WEEK]: weekB }, { dirtyWeeks: [NEXT_WEEK] }), {
      ok: true,
      weeks: { [WEEK]: weekA, [NEXT_WEEK]: weekB },
    });

    const reloaded = await createLocalStorageRepository(() => storage).load();
    assert.equal(reloaded.corrupt, false);
    assert.deepEqual(reloaded.weeks, { [WEEK]: weekA, [NEXT_WEEK]: weekB });
  });

  test("un guardado normal solo escribe las semanas modificadas", async () => {
    const storage = memoryStorage();
    const fresh = demoWeek();
    saveTraining(storage, { [WEEK]: fresh });
    const repository = createLocalStorageRepository(() => storage);

    // Copia antigua de WEEK en memoria (otra pestaña la cambió después): no está modificada aquí.
    const stale = emptyWeek();
    const mine = emptyWeek();
    mine.volume.abs = 4;
    const saved = await repository.save({ [WEEK]: stale, [NEXT_WEEK]: mine }, { dirtyWeeks: [NEXT_WEEK] });
    assert.deepEqual(saved, { ok: true, weeks: { [WEEK]: fresh, [NEXT_WEEK]: mine } });
    assert.deepEqual(loadTraining(storage).weeks, { [WEEK]: fresh, [NEXT_WEEK]: mine });
  });

  test("si otra pestaña deja datos dañados, el guardado normal se bloquea", async () => {
    const storage = memoryStorage();
    const repository = createLocalStorageRepository(() => storage);
    assert.equal((await repository.load()).corrupt, false);
    storage.data.set(STORAGE_KEY, "{roto"); // escritura ajena, posterior a la carga
    assert.deepEqual(await repository.save({ [WEEK]: demoWeek() }), { ok: false, reason: "blocked" });
    assert.deepEqual(storage.writes, []);
    assert.equal(storage.data.get(STORAGE_KEY), "{roto");
  });

  test("guardar sin haber cargado antes tampoco pisa datos corruptos", async () => {
    const storage = memoryStorage({ [STORAGE_KEY]: "[1,2,3" });
    const repository = createLocalStorageRepository(() => storage);
    assert.deepEqual(await repository.save({ [WEEK]: emptyWeek() }), { ok: false, reason: "blocked" });
    assert.deepEqual(storage.writes, []);
  });

  test("con datos sanos guarda sin pedir nada y sin crear copias", async () => {
    const storage = memoryStorage();
    const repository = createLocalStorageRepository(() => storage);
    assert.equal((await repository.load()).empty, true);
    assert.deepEqual(await repository.save({ [WEEK]: demoWeek() }), {
      ok: true,
      weeks: { [WEEK]: demoWeek() },
    });
    assert.deepEqual(storage.writes, [STORAGE_KEY]);
    assert.equal(storage.data.has(BACKUP_KEY), false);
  });

  test("sin almacenamiento informa de que no pudo guardar", async () => {
    const repository = createLocalStorageRepository(() => null);
    await repository.load();
    assert.deepEqual(await repository.save({}), { ok: false, reason: "unavailable" });
  });
});

describe("migración desde el formato anterior (openrep.v1)", () => {
  /** Documento tal como lo escribía la versión con seis objetivos de equilibrio. */
  const legacyWeek = (volume: object, goals: object = {}) => ({
    volume: { ...Object.fromEntries(MUSCLES.map(({ id }) => [id, null])), ...volume },
    goals: {
      descanso: { current: null, target: null },
      ocio: { current: null, target: null },
      trabajo: { current: null, target: null },
      ejercicio: { current: null, target: null },
      relaciones: { current: null, target: null },
      proyectos: { current: null, target: null },
      ...goals,
    },
  });
  const legacyDoc = (weeks: object) => JSON.stringify({ version: 1, weeks });

  test("trae las series tal cual (null y 0 incluidos) y no bloquea", () => {
    const text = legacyDoc({
      [WEEK]: legacyWeek(
        { pectoral: 12, abs: 0, gemelos: 7.5 },
        { descanso: { current: 6, target: 8 }, trabajo: { current: 0, target: null } },
      ),
    });
    const storage = memoryStorage({ [LEGACY_STORAGE_KEY]: text });
    const loaded = loadTraining(storage);

    assert.equal(loaded.corrupt, false, "el formato anterior no es un dato dañado");
    assert.equal(loaded.empty, false);
    assert.equal(loaded.migrated, true);
    const week = emptyWeek();
    week.volume.pectoral = 12;
    week.volume.abs = 0;
    week.volume.gemelos = 7.5;
    assert.deepEqual(loaded.weeks, { [WEEK]: week }, "series conservadas, pilares sin registrar");
    assert.strictEqual(loaded.weeks[WEEK].volume.abs, 0, "el 0 explícito sigue siendo 0");
    assert.strictEqual(loaded.weeks[WEEK].volume.biceps, null, "lo no registrado sigue sin dato");
    assert.match(loaded.warning, /seis pilares de salud/);
    assert.match(loaded.warning, /sigue guardado, sin cambios/);
    assert.deepEqual(storage.writes, [], "leer no escribe");
  });

  test("ningún objetivo antiguo se convierte en pilar", () => {
    const storage = memoryStorage({
      [LEGACY_STORAGE_KEY]: legacyDoc({
        [WEEK]: legacyWeek({}, { descanso: { current: 9, target: 9 }, ejercicio: { current: 7, target: 7 } }),
      }),
    });
    const { weeks } = loadTraining(storage);
    for (const { id } of GOALS) assert.deepEqual(weeks[WEEK].goals[id], { current: null, target: null });
  });

  test("sin valores en los objetivos antiguos, la migración no avisa de nada", () => {
    const storage = memoryStorage({
      [LEGACY_STORAGE_KEY]: legacyDoc({ [WEEK]: legacyWeek({ dorsales: 14 }) }),
    });
    const loaded = loadTraining(storage);
    assert.equal(loaded.warning, "");
    assert.equal(loaded.migrated, true);
    assert.equal(loaded.weeks[WEEK].volume.dorsales, 14);
  });

  test("el primer guardado escribe openrep.v2 con todas las semanas y no toca openrep.v1", async () => {
    const text = legacyDoc({
      [WEEK]: legacyWeek({ pectoral: 12, abs: 0 }, { ocio: { current: 5, target: 6 } }),
      [NEXT_WEEK]: legacyWeek({ gluteos: 9 }),
    });
    const storage = memoryStorage({ [LEGACY_STORAGE_KEY]: text });
    const repository = createLocalStorageRepository(() => storage);
    const loaded = await repository.load();

    // Solo se edita una semana: la otra tiene que llegar igualmente al formato nuevo.
    const edited = { ...loaded.weeks[WEEK], goals: { ...loaded.weeks[WEEK].goals, sueno: { current: 7, target: 8 } } };
    const saved = await repository.save({ ...loaded.weeks, [WEEK]: edited }, { dirtyWeeks: [WEEK] });
    assert.deepEqual(saved, { ok: true, weeks: { [WEEK]: edited, [NEXT_WEEK]: loaded.weeks[NEXT_WEEK] } });

    assert.deepEqual(storage.writes, [STORAGE_KEY], "ni copia ni escritura en la clave anterior");
    assert.equal(storage.data.get(LEGACY_STORAGE_KEY), text, "openrep.v1 queda byte a byte igual");
    assert.equal(JSON.parse(storage.data.get(STORAGE_KEY) ?? "").version, 2);

    const reloaded = await repository.load();
    assert.deepEqual(
      { warning: reloaded.warning, corrupt: reloaded.corrupt, migrated: reloaded.migrated },
      { warning: "", corrupt: false, migrated: false },
      "una vez guardado, se lee el formato nuevo",
    );
    assert.deepEqual(reloaded.weeks, saved.ok ? saved.weeks : {});
    assert.equal(reloaded.weeks[NEXT_WEEK].volume.gluteos, 9);
  });

  test("datos no válidos en openrep.v1: se avisa, se trae lo válido y no se bloquea", async () => {
    const text = legacyDoc({
      [WEEK]: legacyWeek({ pectoral: 12, dorsales: 7.3 }),
      "2026-12-01": legacyWeek({ pectoral: 5 }), // martes: clave no válida
    });
    const storage = memoryStorage({ [LEGACY_STORAGE_KEY]: text });
    const loaded = loadTraining(storage);
    assert.equal(loaded.corrupt, false);
    assert.match(loaded.warning, /^2 datos de la versión anterior no eran válidos/);
    assert.deepEqual(Object.keys(loaded.weeks), [WEEK]);
    assert.equal(loaded.weeks[WEEK].volume.pectoral, 12);
    assert.equal(loaded.weeks[WEEK].volume.dorsales, null, "7.3 no pasa a 0 ni se redondea");

    const repository = createLocalStorageRepository(() => storage);
    assert.equal((await repository.save(loaded.weeks)).ok, true);
    assert.equal(storage.data.get(LEGACY_STORAGE_KEY), text, "el original no se pierde");
  });

  test("openrep.v1 ilegible: se explica y lo nuevo se guarda aparte", async () => {
    for (const text of ["{roto", "", "[]", '{"version":2,"weeks":{}}', '{"version":1,"weeks":[]}']) {
      const storage = memoryStorage({ [LEGACY_STORAGE_KEY]: text });
      const loaded = loadTraining(storage);
      assert.deepEqual(
        { weeks: loaded.weeks, corrupt: loaded.corrupt, empty: loaded.empty, migrated: loaded.migrated },
        { weeks: {}, corrupt: false, empty: false, migrated: true },
        text,
      );
      assert.match(loaded.warning, /versión anterior de OpenRep no se pueden leer/);

      const repository = createLocalStorageRepository(() => storage);
      assert.deepEqual(await repository.save({ [WEEK]: demoWeek() }), {
        ok: true,
        weeks: { [WEEK]: demoWeek() },
      });
      assert.deepEqual(storage.writes, [STORAGE_KEY]);
      assert.equal(storage.data.get(LEGACY_STORAGE_KEY), text, `intacto: ${text}`);
    }
  });

  test("si ya existe openrep.v2, manda aunque esté dañado: openrep.v1 no se vuelve a leer", async () => {
    const legacy = legacyDoc({ [WEEK]: legacyWeek({ pectoral: 12 }, { ocio: { current: 5, target: 6 } }) });

    const healthy = memoryStorage({ [LEGACY_STORAGE_KEY]: legacy });
    saveTraining(healthy, { [NEXT_WEEK]: demoWeek() });
    const loaded = loadTraining(healthy);
    assert.deepEqual(loaded.weeks, { [NEXT_WEEK]: demoWeek() });
    assert.deepEqual({ warning: loaded.warning, migrated: loaded.migrated }, { warning: "", migrated: false });

    const damaged = memoryStorage({ [LEGACY_STORAGE_KEY]: legacy, [STORAGE_KEY]: "{roto" });
    assert.equal(loadTraining(damaged).corrupt, true);
    const repository = createLocalStorageRepository(() => damaged);
    assert.deepEqual(await repository.save({ [WEEK]: demoWeek() }), { ok: false, reason: "blocked" });
    assert.deepEqual(damaged.writes, []);
  });

  test("el almacén enseña el aviso de migración y lo retira al primer guardado", async () => {
    const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
    const text = legacyDoc({ [WEEK]: legacyWeek({ pectoral: 12 }, { ocio: { current: 5, target: 6 } }) });
    const storage = memoryStorage({ [LEGACY_STORAGE_KEY]: text });
    const store = createTrainingStore(createLocalStorageRepository(() => storage));
    store.subscribe(() => {});
    await settle();

    let state = store.getSnapshot();
    assert.deepEqual(
      { blocked: state.blocked, migrated: state.migrated, firstVisit: state.firstVisit },
      { blocked: false, migrated: true, firstVisit: false },
    );
    assert.match(state.warning, /seis pilares de salud/);
    assert.equal(state.weeks[WEEK].volume.pectoral, 12);
    assert.deepEqual(storage.writes, [], "cargar no migra en disco: se espera al primer cambio");

    const next = { ...state.weeks[WEEK], volume: { ...state.weeks[WEEK].volume, pectoral: 13 } };
    store.setWeek(WEEK, next);
    await settle();
    state = store.getSnapshot();
    assert.deepEqual(
      { save: state.save, warning: state.warning, migrated: state.migrated },
      { save: "saved", warning: "", migrated: false },
    );
    assert.deepEqual(storage.writes, [STORAGE_KEY]);
    assert.equal(storage.data.get(LEGACY_STORAGE_KEY), text);
    assert.deepEqual(loadTraining(storage).weeks, { [WEEK]: next });
  });
});

describe("almacén observable", () => {
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

  test("el estado de servidor es fijo y los datos llegan tras suscribirse", async () => {
    const storage = memoryStorage();
    saveTraining(storage, { [WEEK]: demoWeek() });
    const store = createTrainingStore(createLocalStorageRepository(() => storage));

    assert.equal(store.getSnapshot().ready, false);
    assert.equal(store.getSnapshot(), store.getServerSnapshot());

    let notified = 0;
    const unsubscribe = store.subscribe(() => (notified += 1));
    await settle();
    assert.equal(store.getSnapshot().ready, true);
    assert.equal(store.getSnapshot().firstVisit, false);
    assert.deepEqual(store.getSnapshot().weeks[WEEK], demoWeek());
    assert.equal(notified, 1);
    unsubscribe();
  });

  test("primera visita: el primer cambio se guarda solo", async () => {
    const storage = memoryStorage();
    const store = createTrainingStore(createLocalStorageRepository(() => storage));
    store.setWeek(WEEK, demoWeek());
    assert.deepEqual(store.getSnapshot().weeks, {}, "antes de cargar no acepta cambios");

    store.subscribe(() => {});
    await settle();
    assert.equal(store.getSnapshot().firstVisit, true);

    store.setWeek(WEEK, demoWeek());
    await settle();
    assert.equal(store.getSnapshot().firstVisit, false);
    assert.equal(store.getSnapshot().save, "saved");
    assert.deepEqual(loadTraining(storage).weeks, { [WEEK]: demoWeek() });
  });

  test("con datos corruptos edita en memoria y solo guarda al confirmar", async () => {
    const broken = "{roto";
    const storage = memoryStorage({ [STORAGE_KEY]: broken });
    const store = createTrainingStore(createLocalStorageRepository(() => storage));
    store.subscribe(() => {});
    await settle();

    assert.equal(store.getSnapshot().blocked, true);
    assert.notEqual(store.getSnapshot().warning, "");

    store.setWeek(WEEK, demoWeek());
    await settle();
    assert.deepEqual(store.getSnapshot().weeks[WEEK], demoWeek());
    assert.equal(store.getSnapshot().save, "idle");
    assert.equal(storage.data.get(STORAGE_KEY), broken);
    assert.deepEqual(storage.writes, []);

    await store.confirmOverwrite();
    assert.equal(store.getSnapshot().blocked, false);
    assert.equal(store.getSnapshot().warning, "");
    assert.equal(store.getSnapshot().save, "saved");
    assert.deepEqual(loadTraining(storage).weeks, { [WEEK]: demoWeek() });
  });

  test("dos almacenes (dos pestañas) conservan las semanas del otro", async () => {
    const storage = memoryStorage();
    const tabA = createTrainingStore(createLocalStorageRepository(() => storage));
    const tabB = createTrainingStore(createLocalStorageRepository(() => storage));
    tabA.subscribe(() => {});
    tabB.subscribe(() => {});
    await settle();
    const weekB = emptyWeek();
    weekB.volume.dorsales = 6.5;

    tabA.setWeek(WEEK, demoWeek());
    await settle();
    tabB.setWeek(NEXT_WEEK, weekB); // B nunca ha visto la semana de A
    await settle();

    assert.equal(tabB.getSnapshot().save, "saved");
    assert.deepEqual(tabB.getSnapshot().weeks, { [WEEK]: demoWeek(), [NEXT_WEEK]: weekB });

    // Al recargar, las dos semanas siguen intactas.
    const reloaded = createTrainingStore(createLocalStorageRepository(() => storage));
    reloaded.subscribe(() => {});
    await settle();
    assert.equal(reloaded.getSnapshot().blocked, false);
    assert.deepEqual(reloaded.getSnapshot().weeks, { [WEEK]: demoWeek(), [NEXT_WEEK]: weekB });
  });

  test("el evento storage de otra pestaña actualiza el estado; sin suscriptores no escucha", async () => {
    const storage = memoryStorage();
    const events = new EventTarget();
    const storageEvent = (key: string | null) => Object.assign(new Event("storage"), { key });
    const store = createTrainingStore(createLocalStorageRepository(() => storage), events);
    const unsubscribe = store.subscribe(() => {});
    await settle();
    assert.deepEqual(store.getSnapshot().weeks, {});

    saveTraining(storage, { [WEEK]: demoWeek() }); // escribe otra pestaña
    events.dispatchEvent(storageEvent("openrep.theme"));
    await settle();
    assert.deepEqual(store.getSnapshot().weeks, {}, "otras claves no provocan lecturas");

    events.dispatchEvent(storageEvent(STORAGE_KEY));
    await settle();
    assert.deepEqual(store.getSnapshot().weeks, { [WEEK]: demoWeek() });
    assert.equal(store.getSnapshot().firstVisit, false);

    unsubscribe();
    saveTraining(storage, {});
    events.dispatchEvent(storageEvent(STORAGE_KEY));
    await settle();
    assert.deepEqual(store.getSnapshot().weeks, { [WEEK]: demoWeek() }, "ya no escucha");
  });

  test("si otra pestaña repara lo guardado, lo editado aquí se conserva y se guarda", async () => {
    const storage = memoryStorage({ [STORAGE_KEY]: "{roto" });
    const events = new EventTarget();
    const store = createTrainingStore(createLocalStorageRepository(() => storage), events);
    store.subscribe(() => {});
    await settle();
    const mine = emptyWeek();
    mine.volume.abs = 4;
    store.setWeek(NEXT_WEEK, mine);
    await settle();
    assert.equal(store.getSnapshot().blocked, true);
    assert.equal(storage.data.get(STORAGE_KEY), "{roto");

    saveTraining(storage, { [WEEK]: demoWeek() }); // otra pestaña sustituye lo dañado
    events.dispatchEvent(Object.assign(new Event("storage"), { key: STORAGE_KEY }));
    await settle();
    assert.equal(store.getSnapshot().blocked, false);
    assert.equal(store.getSnapshot().warning, "");
    assert.equal(store.getSnapshot().save, "saved");
    assert.deepEqual(store.getSnapshot().weeks, { [WEEK]: demoWeek(), [NEXT_WEEK]: mine });
    assert.deepEqual(loadTraining(storage).weeks, { [WEEK]: demoWeek(), [NEXT_WEEK]: mine });
  });

  test("si la copia de seguridad falla, sigue bloqueado y lo explica", async () => {
    const original = `{"roto":"${"x".repeat(4000)}`;
    const storage = quotaStorage(original.length + 200, { [STORAGE_KEY]: original });
    const store = createTrainingStore(createLocalStorageRepository(() => storage));
    store.subscribe(() => {});
    await settle();
    store.setWeek(WEEK, demoWeek());
    await settle();

    await store.confirmOverwrite();
    assert.equal(store.getSnapshot().blocked, true);
    assert.equal(store.getSnapshot().save, "failed");
    assert.equal(store.getSnapshot().warning, WARNING_BACKUP_FAILED);
    assert.match(store.getSnapshot().warning, /copia de seguridad/);
    assert.match(store.getSnapshot().warning, /lo guardado sigue intacto/);
    assert.deepEqual(store.getSnapshot().weeks[WEEK], demoWeek(), "lo editado sigue en memoria");
    assert.equal(storage.data.get(STORAGE_KEY), original);
    assert.deepEqual(storage.writes, []);
  });

  test("si el navegador no deja escribir, lo refleja sin perder lo editado", async () => {
    const store = createTrainingStore(createLocalStorageRepository(() => null));
    store.subscribe(() => {});
    await settle();
    assert.match(store.getSnapshot().warning, /solo durarán esta visita/);
    store.setWeek(WEEK, demoWeek());
    await settle();
    assert.equal(store.getSnapshot().save, "failed");
    assert.deepEqual(store.getSnapshot().weeks[WEEK], demoWeek());
  });
});
