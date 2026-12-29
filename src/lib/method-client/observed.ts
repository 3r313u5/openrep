import type { SessionPointer, SessionRead } from "../method/contracts.ts";
import { ensure, type RowsForOwner } from "./storage.ts";
import { sessionKey } from "./transport.ts";

/** Una baja es terminal para esa identidad. Un acuse solo establece un mínimo. */
export async function floor(rows: RowsForOwner, key: string, rev: number, deleted = false) {
  const prior = await rows.get("floor", key);
  const known = { rev: Math.max(rev, prior?.rev ?? 0), deleted: deleted || !!prior?.deleted };
  if (!prior || known.rev !== prior.rev || known.deleted !== prior.deleted) {
    await rows.put("floor", known, key);
    // Descubrir una fila al paginar en otra pestaña no cambia el corte del servidor.
    if (prior || deleted) await rows.put("counter", (await rows.get("counter", "cut") ?? 0) + 1, "cut");
  }
  return known;
}

export async function observeSession(rows: RowsForOwner, p: SessionPointer | SessionRead) {
  const id = p.sessionId;
  const known = await floor(rows, sessionKey(id), p.rev, p.state === "voided");
  const prior = await rows.get("pointer", id);
  const state = known.deleted ? "voided" : p.rev < known.rev ? prior?.state ?? "incomplete" : p.state;
  await rows.put("pointer", { sessionId: id, rev: known.rev, state }, id);
  const hold = await rows.get("session", id);
  const occurrenceId = hold?.occurrenceId ?? await rows.get("sessionOccurrence", id) ??
    ("data" in p ? p.data?.closure.start.occurrenceId : null);
  if (occurrenceId) {
    const seen = await rows.get("consumed", occurrenceId);
    if (seen !== "voided" && seen !== state) {
      await rows.put("consumed", state, occurrenceId);
      await rows.invalidateAgenda();
    }
    await rows.put("sessionOccurrence", occurrenceId, id);
  } else if (state === "voided" && prior?.state !== state) {
    // Una baja leída sin cuerpo puede pertenecer a una cita de otro navegador.
    await rows.invalidateAgenda();
  }
  if (hold?.phase === "completed" && known.deleted) {
    const updated = { ...hold, phase: "voided" } as const;
    await rows.put("session", updated, id);
    if (occurrenceId && (await rows.get("occurrence", occurrenceId))?.sessionId === id)
      await rows.put("occurrence", updated, occurrenceId);
  }
  if (hold?.opId) {
    const item = await rows.get("operation", hold.opId);
    if (item?.view.state === "confirmed") {
      const current = "data" in p && p.rev === known.rev && (p.state === "voided" || !known.deleted)
        ? p : undefined;
      if (current || known.deleted || (item.view.current?.rev ?? 0) < known.rev) {
        const view = { ...item.view, current };
        await rows.put("operation", { ...item, view }, hold.opId);
      }
    }
  }
  return p.rev >= known.rev && (p.state === "voided" || !known.deleted);
}

export async function observedDocument(rows: RowsForOwner, key: string, rev: number, deleted: boolean) {
  const known = await floor(rows, key, rev, deleted);
  ensure(rev >= known.rev && (!known.deleted || deleted), "stale");
  if (deleted && (key.startsWith("/measures/") || key.startsWith("/references/"))) {
    const measure = key.startsWith("/measures/");
    const id = decodeURIComponent(key.split("/")[2]);
    await rows.put(measure ? "measure" : "reference", { rev, data: null, deleted: true }, id);
    for (const { view } of await rows.all("operation")) {
      if (view.resourceId === id && view.kind.endsWith(measure ? "/measures/{id}" : "/references/{id}")) {
        await rows.remove("operation", view.opId);
      }
    }
    await rows.remove("inflight", key);
  }
}
