import { draftKey } from "../live-draft.ts";
import type { SessionClosure } from "../method/contracts.ts";
import {
  addPosition, adjustPosition, answerRir, closeSession, extendRest, finishRest, nextAction, postponePosition,
  proposePosition, registerSet, reviewClosure, setPositionState, startOccurrence, startSession, substitutePosition, undoSet,
} from "../method/session.ts";
import { validInstant } from "../method/validation.ts";
import { requireCalendar } from "./schedule.ts";
import { ensure, type Reservation, type RowsForOwner } from "./storage.ts";
import type { Access, ActiveSession, Close, Edit, Selection, Start } from "./types.ts";

function select(active: ActiveSession, selection: Selection | null) {
  if (selection) {
    ensure(active.draft.positions.some(p => p.positionId === selection.positionId));
    const { start, end } = selection;
    if (start !== undefined || end !== undefined) {
      ensure(start !== undefined && end !== undefined && Number.isSafeInteger(start) &&
        Number.isSafeInteger(end) && start >= 0 && end >= start);
    }
  }
  active.selection = selection;
}

export async function activeSession(rows: RowsForOwner): Promise<ActiveSession | null> {
  const active = await rows.get("active");
  if (active === undefined) return null;
  ensure(active && Number.isSafeInteger(active.rev) && active.rev > 0, "blocked");
  const { start, positions, rest } = active.draft;
  ensure(validInstant(start.startedAt) && Array.isArray(positions) && (!rest ||
    (validInstant(rest.endsAt) && positions.some(p => p.positionId === rest.afterPositionId && p.done))), "blocked");
  active.openRestAfter ??= null;
  ensure(active.openRestAfter === null || (!rest && positions.some(p =>
    p.positionId === active.openRestAfter && p.done && p.target?.restSec == null)), "blocked");
  select(active, active.selection);
  const own = (r?: Reservation) => r?.sessionId === start.sessionId && r.phase === "active" && r.opId === null;
  ensure(own(await rows.get("session", start.sessionId)), "blocked");
  if (start.occurrenceId) ensure(own(await rows.get("occurrence", start.occurrenceId)), "blocked");
  return active;
}

async function match(rows: RowsForOwner, expected: ActiveSession) {
  const active = await activeSession(rows);
  ensure(active && active.draft.start.sessionId === expected.draft.start.sessionId && active.rev === expected.rev,
    "conflict", "revision_conflict");
  return active;
}

export async function reserve(rows: RowsForOwner, start: SessionClosure["start"], phase: Reservation["phase"],
  opId: string | null) {
  const hold = { sessionId: start.sessionId, occurrenceId: start.occurrenceId, opId, phase };
  await rows.put("session", hold, start.sessionId);
  if (start.occurrenceId) {
    await rows.put("occurrence", hold, start.occurrenceId);
    await rows.invalidateAgenda();
  }
}

export async function persist(rows: RowsForOwner, active: ActiveSession) {
  const rev = (await rows.get("counter", "active") ?? 0) + 1;
  ensure(Number.isSafeInteger(rev) && rev > active.rev, "blocked");
  const next = { ...active, rev };
  await rows.put("counter", rev, "active");
  await rows.put("active", next);
  return next;
}

export async function checkPrevious(rows: RowsForOwner, access: Access) {
  const marker = await rows.get("previous");
  if (!marker) return ensure(!access.legacyBlocked(), "blocked");
  ensure(marker.phase === "adopted" &&
    access.previous?.()?.getItem(draftKey(access.owner)) === marker.raw, "blocked");
}

export async function beginSession(rows: RowsForOwner, access: Access, input: Start, now: string) {
  await checkPrevious(rows, access);
  ensure(!await activeSession(rows), "conflict", "session_conflict");
  const { plan, occurrence } = input;
  if (plan) {
    ensure(occurrence && occurrence.plan.planId === plan.plan.planId && occurrence.plan.version === plan.plan.version &&
      occurrence.occurrenceId && occurrence.dayId);
    ensure(!await rows.get("occurrence", occurrence.occurrenceId), "conflict", "occurrence_conflict");
    const accepted = await rows.get("current");
    const floor = await rows.get("floor", "/plans/current");
    requireCalendar(accepted);
    ensure(accepted.data && JSON.stringify(accepted.data) === JSON.stringify(plan) &&
      (!floor || accepted.rev === floor.rev) &&
      accepted.occurrences.some(o => o.occurrenceId === occurrence.occurrenceId &&
        o.dayId === occurrence.dayId && o.date === occurrence.date &&
        o.plan.planId === plan.plan.planId && o.plan.version === plan.plan.version), "conflict", "revision_conflict");
    ensure(accepted.agenda?.states.find(s => s.occurrenceId === occurrence.occurrenceId)?.status === "available" &&
      !await rows.get("consumed", occurrence.occurrenceId), "conflict", "occurrence_conflict");
  } else ensure(!occurrence);
  const sessionId = crypto.randomUUID();
  ensure(!await rows.get("session", sessionId) && !await rows.get("facts", sessionId), "conflict", "session_conflict");
  const start = { sessionId, startedAt: now, startZone: access.zone };
  const draft = plan ? startOccurrence(occurrence, plan, start) : startSession(start);
  const first = draft.positions[0];
  await reserve(rows, draft.start, "active", null);
  return persist(rows, { rev: 0, draft, selection: first ? { positionId: first.positionId } : null, openRestAfter: null });
}

/** Composición en memoria. Solo la serie corregida pasa al borrador que se persiste. */
export function correctActiveSet(draft: ActiveSession["draft"], action: Extract<Edit, { type: "correct" }>) {
  const { id, adjustment, rirVisible } = action;
  const prior = draft.positions.find(p => p.positionId === id);
  ensure(prior?.done && prior.done.source === "tap" && adjustment && Object.keys(adjustment).length);
  const undone = undoSet(draft, id);
  const original = undone.positions.find(p => p.positionId === id)?.adjustment;
  const keepRir = !Object.hasOwn(adjustment, "rir");
  const edited = adjustPosition(undone, id, { ...original, ...adjustment });
  const registered = registerSet(edited, id, prior.done.completedAt, rirVisible || keepRir);
  const done = registered.positions.find(p => p.positionId === id)?.done;
  ensure(done);
  const corrected = { ...prior, done: { ...done, rev: prior.done.rev, v1Index: prior.done.v1Index,
    rirSource: keepRir ? prior.done.rirSource : done.rirSource } };
  return { ...draft, positions: draft.positions.map(p => p === prior ? corrected : p) };
}

/** La vista entrega la revisión que mostró. La transición parte siempre de la copia transaccional. */
export async function changeSession(rows: RowsForOwner, expected: ActiveSession, action: Edit, now: string) {
  const active = await match(rows, expected);
  const { draft } = active;
  switch (action.type) {
    case "select": select(active, action.selection); break;
    case "add":
      active.draft = addPosition(draft, action.slot);
      select(active, { positionId: action.slot.slotId });
      break;
    case "adjust":
      active.draft = adjustPosition(draft, action.id, action.adjustment);
      if (action.selection) ensure(action.selection.positionId === action.id);
      select(active, action.selection ?? { positionId: action.id });
      break;
    case "state": active.draft = setPositionState(draft, action.id, action.state); break;
    case "postpone": active.draft = postponePosition(draft, action.id); break;
    case "substitute": active.draft = substitutePosition(draft, action.id, action.replacement); break;
    case "propose": active.draft = proposePosition(draft, action.id, action.proposal); break;
    case "register": {
      active.draft = registerSet(draft, action.id, now, action.rirVisible);
      active.openRestAfter = active.draft.rest ? null : action.id;
      const next = nextAction(active.draft, action.id);
      select(active, { positionId: next.action === "register" ? next.positionId : action.id });
      break;
    }
    case "correct": active.draft = correctActiveSet(draft, action); break;
    case "undo":
      active.draft = undoSet(draft, action.id);
      if (active.openRestAfter === action.id) active.openRestAfter = null;
      select(active, { positionId: action.id });
      break;
    case "answer": active.draft = answerRir(draft, action.id, action.perceived); break;
    case "extendRest": active.draft = extendRest(draft, now); break;
    case "finishRest":
      active.draft = finishRest(draft);
      active.openRestAfter = null;
      break;
    default: throw new RangeError();
  }
  return persist(rows, active);
}

export async function discardSession(rows: RowsForOwner, expected: ActiveSession) {
  const { draft: { start } } = await match(rows, expected);
  await rows.remove("session", start.sessionId);
  if (start.occurrenceId) {
    await rows.remove("occurrence", start.occurrenceId);
    await rows.invalidateAgenda();
  }
  await rows.remove("active");
}

export function freeze(reviewed: ActiveSession, options: Close, closedAt: string) {
  const { pending } = reviewClosure(reviewed.draft);
  for (const id of options.confirm ?? []) {
    ensure(pending.some(p => p.positionId === id) && !options.excludeEdits?.includes(id));
  }
  return closeSession(reviewed.draft, { ...options, closedAt });
}

/** Se calcula el cierre fuera de la transacción para poder obtener la huella de sus bytes.
 * Ningún dato de esa preparación se acepta si cambió el contenido que se revisó. */
export async function separate(rows: RowsForOwner, reviewed: ActiveSession, opId: string) {
  const saved = await match(rows, reviewed);
  ensure(JSON.stringify(saved.draft) === JSON.stringify(reviewed.draft), "conflict", "revision_conflict");
  ensure(!await rows.get("operation", opId), "conflict", "operation_conflict");
  ensure(!await rows.get("facts", saved.draft.start.sessionId), "conflict", "session_conflict");
  await reserve(rows, saved.draft.start, "pending", opId);
  await rows.remove("active");
  return saved;
}

export async function reopenSession(rows: RowsForOwner, access: Access, opId: string, original: ActiveSession) {
  await checkPrevious(rows, access);
  ensure(!await activeSession(rows), "conflict", "session_conflict");
  const { start } = original.draft;
  const owns = (hold?: Reservation) => hold?.sessionId === start.sessionId && hold.phase === "pending" && hold.opId === opId;
  ensure(owns(await rows.get("session", start.sessionId)), "conflict", "session_conflict");
  if (start.occurrenceId) ensure(owns(await rows.get("occurrence", start.occurrenceId)), "conflict", "occurrence_conflict");
  await reserve(rows, start, "active", null);
  return persist(rows, original);
}
