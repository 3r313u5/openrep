"use client";

import { useCallback, useState, useSyncExternalStore } from "react";

/**
 * Reloj propio de cada componente que lo usa: devuelve `Date.now()` y se actualiza cada `tickMs`
 * (o solo al volver a ver la pestaña, si es `null`).
 *
 * El latido vive aquí, dentro del componente que lo pide, y no en `Workspace`: así el mapa y el
 * resto de la página **no se vuelven a pintar cada segundo** (contrato §2.8). Cada instancia
 * tiene su propio almacén y su intervalo solo corre mientras está montada y `tickMs` no es `null`.
 *
 * El estado de servidor es fijo (0): quien lo usa solo pinta datos que existen tras hidratar.
 */

interface ClockStore {
  read(): number;
  refresh(): void;
  listen(listener: () => void): () => void;
}

function createClockStore(): ClockStore {
  let value: number | null = null;
  const listeners = new Set<() => void>();
  return {
    // Se fija al leer por primera vez: un componente que se monta ya con un descanso en marcha
    // no pinta un instante cero ni un fotograma de «terminado hace 20 000 días».
    read() {
      if (value === null) value = Date.now();
      return value;
    },
    refresh() {
      value = Date.now();
      for (const listener of [...listeners]) listener();
    },
    listen(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const serverSnapshot = () => 0;

export function useClock(tickMs: number | null): number {
  const [store] = useState(createClockStore);

  const subscribe = useCallback(
    (onChange: () => void) => {
      const stopListening = store.listen(onChange);
      // Al suscribirse se refresca: el valor leído al pintar puede tener unos milisegundos.
      store.refresh();
      const timer = tickMs === null ? null : setInterval(store.refresh, tickMs);
      // Al volver de segundo plano los temporizadores van estrangulados: se actualiza al instante.
      const onVisible = () => {
        if (document.visibilityState === "visible") store.refresh();
      };
      document.addEventListener("visibilitychange", onVisible);
      return () => {
        if (timer !== null) clearInterval(timer);
        document.removeEventListener("visibilitychange", onVisible);
        stopListening();
      };
    },
    [store, tickMs],
  );

  return useSyncExternalStore(subscribe, store.read, serverSnapshot);
}
