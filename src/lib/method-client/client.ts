import { draftKey } from "../live-draft.ts";
import { activeSession, beginSession, changeSession, checkPrevious, discardSession, freeze } from "./active.ts";
import { adopt } from "./adoption.ts";
import { methodImports } from "./imports.ts";
import { account } from "./account.ts";
import { closeLocal, DEFAULT_PREFERENCES, guestRecords, type Run } from "./guest.ts";
import { effectiveSession } from "../method/history.ts";
import { attempt, ensure, transaction } from "./storage.ts";
import type { Access, MethodClient, MethodState, Operation, Task } from "./types.ts";

const SIGNAL = "openrep.method.changed";
const INITIAL: MethodState = {
  status: "loading", agendaRevision: 0, activityRevision: 0, guest: false, readable: false, writable: false,
  active: null, pending: [], summaries: [], preferences: DEFAULT_PREFERENCES,
};

/** Una instancia por visita verificada. Suscribirse abre la lectura, nunca un envío. */
export function createMethodClient(access: Access): MethodClient {
  const guest = access.owner === "local";
  const now = () => new Date().toISOString();
  const listeners = new Set<() => void>();
  const awarded = new Set<string>();
  let snapshot = INITIAL;
  let checking: Task<void> | undefined;
  let accessFailure: MethodState["failure"];
  let sequence = 0;
  let channel: BroadcastChannel | undefined;

  const read: Run = work => attempt(access, () => transaction(access, "readonly", work));
  const remote = guest ? null : account(access, async () => {
    if (!access.current()) return;
    notify();
    await reload();
  }, id => awarded.add(id));

  async function verify(): Task<void> {
    if (remote) {
      const caps = await attempt(access, remote.port.capabilities);
      if (!caps.ok && caps.reason === "stale") return caps;
      accessFailure = caps.ok ? undefined : caps;
    }
    const result = await reload();
    return accessFailure ?? result;
  }
  function refresh(): Task<void> {
    // Suscripción, pageshow y visibilidad pueden coincidir en la primera lectura.
    return checking ??= verify().finally(() => { checking = undefined; });
  }
  async function reload(): Task<void> {
    const turn = ++sequence;
    const result = await read(async rows => {
      const active = await activeSession(rows);
      const marker = await rows.get("previous");
      const previous = marker && (access.previous?.()?.getItem(draftKey(access.owner)) === marker.raw
        ? marker.phase : "changed" as const);
      const agendaRevision = await rows.get("counter", "agenda") ?? 0;
      const activityRevision = await rows.get("counter", "activity") ?? 0;
      const preferences = await rows.get("preferences") ?? DEFAULT_PREFERENCES;
      const pending: Operation[] = [];
      const summaries: Operation[] = [];
      for (const { view: stored, dismissed, envelope } of await rows.all("operation")) {
        if (dismissed) continue;
        const view = remote ? remote.present(stored) : stored;
        if (view.state === "local") {
          const facts = await rows.get("facts", view.resourceId);
          if (facts) {
            const current = effectiveSession(facts);
            if (current.state === "completed") summaries.push({ ...view, current });
          }
        } else if (view.state === "confirmed") {
          if (view.current?.state === "completed") summaries.push(view);
        } else pending.push(envelope?.command.source ? { ...view, imported: true } : view);
      }
      return { active, previous, agendaRevision, activityRevision, pending, summaries: summaries.map(summary => ({ ...summary,
        inviteRir: awarded.has(summary.opId) && preferences.challenges && preferences.achievements && !preferences.practice,
      })), preferences };
    });
    if (turn !== sequence || !access.current()) return { ok: false, reason: "stale" };
    if (result.ok && (!result.value.preferences.achievements || !result.value.preferences.challenges ||
      result.value.preferences.practice)) awarded.clear();
    // Una señal o la consulta del permiso de reintento no reparan por sí solas el acceso.
    if (remote && !remote.port.readable() && !remote.port.legacy()) {
      accessFailure ??= { ok: false, reason: "uncertain" };
    }
    snapshot = result.ok
      ? { ...result.value, status: "ready", guest, readable: guest || !!remote?.port.readable(),
        writable: guest || !!remote?.port.scope(), failure: accessFailure }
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
    await reload();
    return value;
  });
  const records = remote ? remote.records : guestRecords(read, write, now, access.zone);
  const imports = remote ? methodImports(access, remote) : null;

  function invalidate() {
    if (access.current() && snapshot.status !== "loading") void reload();
  }
  function wake() {
    if (access.current() && !accessFailure && document.visibilityState === "visible") void refresh();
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
      window.addEventListener("pageshow", wake);
      document.addEventListener("visibilitychange", wake);
      void refresh();
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size) return;
      if (!checking) ++sequence;
      channel?.close();
      channel = undefined;
      window.removeEventListener("storage", storage);
      window.removeEventListener("pageshow", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }

  return {
    subscribe, refresh, current: access.current,
    adoptPrevious: () => attempt(access, async () => {
      ensure(snapshot.writable, "blocked");
      const phase = await adopt(access);
      notify();
      await reload();
      return phase;
    }),
    getSnapshot: () => access.current() ? snapshot : INITIAL,
    getServerSnapshot: () => INITIAL,
    get records() { return access.current() && snapshot.readable ? records : null; },
    get operations() { return access.current() && snapshot.readable ? remote?.operations ?? null : null; },
    get imports() { return access.current() && snapshot.writable ? imports : null; },
    preferences: value => write(async rows => {
      ensure([value.achievements, value.challenges, value.practice].every(v => typeof v === "boolean"));
      await rows.put("preferences", value);
    }),
    dismissSummary: ({ opId, rev }) => attempt(access, async () => {
      await transaction(access, "readwrite", async rows => {
        const item = await rows.get("operation", opId);
        ensure(item?.view.rev === rev && (item.view.state === "local" || item.view.state === "confirmed"),
          "conflict", "revision_conflict");
        await rows.remove("operation", opId);
      });
      awarded.delete(opId);
      notify();
      await reload();
    }),
    session: {
      start: async (input = {}) => {
        const requested = structuredClone(input);
        const startedAt = now();
        if (requested.plan && remote) {
          const verified = await records.currentPlan();
          if (!verified.ok) return verified;
        }
        return write(rows => beginSession(rows, access, requested, startedAt));
      },
      edit: (active, action) => {
        const expected = structuredClone(active);
        const edit = structuredClone(action);
        const editedAt = now();
        return write(async rows => {
          await checkPrevious(rows, access);
          return changeSession(rows, expected, edit, editedAt);
        });
      },
      discard: active => {
        const expected = structuredClone(active);
        return write(async rows => {
          await checkPrevious(rows, access);
          return discardSession(rows, expected);
        });
      },
      close: async (active, options) => {
        if (remote) return remote.close(active, options);
        const reviewed = structuredClone(active);
        const choice = structuredClone(options);
        const result = await write(async rows => {
          await checkPrevious(rows, access);
          return closeLocal(rows, reviewed, freeze(reviewed, choice, now()));
        });
        if (result.ok && result.value.inviteRir) {
          awarded.add(result.value.opId);
          await reload();
        }
        return result;
      },
    },
  };
}
