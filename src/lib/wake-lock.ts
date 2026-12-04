/**
 * OpenRep · Wake Lock de pantalla para la sesión en vivo.
 *
 * Puro: no importa React ni toca `window`; recibe `navigator` y `document` (o dobles de prueba).
 * Nunca lanza: si el navegador no ofrece la API, si la rechaza o si el sistema suelta el bloqueo,
 * el estado lo cuenta y el entrenamiento sigue (la pantalla simplemente puede apagarse).
 *
 * Requiere contexto seguro (HTTPS o `localhost`): en HTTP por red local `navigator.wakeLock` no
 * existe y el estado es `unsupported`.
 *
 * Estados:
 *   idle         sin pedir (o ya liberado con `stop`)
 *   active       el navegador concedió el bloqueo y sigue vigente
 *   unsupported  el navegador no tiene `navigator.wakeLock` (o no hay `document`)
 *   denied       la petición se rechazó (batería baja, política del navegador…)
 *   released     el sistema soltó el bloqueo (p. ej. al ocultar la pestaña); se vuelve a pedir
 *                en cuanto la página está visible
 */

export type WakeLockStatus = "idle" | "active" | "unsupported" | "denied" | "released";

/** Parte del `WakeLockSentinel` que se usa. */
export interface WakeLockSentinelLike {
  release(): Promise<void>;
  addEventListener(type: "release", listener: () => void): void;
  removeEventListener?(type: "release", listener: () => void): void;
}

export interface WakeLockNavigatorLike {
  wakeLock?: { request(type: "screen"): Promise<WakeLockSentinelLike> };
}

export interface WakeLockDocumentLike {
  visibilityState?: string;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
}

export interface WakeLock {
  /** Empieza a mantener la pantalla encendida mientras la página esté visible. Idempotente. */
  start(): void;
  /** Libera el bloqueo y deja de vigilar la visibilidad. Idempotente. */
  stop(): void;
  getStatus(): WakeLockStatus;
  /** Avisa de cada cambio de estado. Devuelve la función que cancela la suscripción. */
  subscribe(listener: () => void): () => void;
}

export function createWakeLock(
  nav: WakeLockNavigatorLike | null | undefined,
  doc: WakeLockDocumentLike | null | undefined,
): WakeLock {
  let status: WakeLockStatus = "idle";
  let wanted = false;
  let sentinel: WakeLockSentinelLike | null = null;
  let pending = false;
  /** Cada `stop` o `start` nuevo invalida las peticiones que aún no han vuelto. */
  let epoch = 0;
  const listeners = new Set<() => void>();

  const set = (next: WakeLockStatus) => {
    if (status === next) return;
    status = next;
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // Un suscriptor roto no puede romper el bloqueo.
      }
    }
  };

  const visible = () => doc?.visibilityState === undefined || doc.visibilityState === "visible";

  const dropSentinel = () => {
    const current = sentinel;
    sentinel = null;
    if (!current) return;
    current.removeEventListener?.("release", onRelease);
    try {
      current.release().catch(() => {});
    } catch {
      // Ya estaba liberado.
    }
  };

  function onRelease() {
    // El sistema soltó el bloqueo (lo normal al ocultar la pestaña): no hay nada que liberar.
    sentinel = null;
    if (wanted) set("released");
  }

  const request = () => {
    if (!wanted || pending || sentinel !== null || !visible()) return;
    const api = nav?.wakeLock;
    if (!api || typeof api.request !== "function") {
      set("unsupported");
      return;
    }
    pending = true;
    const mine = epoch;
    let attempt: Promise<WakeLockSentinelLike>;
    try {
      attempt = Promise.resolve(api.request("screen"));
    } catch {
      pending = false;
      set("denied");
      return;
    }
    attempt.then(
      (granted) => {
        if (mine === epoch) pending = false;
        if (mine !== epoch || !wanted) {
          // Se paró (o se reinició) mientras se esperaba la respuesta: no se queda nada colgando.
          try {
            granted.release().catch(() => {});
          } catch {
            // Nada que hacer.
          }
          return;
        }
        sentinel = granted;
        try {
          granted.addEventListener("release", onRelease);
        } catch {
          // Sin evento de liberación: el estado se queda en `active` hasta el próximo cambio de visibilidad.
        }
        set("active");
      },
      () => {
        if (mine !== epoch) return;
        pending = false;
        if (wanted) set("denied");
      },
    );
  };

  const onVisibility = () => {
    if (!wanted) return;
    // Al ocultar, el navegador libera solo (llega el evento `release`); al volver, se pide de nuevo.
    if (visible()) request();
  };

  return {
    start() {
      if (wanted) return;
      wanted = true;
      epoch += 1;
      if (!nav?.wakeLock || !doc) {
        set("unsupported");
        return;
      }
      try {
        doc.addEventListener("visibilitychange", onVisibility);
      } catch {
        // Sin vigilancia de visibilidad, solo se pide una vez.
      }
      request();
    },
    stop() {
      const was = wanted;
      wanted = false;
      epoch += 1;
      if (was) {
        try {
          doc?.removeEventListener("visibilitychange", onVisibility);
        } catch {
          // Nada que quitar.
        }
      }
      dropSentinel();
      pending = false;
      set("idle");
    },
    getStatus: () => status,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** Texto discreto para cuando el bloqueo no está disponible; `null` si no hace falta decir nada. */
export function wakeLockNote(status: WakeLockStatus): string | null {
  return status === "unsupported" || status === "denied"
    ? "Tu navegador no permite mantener la pantalla encendida."
    : null;
}
