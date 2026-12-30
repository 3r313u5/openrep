import type { SessionPointer, SessionRead } from "../method/contracts.ts";
import { ensure, type RowsForOwner } from "./storage.ts";
import { object, sessionKey } from "./transport.ts";

/** Dos respuestas JSON validadas. El orden de campos no altera una serie, el de posiciones sí. */
export function sameContent(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => sameContent(v, b[i]));
  return object(a) && object(b) && Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(k => Object.hasOwn(b, k) && sameContent(a[k], b[k]));
}

/** Una baja es terminal para esa identidad. Un acuse solo establece un mínimo. */
export async function floor(rows: RowsForOwner, key: string, rev: number, deleted = false) {
  const prior = await rows.get("floor", key);
  const known = { rev: Math.max(rev, prior?.rev ?? 0), deleted: deleted || !!prior?.deleted };
  if (!prior || known.rev !== prior.rev || known.deleted !== prior.deleted) {
    await rows.put("floor", known, key);
    // Descubrir una fila al paginar en otra pestaña no cambia el corte del servidor.
    if (prior || (deleted && !key.startsWith("/sessions/")))
      await rows.put("counter", (await rows.get("counter", "cut") ?? 0) + 1, "cut");
  }
  return known;
}

export async function observeSession(rows: RowsForOwner, p: SessionPointer | SessionRead, continuation = false,
  corroboration?: SessionRead) {
  const id = p.sessionId;
  const key = sessionKey(id);
  const minimum = await rows.get("floor", key);
  if (minimum && (p.rev < minimum.rev || (minimum.deleted && p.state !== "voided"))) return false;
  const known = await floor(rows, key, p.rev, p.state === "voided");
  const prior = await rows.get("pointer", id);
  // Un puntero sin cuerpo acredita el mínimo y la baja, pero no aporta series efectivas.
  const state = "data" in p || known.deleted ? p.state :
    prior?.rev === p.rev ? prior.state : "incomplete";
  const sameRev = prior?.rev === p.rev;
  if (sameRev && prior.state === state) return true;
  // El primer incomplete puede resolverse normalmente. Después de una contradicción
  // ni la última respuesta ni un puntero sin cuerpo bastan para devolver las cifras.
  if (sameRev && prior.disputed && state === "completed" && !sameContent(p, corroboration))
    return "disputed";
  const disputed = sameRev && prior.state === "completed" && state === "incomplete";
  await rows.put("pointer", { sessionId: id, rev: p.rev, state,
    ...(sameRev && { sequence: (prior.sequence ?? 0) + 1 }), ...(disputed && { disputed: true }) }, id);
  // La consulta de otra pestaña puede completar antes el mismo acuse. Guardar el
  // detalle solo en esa orden, sin convertir un puntero en prueba del contenido.
  const inflight = await rows.get("inflight", key);
  if (inflight) {
    const item = await rows.get("operation", inflight);
    if (item?.view.state === "acknowledged" && item.view.resourceId === id &&
        item.receipt?.opId === inflight && item.receipt.appliedRev <= p.rev) {
      const observed = "data" in p && state !== "incomplete" ? p : undefined;
      if (observed || item.observed) await rows.put("operation", { ...item, observed }, inflight);
    }
  }
  // Las filas antes desconocidas de la página siguiente pertenecen al mismo corte.
  // Sí importa una revisión nueva de una fila conocida, incluso si ya no hay resumen.
  if (prior || (state !== "incomplete" && (!continuation || minimum))) {
    await rows.invalidateActivity();
    if (prior?.rev === p.rev && !known.deleted)
      await rows.put("counter", (await rows.get("counter", "cut") ?? 0) + 1, "cut");
  }
  const hold = await rows.get("session", id);
  const linked = await rows.get("sessionOccurrence", id);
  const item = hold?.opId ? await rows.get("operation", hold.opId) : undefined;
  // En una colisión de sesión la reserva es del intento local. Solo el detalle de
  // cuenta o un vínculo ya comprobado identifica la cita de la sesión ganadora.
  const confirmed = hold && (hold.phase === "completed" || hold.phase === "voided" || item?.receipt);
  const occurrenceId = linked !== undefined ? linked :
    "data" in p && p.data ? p.data.closure.start.occurrenceId :
    confirmed ? hold.occurrenceId ?? null : undefined;
  if (occurrenceId !== undefined && linked === undefined) await rows.put("sessionOccurrence", occurrenceId, id);
  if (occurrenceId) {
    const seen = await rows.get("consumed", occurrenceId);
    const status = disputed ? "disputed" : state;
    if (seen !== "voided" && seen !== status) {
      await rows.put("consumed", status, occurrenceId);
      if (!continuation || prior || minimum ||
        (await rows.get("current"))?.occurrences.some(o => o.occurrenceId === occurrenceId))
        await rows.invalidateAgenda();
    }
  } else if (occurrenceId === undefined && state === "voided" && prior?.state !== state && (prior || !continuation)) {
    // Una baja leída sin cuerpo puede pertenecer a una cita de otro navegador.
    await rows.invalidateAgenda();
  }
  if (hold?.phase === "completed" && known.deleted) {
    const updated = { ...hold, phase: "voided" } as const;
    await rows.put("session", updated, id);
    if (occurrenceId && (await rows.get("occurrence", occurrenceId))?.sessionId === id)
      await rows.put("occurrence", updated, occurrenceId);
  }
  if (hold?.opId && item?.view.state === "confirmed") {
    const current = "data" in p && p.rev === known.rev && (p.state === "voided" || !known.deleted)
      ? p : undefined;
    if (current || known.deleted || (item.view.current?.rev ?? 0) < known.rev) {
      const view = { ...item.view, current };
      await rows.put("operation", { ...item, view }, hold.opId);
    }
  }
  return true;
}

export async function observedDocument(rows: RowsForOwner, key: string, rev: number, deleted: boolean) {
  const known = await floor(rows, key, rev, deleted);
  ensure(rev >= known.rev && (!known.deleted || deleted), "stale");
  if (deleted && (key.startsWith("/measures/") || key.startsWith("/references/"))) {
    const measure = key.startsWith("/measures/");
    const id = decodeURIComponent(key.split("/")[2]);
    const stored = await rows.get(measure ? "measure" : "reference", id);
    if (stored?.deleted && stored.rev === rev) return;
    await rows.put(measure ? "measure" : "reference", { rev, data: null, deleted: true }, id);
    // Quitar los valores borrados. La orden DELETE solo lleva data:null y aún puede esperar su acuse.
    const inflight = await rows.get("inflight", key);
    for (const { view } of await rows.all("operation")) {
      if (view.resourceId === id && view.kind.endsWith(measure ? "/measures/{id}" : "/references/{id}")) {
        if (view.kind.startsWith("DELETE ")) continue;
        await rows.remove("operation", view.opId);
        if (inflight === view.opId) await rows.remove("inflight", key);
      }
    }
    rows.invalidated = true;
  }
}
