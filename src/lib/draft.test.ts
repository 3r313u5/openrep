import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { provideTestLocks } from "./client-locks.test-support.ts";

import { LEGACY_DRAFT_KEY, SESSION_MAX, draftKey, isPristine, parseDraft, readLegacy, readQuick, writeQuick } from "./draft.ts";
import { STORAGE_KEY, loadTraining, saveTraining } from "./storage.ts";
import { SESSION_PRESETS, demoWeek } from "./training-model.ts";

provideTestLocks();

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
}

const active = () => true;
const PUSH = SESSION_PRESETS[0];
const LEGS = SESSION_PRESETS[2];

describe("borrador local de la sesión en curso", () => {
  test("T-BR: el antiguo se recupera expresamente en invitado sin tocar el original ni otra cuenta", async () => {
    const draft = { presetId: PUSH.id, plan: { pectoral: 5.5, deltoides: 0, triceps: 3 } };
    const raw = JSON.stringify({ version: 1, ...draft });
    const storage = memoryStorage({ [LEGACY_DRAFT_KEY]: raw });
    assert.equal(readQuick(storage, "local").draft, null);
    assert.deepEqual(readLegacy(storage), draft);
    await assert.rejects(writeQuick(storage, "u:A", 0, draft, active, true));
    await writeQuick(storage, "local", 0, draft, active, true);
    assert.deepEqual(readQuick(storage, "local"), { revision: 1, draft });
    assert.equal(readQuick(storage, "u:A").draft, null);
    assert.equal(storage.getItem(LEGACY_DRAFT_KEY), raw);
    await writeQuick(storage, "local", 1, null, active);
    await assert.rejects(writeQuick(storage, "local", 0, draft, active, true));
    assert.deepEqual(readQuick(storage, "local"), { revision: 2, draft: null });
    assert.equal(storage.getItem(LEGACY_DRAFT_KEY), raw);
  });

  test("dos pestañas con la misma revisión no pueden reemplazarse", async () => {
    const storage = memoryStorage();
    const draft = { presetId: LEGS.id, plan: { ...LEGS.plan } };
    const result = await Promise.allSettled([
      writeQuick(storage, "u:A", 0, draft, active), writeQuick(storage, "u:A", 0, null, active),
    ]);
    assert.deepEqual(result.map(r => r.status), ["fulfilled", "rejected"]);
    assert.deepEqual(readQuick(storage, "u:A").draft, draft);
    await assert.rejects(writeQuick(storage, "u:A", 1, null, () => false));
    assert.equal(readQuick(storage, "u:B").draft, null);
  });

  test("un borrador no válido se descarta entero, sin arreglarlo", async () => {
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

    await assert.rejects(writeQuick(memoryStorage(), "local", 0, { presetId: "inventado", plan: {} }, active));
    for (const text of ["{roto", "", "null", "[]"]) {
      const storage = memoryStorage({ [draftKey("local")]: text });
      assert.throws(() => readQuick(storage, "local"));
      await assert.rejects(writeQuick(storage, "local", 0, null, active));
      assert.equal(storage.getItem(draftKey("local")), text);
    }
  });

  test("si el navegador no deja leer o escribir se conserva el original", async () => {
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
    for (const storage of [null, throwing]) {
      assert.throws(() => readQuick(storage, "local"));
      await assert.rejects(writeQuick(storage, "local", 0, draft, active));
    }
  });

  test("el borrador no toca los datos de entrenamiento, ni al revés", async () => {
    const storage = memoryStorage();
    saveTraining(storage, { "2026-11-30": demoWeek() });
    const before = storage.data.get(STORAGE_KEY);

    await writeQuick(storage, "local", 0, { presetId: LEGS.id, plan: { ...LEGS.plan } }, active);
    storage.setItem(draftKey("local"), "{roto"); // un borrador dañado no bloquea nada
    assert.equal(storage.data.get(STORAGE_KEY), before);
    assert.equal(loadTraining(storage).corrupt, false);
    await assert.rejects(writeQuick(storage, "local", 1, null, active));
    assert.equal(storage.data.get(STORAGE_KEY), before);
  });

  test("el estado inicial (primer bloque sin retocar) no cuenta como borrador que recuperar", () => {
    assert.equal(isPristine({ presetId: PUSH.id, plan: { ...PUSH.plan } }), true);
    assert.equal(isPristine({ presetId: PUSH.id, plan: { ...PUSH.plan, pectoral: 5 } }), false);
    assert.equal(isPristine({ presetId: LEGS.id, plan: { ...LEGS.plan } }), false, "otro bloque ya es una elección");
  });
});
