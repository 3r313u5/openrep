import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { DRAFT_KEY, SESSION_MAX, clearDraft, isPristine, loadDraft, parseDraft, saveDraft } from "./draft.ts";
import { STORAGE_KEY, loadTraining, saveTraining } from "./storage.ts";
import { SESSION_PRESETS, demoWeek } from "./training-model.ts";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
}

const PUSH = SESSION_PRESETS[0];
const LEGS = SESSION_PRESETS[2];

describe("borrador local de la sesión en curso", () => {
  test("guardar y leer devuelve el mismo bloque y reparto, con el 0 intacto", () => {
    const storage = memoryStorage();
    const draft = { presetId: PUSH.id, plan: { pectoral: 5.5, deltoides: 0, triceps: 3 } };
    assert.equal(saveDraft(storage, draft), true);
    assert.deepEqual(loadDraft(storage), draft);
    assert.strictEqual(loadDraft(storage)?.plan.deltoides, 0);
    assert.deepEqual(JSON.parse(storage.data.get(DRAFT_KEY) ?? "").version, 1);
  });

  test("sin borrador, o tras borrarlo, no hay nada que recuperar", () => {
    const storage = memoryStorage();
    assert.equal(loadDraft(storage), null);
    saveDraft(storage, { presetId: LEGS.id, plan: { ...LEGS.plan } });
    assert.notEqual(loadDraft(storage), null);
    assert.equal(clearDraft(storage), true);
    assert.equal(loadDraft(storage), null);
    assert.equal(storage.data.has(DRAFT_KEY), false);
  });

  test("un borrador no válido se descarta entero, sin arreglarlo", () => {
    const valid = { version: 1, presetId: PUSH.id, plan: { pectoral: 4, deltoides: 3, triceps: 3 } };
    assert.notEqual(parseDraft(valid), null);
    const broken: [string, unknown][] = [
      ["bloque desconocido", { ...valid, presetId: "inventado" }],
      ["versión distinta", { ...valid, version: 2 }],
      ["grupo de otro bloque", { ...valid, plan: { ...valid.plan, cuadriceps: 2 } }],
      ["falta un grupo", { ...valid, plan: { pectoral: 4, deltoides: 3 } }],
      ["fuera de paso", { ...valid, plan: { ...valid.plan, pectoral: 4.3 } }],
      ["por encima del tope", { ...valid, plan: { ...valid.plan, pectoral: SESSION_MAX + 0.5 } }],
      ["valor nulo", { ...valid, plan: { ...valid.plan, pectoral: null } }],
      ["reparto que no es objeto", { ...valid, plan: [4, 3, 3] }],
      ["no es un objeto", "texto"],
    ];
    for (const [why, raw] of broken) assert.equal(parseDraft(raw), null, why);

    assert.equal(saveDraft(memoryStorage(), { presetId: "inventado", plan: {} }), false);
    for (const text of ["{roto", "", "null", "[]"]) {
      assert.equal(loadDraft(memoryStorage({ [DRAFT_KEY]: text })), null, text);
    }
  });

  test("si el navegador no deja leer o escribir, no falla", () => {
    const throwing = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {
        throw new Error("SecurityError");
      },
    };
    const draft = { presetId: PUSH.id, plan: { ...PUSH.plan } };
    for (const storage of [null, undefined, throwing]) {
      assert.equal(loadDraft(storage), null);
      assert.equal(saveDraft(storage, draft), false);
      assert.equal(clearDraft(storage), false);
    }
  });

  test("el borrador no toca los datos de entrenamiento, ni al revés", () => {
    const storage = memoryStorage();
    saveTraining(storage, { "2026-11-30": demoWeek() });
    const before = storage.data.get(STORAGE_KEY);

    saveDraft(storage, { presetId: LEGS.id, plan: { ...LEGS.plan } });
    storage.setItem(DRAFT_KEY, "{roto"); // un borrador dañado no bloquea nada
    assert.equal(storage.data.get(STORAGE_KEY), before);
    assert.equal(loadTraining(storage).corrupt, false);
    clearDraft(storage);
    assert.equal(storage.data.get(STORAGE_KEY), before);
  });

  test("el estado inicial (primer bloque sin retocar) no cuenta como borrador que recuperar", () => {
    assert.equal(isPristine({ presetId: PUSH.id, plan: { ...PUSH.plan } }), true);
    assert.equal(isPristine({ presetId: PUSH.id, plan: { ...PUSH.plan, pectoral: 5 } }), false);
    assert.equal(isPristine({ presetId: LEGS.id, plan: { ...LEGS.plan } }), false, "otro bloque ya es una elección");
  });
});
