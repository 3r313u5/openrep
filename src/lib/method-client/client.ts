import { activeSession, beginSession, changeSession, discardSession, freeze } from "./active.ts";
import { closeLocal, DEFAULT_PREFERENCES, guestRecords, type Run } from "./guest.ts";
import { effectiveSession } from "../method/history.ts";
import { attempt, ensure, transaction } from "./storage.ts";
import type { Access, MethodClient, MethodState, Operation, Task } from "./types.ts";

const SIGNAL = "openrep.method.changed";
const INITIAL: MethodState = {
  status: "loading", guest: false, readable: false, writable: false,
  active: null, pending: [], summaries: [], preferences: DEFAULT_PREFERENCES,
};

/** Una instancia por visita verificada. Suscribirse abre la lectura, nunca un envío. */
export function createMethodClient(access: Access): MethodClient {
  const guest = access.owner === "local";
  const now = () => new Date().toISOString();
  const listeners = new Set<() => void>();
  let snapshot = INITIAL;
  let sequence = 0;
  let channel: BroadcastChannel | undefined;

  const read: Run = work => attempt(access, () => transaction(access, "readonly", work));
  async function refresh(): Task<void> {
    const turn = ++sequence;
    const result = await read(async rows => {
      const active = await activeSession(rows);
      const preferences = await rows.get("preferences") ?? DEFAULT_PREFERENCES;
      const pending: Operation[] = [];
      const summaries: Operation[] = [];
      for (const { view } of await rows.all("operation")) {
        if (view.state === "local") {
          const facts = await rows.get("facts", view.resourceId);
          if (facts) {
            const current = effectiveSession(facts);
            if (current.state === "completed") summaries.push({ ...view, current });
          }
        } else if (view.state === "confirmed") {
          if (view.current?.state === "completed") summaries.push(view);
        } else pending.push(view);
      }
      return { active, pending, summaries, preferences };
    });
    if (turn !== sequence || !access.current()) return { ok: false, reason: "stale" };
    snapshot = result.ok
      ? { ...result.value, status: "ready", guest, readable: guest, writable: guest }
      : { ...snapshot, status: "blocked", guest, readable: false, writable: false, failure: result };
    for (const listener of listeners) listener();
    return result.ok ? { ok: true, value: undefined } : result;
  }

  function notify() {
    try { channel?.postMessage("changed"); } catch { /* Se relee también al volver. */ }
    if (!channel) {
      try { localStorage.setItem(SIGNAL, crypto.randomUUID()); } catch { /* Sin datos en la señal. */ }
    }
  }

  const write: Run = work => attempt(access, async () => {
    ensure(snapshot.writable, "blocked");
    const value = await transaction(access, "readwrite", async rows => {
      const result = await work(rows);
      await rows.put("counter", (await rows.get("counter", "records") ?? 0) + 1, "records");
      return result;
    });
    notify();
    await refresh();
    return value;
  });
  const records = guest ? guestRecords(read, write, now) : null;

  function invalidate() {
    if (access.current()) void refresh();
  }
  function storage(event: StorageEvent) {
    if (event.key === SIGNAL || event.key === null) invalidate();
  }
  function subscribe(listener: () => void) {
    listeners.add(listener);
    if (listeners.size === 1) {
      try {
        channel = new BroadcastChannel(SIGNAL);
        channel.onmessage = invalidate;
      } catch { /* Se puede usar la señal de storage. */ }
      window.addEventListener("storage", storage);
      window.addEventListener("pageshow", invalidate);
      document.addEventListener("visibilitychange", invalidate);
      invalidate();
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size) return;
      ++sequence;
      channel?.close();
      channel = undefined;
      window.removeEventListener("storage", storage);
      window.removeEventListener("pageshow", invalidate);
      document.removeEventListener("visibilitychange", invalidate);
    };
  }

  return {
    subscribe, refresh, current: access.current,
    getSnapshot: () => access.current() ? snapshot : INITIAL,
    getServerSnapshot: () => INITIAL,
    get records() { return access.current() && snapshot.readable ? records : null; },
    operations: null,
    preferences: value => write(async rows => {
      ensure([value.achievements, value.challenges, value.practice].every(v => typeof v === "boolean"));
      await rows.put("preferences", value);
    }),
    dismissSummary: ({ opId, rev }) => write(async rows => {
      const item = await rows.get("operation", opId);
      ensure(item?.view.rev === rev && item.view.state === "local", "conflict", "revision_conflict");
      await rows.remove("operation", opId);
    }),
    session: {
      start: (input = {}) => write(rows => beginSession(rows, access, input, now())),
      edit: (active, action) => write(rows => changeSession(rows, active, action, now())),
      discard: active => write(rows => discardSession(rows, active)),
      close: (active, options) => {
        const reviewed = structuredClone(active);
        const choice = structuredClone(options);
        return write(rows => {
          ensure(guest, "blocked");
          return closeLocal(rows, reviewed, freeze(reviewed, choice, now()));
        });
      },
    },
  };
}
