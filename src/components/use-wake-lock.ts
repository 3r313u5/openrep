"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

import { createWakeLock } from "@/lib/wake-lock";
import type { WakeLockStatus } from "@/lib/wake-lock";

const serverStatus = (): WakeLockStatus => "idle";

/**
 * Mantiene la pantalla encendida mientras `enabled` sea `true`. Devuelve el estado del bloqueo
 * (`idle | active | unsupported | denied | released`); nunca lanza. Al desmontar o al pasar a
 * `false` lo libera. El estado de servidor es `idle`, así que hidratar no cambia el HTML.
 */
export function useWakeLock(enabled: boolean): WakeLockStatus {
  const [lock] = useState(() =>
    createWakeLock(
      typeof navigator === "undefined" ? undefined : navigator,
      typeof document === "undefined" ? undefined : document,
    ),
  );
  const status = useSyncExternalStore(lock.subscribe, lock.getStatus, serverStatus);

  useEffect(() => {
    if (!enabled) return;
    lock.start();
    return () => lock.stop();
  }, [enabled, lock]);

  return status;
}
