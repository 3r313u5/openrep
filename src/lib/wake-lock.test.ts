/**
 * P4-T13 · Wake Lock y reloj de descanso.
 *
 * Todo con dobles de prueba: ni navegador ni temporizadores reales. Los casos del Wake Lock son
 * los del contrato (§10.7): sin soporte → `unsupported` sin lanzar; rechazo → `denied`;
 * `hidden → visible` vuelve a pedirlo; `stop` lo libera; el evento `release` del sentinel se
 * gestiona. El reloj se prueba con instantes explícitos, sin esperar.
 */

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  FRESH_END_MS,
  formatClock,
  formatElapsed,
  restLabel,
  restProgress,
  restView,
  shouldNotifyEnd,
} from "../components/live/rest-clock.ts";
import { createWakeLock, wakeLockNote } from "./wake-lock.ts";
import type { WakeLockDocumentLike, WakeLockNavigatorLike, WakeLockSentinelLike } from "./wake-lock.ts";

// ───────────────────────────── Dobles ─────────────────────────────

class FakeSentinel implements WakeLockSentinelLike {
  released = false;
  releaseCalls = 0;
  private listeners = new Set<() => void>();
  async release() {
    this.releaseCalls += 1;
    this.released = true;
  }
  addEventListener(_type: "release", listener: () => void) {
    this.listeners.add(listener);
  }
  removeEventListener(_type: "release", listener: () => void) {
    this.listeners.delete(listener);
  }
  /** El sistema suelta el bloqueo (como al ocultar la pestaña). */
  systemRelease() {
    this.released = true;
    for (const listener of [...this.listeners]) listener();
  }
  get listenerCount() {
    return this.listeners.size;
  }
}

class FakeDocument implements WakeLockDocumentLike {
  visibilityState = "visible";
  private listeners = new Set<() => void>();
  addEventListener(_type: "visibilitychange", listener: () => void) {
    this.listeners.add(listener);
  }
  removeEventListener(_type: "visibilitychange", listener: () => void) {
    this.listeners.delete(listener);
  }
  setVisibility(state: "visible" | "hidden") {
    this.visibilityState = state;
    for (const listener of [...this.listeners]) listener();
  }
  get listenerCount() {
    return this.listeners.size;
  }
}

interface FakeNavigator extends WakeLockNavigatorLike {
  requests: number;
  sentinels: FakeSentinel[];
}

function navigatorWith(behaviour: "grant" | "reject" | "throw" | "manual"): FakeNavigator & {
  resolve: () => void;
  rejectPending: () => void;
} {
  let pendingResolve: (() => void) | null = null;
  let pendingReject: (() => void) | null = null;
  const nav = {
    requests: 0,
    sentinels: [] as FakeSentinel[],
    resolve: () => pendingResolve?.(),
    rejectPending: () => pendingReject?.(),
    wakeLock: {
      request(type: "screen"): Promise<WakeLockSentinelLike> {
        assert.equal(type, "screen");
        nav.requests += 1;
        if (behaviour === "throw") throw new Error("NotAllowedError");
        if (behaviour === "reject") return Promise.reject(new Error("NotAllowedError"));
        const sentinel = new FakeSentinel();
        nav.sentinels.push(sentinel);
        if (behaviour === "grant") return Promise.resolve(sentinel);
        return new Promise<WakeLockSentinelLike>((resolve, reject) => {
          pendingResolve = () => resolve(sentinel);
          pendingReject = () => reject(new Error("NotAllowedError"));
        });
      },
    },
  };
  return nav;
}

/** Deja que se resuelvan las promesas ya encoladas. */
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

// ───────────────────────────── Wake Lock ─────────────────────────────

describe("Wake Lock · sin soporte", () => {
  test("sin `navigator.wakeLock` queda en unsupported y no lanza", () => {
    const doc = new FakeDocument();
    const lock = createWakeLock({}, doc);
    assert.doesNotThrow(() => lock.start());
    assert.equal(lock.getStatus(), "unsupported");
    assert.equal(doc.listenerCount, 0, "sin soporte no vigila la visibilidad");
    assert.doesNotThrow(() => lock.stop());
    assert.equal(lock.getStatus(), "idle");
  });

  test("sin navigator ni document (servidor) tampoco lanza", () => {
    const lock = createWakeLock(undefined, undefined);
    assert.doesNotThrow(() => lock.start());
    assert.equal(lock.getStatus(), "unsupported");
    assert.doesNotThrow(() => lock.stop());
    assert.doesNotThrow(() => lock.stop());
  });

  test("la nota solo aparece cuando no hay bloqueo disponible", () => {
    assert.equal(wakeLockNote("unsupported"), "Tu navegador no permite mantener la pantalla encendida.");
    assert.equal(wakeLockNote("denied"), "Tu navegador no permite mantener la pantalla encendida.");
    for (const status of ["idle", "active", "released"] as const) assert.equal(wakeLockNote(status), null);
  });
});

describe("Wake Lock · petición", () => {
  test("concedido → active y suscriptores avisados una vez por cambio", async () => {
    const nav = navigatorWith("grant");
    const lock = createWakeLock(nav, new FakeDocument());
    const seen: string[] = [];
    lock.subscribe(() => seen.push(lock.getStatus()));
    lock.start();
    lock.start(); // idempotente
    await flush();
    assert.equal(lock.getStatus(), "active");
    assert.equal(nav.requests, 1);
    assert.deepEqual(seen, ["active"]);
  });

  test("rechazo asíncrono → denied sin lanzar", async () => {
    const lock = createWakeLock(navigatorWith("reject"), new FakeDocument());
    lock.start();
    await flush();
    assert.equal(lock.getStatus(), "denied");
  });

  test("rechazo síncrono (request lanza) → denied sin lanzar", () => {
    const lock = createWakeLock(navigatorWith("throw"), new FakeDocument());
    assert.doesNotThrow(() => lock.start());
    assert.equal(lock.getStatus(), "denied");
  });

  test("con la página oculta no pide nada; al verse, sí", async () => {
    const doc = new FakeDocument();
    doc.visibilityState = "hidden";
    const nav = navigatorWith("grant");
    const lock = createWakeLock(nav, doc);
    lock.start();
    await flush();
    assert.equal(nav.requests, 0);
    assert.equal(lock.getStatus(), "idle");
    doc.setVisibility("visible");
    await flush();
    assert.equal(nav.requests, 1);
    assert.equal(lock.getStatus(), "active");
  });

  test("un suscriptor que lanza no rompe el estado", async () => {
    const lock = createWakeLock(navigatorWith("grant"), new FakeDocument());
    lock.subscribe(() => {
      throw new Error("suscriptor roto");
    });
    lock.start();
    await flush();
    assert.equal(lock.getStatus(), "active");
  });
});

describe("Wake Lock · visibilidad y liberación", () => {
  test("hidden → visible vuelve a pedirlo", async () => {
    const doc = new FakeDocument();
    const nav = navigatorWith("grant");
    const lock = createWakeLock(nav, doc);
    lock.start();
    await flush();
    assert.equal(lock.getStatus(), "active");

    // Al ocultar, el navegador libera el bloqueo y avisa por el sentinel.
    doc.visibilityState = "hidden";
    nav.sentinels[0].systemRelease();
    doc.setVisibility("hidden");
    assert.equal(lock.getStatus(), "released");
    assert.equal(nav.requests, 1, "oculta: no se vuelve a pedir");

    doc.setVisibility("visible");
    await flush();
    assert.equal(nav.requests, 2);
    assert.equal(lock.getStatus(), "active");
  });

  test("el evento release del sentinel se gestiona: released, sin liberar dos veces", async () => {
    const nav = navigatorWith("grant");
    const lock = createWakeLock(nav, new FakeDocument());
    lock.start();
    await flush();
    nav.sentinels[0].systemRelease();
    assert.equal(lock.getStatus(), "released");
    lock.stop();
    assert.equal(lock.getStatus(), "idle");
    assert.equal(nav.sentinels[0].releaseCalls, 0, "ya lo soltó el sistema: no hay nada que liberar");
  });

  test("visibilitychange con la página ya visible y el bloqueo vigente no pide otro", async () => {
    const doc = new FakeDocument();
    const nav = navigatorWith("grant");
    const lock = createWakeLock(nav, doc);
    lock.start();
    await flush();
    doc.setVisibility("visible");
    doc.setVisibility("visible");
    await flush();
    assert.equal(nav.requests, 1);
  });

  test("stop libera el sentinel, quita los oyentes y deja idle", async () => {
    const doc = new FakeDocument();
    const nav = navigatorWith("grant");
    const lock = createWakeLock(nav, doc);
    lock.start();
    await flush();
    assert.equal(doc.listenerCount, 1);
    assert.equal(nav.sentinels[0].listenerCount, 1);
    lock.stop();
    assert.equal(lock.getStatus(), "idle");
    assert.equal(nav.sentinels[0].releaseCalls, 1);
    assert.equal(nav.sentinels[0].listenerCount, 0);
    assert.equal(doc.listenerCount, 0);
    // Tras parar, ocultar y mostrar no vuelve a pedir.
    doc.setVisibility("hidden");
    doc.setVisibility("visible");
    await flush();
    assert.equal(nav.requests, 1);
    lock.stop(); // idempotente
    assert.equal(nav.sentinels[0].releaseCalls, 1);
  });

  test("stop mientras la petición está en vuelo libera el sentinel cuando llega", async () => {
    const nav = navigatorWith("manual");
    const lock = createWakeLock(nav, new FakeDocument());
    lock.start();
    lock.stop();
    nav.resolve();
    await flush();
    assert.equal(lock.getStatus(), "idle");
    assert.equal(nav.sentinels[0].releaseCalls, 1, "no queda un bloqueo huérfano");
  });

  test("una petición vieja rechazada tras stop no cambia el estado", async () => {
    const nav = navigatorWith("manual");
    const lock = createWakeLock(nav, new FakeDocument());
    lock.start();
    lock.stop();
    nav.rejectPending();
    await flush();
    assert.equal(lock.getStatus(), "idle");
  });

  test("start tras stop pide de nuevo y solo cuenta la petición nueva", async () => {
    const nav = navigatorWith("grant");
    const lock = createWakeLock(nav, new FakeDocument());
    lock.start();
    await flush();
    lock.stop();
    lock.start();
    await flush();
    assert.equal(nav.requests, 2);
    assert.equal(lock.getStatus(), "active");
  });

  test("cancelar la suscripción deja de avisar", async () => {
    const lock = createWakeLock(navigatorWith("grant"), new FakeDocument());
    let calls = 0;
    const off = lock.subscribe(() => {
      calls += 1;
    });
    off();
    lock.start();
    await flush();
    assert.equal(calls, 0);
  });
});

// ───────────────────────────── Reloj de descanso ─────────────────────────────

const T0 = Date.parse("2026-12-04T10:00:00.000Z");
const ends = (offsetMs: number) => ({ endsAt: new Date(T0 + offsetMs).toISOString() });

describe("Reloj de descanso (aislado, sin esperar)", () => {
  test("restView: en marcha, terminado y fecha ilegible", () => {
    assert.deepEqual(restView(ends(90_000), T0), { phase: "running", remainingMs: 90_000, overdueMs: 0 });
    assert.deepEqual(restView(ends(0), T0), { phase: "done", remainingMs: 0, overdueMs: 0 });
    assert.deepEqual(restView(ends(-80_000), T0), { phase: "done", remainingMs: 0, overdueMs: 80_000 });
    assert.equal(restView(null, T0), null);
    assert.equal(restView({ endsAt: "no es una fecha" }, T0), null);
    assert.equal(restView(ends(1000), Number.NaN), null);
  });

  test("el tiempo restante nunca es negativo", () => {
    for (const offset of [-1, -1000, -3_600_000]) {
      const view = restView(ends(offset), T0);
      assert.ok(view !== null && view.remainingMs === 0);
    }
  });

  test("formatClock redondea hacia arriba y formatElapsed hacia abajo", () => {
    assert.equal(formatClock(90_000), "1:30");
    assert.equal(formatClock(89_001), "1:30");
    assert.equal(formatClock(1), "0:01");
    assert.equal(formatClock(0), "0:00");
    assert.equal(formatClock(-5), "0:00");
    assert.equal(formatClock(600_000), "10:00");
    assert.equal(formatElapsed(80_999), "1:20");
    assert.equal(formatElapsed(0), "0:00");
    assert.equal(formatElapsed(Number.NaN), "0:00");
  });

  test("restLabel: cuenta atrás, «terminado» y «terminado hace 1:20»", () => {
    assert.equal(restLabel(restView(ends(61_000), T0)!), "1:01");
    assert.equal(restLabel(restView(ends(0), T0)!), "Descanso terminado");
    assert.equal(restLabel(restView(ends(-80_000), T0)!), "Descanso terminado hace 1:20");
  });

  test("recargar a mitad del descanso no deriva: solo depende del instante", () => {
    const rest = ends(90_000);
    // Da igual cuántas lecturas intermedias haya habido (o ninguna, tras recargar).
    assert.equal(restView(rest, T0 + 30_000)!.remainingMs, 60_000);
    assert.equal(restView(rest, T0 + 60_000)!.remainingMs, 30_000);
    assert.equal(restView(rest, T0 + 89_999)!.remainingMs, 1);
  });

  test("solo se vibra si se ve acabar el descanso, no al volver de segundo plano", () => {
    const rest = ends(90_000);
    const running = restView(rest, T0 + 89_000);
    const justDone = restView(rest, T0 + 90_400);
    assert.equal(shouldNotifyEnd(running, justDone), true);
    // Vuelve a la pestaña 1:20 después del final: se muestra «hace 1:20» y no se vibra.
    const returned = restView(rest, T0 + 90_000 + 80_000);
    assert.equal(shouldNotifyEnd(running, returned), false);
    assert.ok(returned!.overdueMs > FRESH_END_MS);
    // Ya estaba terminado al montar (sin lectura previa) o entre dos lecturas terminadas.
    assert.equal(shouldNotifyEnd(null, justDone), false);
    assert.equal(shouldNotifyEnd(justDone, returned), false);
    // Sigue en marcha o no hay descanso.
    assert.equal(shouldNotifyEnd(running, running), false);
    assert.equal(shouldNotifyEnd(running, null), false);
  });

  test("«+15 s» tras acabar reabre el descanso y vuelve a poder avisar", () => {
    const first = restView(ends(0), T0 + 1000)!;
    assert.equal(first.phase, "done");
    const extended = restView(ends(15_000 + 1000), T0 + 1000)!;
    assert.equal(extended.phase, "running");
    assert.equal(shouldNotifyEnd(first, extended), false);
    assert.equal(shouldNotifyEnd(extended, restView(ends(16_000), T0 + 16_500)), true);
  });

  test("restProgress: fracción acotada y null sin duración", () => {
    const view = restView(ends(45_000), T0)!;
    assert.equal(restProgress(view, 90_000), 0.5);
    assert.equal(restProgress(view, 30_000), 0, "tras «+15 s» no pasa de 0");
    assert.equal(restProgress(restView(ends(-1), T0)!, 90_000), 1);
    assert.equal(restProgress(view, null), null);
    assert.equal(restProgress(view, 0), null);
  });
});
