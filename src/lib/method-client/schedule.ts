import type { CurrentPlanRead, Occurrence, OccurrenceState, PlanAgenda, PlanVersion } from "../method/contracts.ts";
import { materializeAgenda } from "../method/agenda.ts";
import { prepareOccurrence } from "../method/session.ts";
import { RULES } from "../method/rules.ts";
import { habitDateAt, validateCurrentPlanRead } from "../method/validation.ts";
import { sameContent } from "./observed.ts";
import { ensure, type RowsForOwner } from "./storage.ts";
import type { CurrentPlan, LocalReservation } from "./types.ts";

/** Dominio valida los cruces por ID. El almacén también exige todos los ciclos por día. */
export function requireCalendar(doc: unknown): asserts doc is CurrentPlanRead {
  ensure(validateCurrentPlanRead(doc), "blocked");
  if (doc.data) for (const day of doc.data.days) {
    ensure(doc.occurrences.filter(o => o.dayId === day.dayId).length === RULES["review.blockWeeks"].value, "blocked");
  }
}

/** Dos GET concurrentes del mismo corte pueden enumerar citas y estados en distinto orden. */
export function sameCalendar(previous: CurrentPlanRead | undefined, body: unknown) {
  if (!previous || !validateCurrentPlanRead(body) || previous.rev !== body.rev ||
      !sameContent(previous.data, body.data) || previous.agenda?.anchorDate !== body.agenda?.anchorDate ||
      previous.occurrences.length !== body.occurrences.length) return false;
  return previous.occurrences.every(o => body.occurrences.some(n => sameContent(o, n))) &&
    (previous.agenda?.states.every(s => body.agenda?.states.some(n => sameContent(s, n))) ?? !body.agenda);
}

/** Solo invitado. El ancla y el bloque se eligen al aceptar, nunca al consultar ni al iniciar. */
export async function activate(rows: RowsForOwner, value: PlanVersion, currentRev: number, zone?: string, renew = false) {
  const { planId, version } = value.plan;
  const id = JSON.stringify([planId, version]);
  ensure(!await rows.get("version", id), "conflict", "revision_conflict");
  const prior = await rows.get("calendar", planId);
  ensure(version === 1 ? !prior && !renew : !!prior?.blockId, "conflict", "revision_conflict");
  const anchorDate = prior && !renew ? prior.anchorDate : habitDateAt(value.acceptedAt, zone);
  ensure(anchorDate);
  const calendar = prior && !renew ? prior : { anchorDate, blockId: crypto.randomUUID(), entries: [] };
  const occurrences: Occurrence[] = [];
  for (const { dayId, cycle, date } of materializeAgenda(anchorDate, value)) {
    const known = calendar.entries.find(c => c.dayId === dayId && c.cycle === cycle);
    const occurrenceId = known?.occurrenceId ?? crypto.randomUUID();
    if (!known) {
      ensure(!await rows.get("occurrence", occurrenceId) &&
        !calendar.entries.some(c => c.occurrenceId === occurrenceId), "conflict", "occurrence_conflict");
      calendar.entries.push({ dayId, cycle, occurrenceId });
    }
    occurrences.push(prepareOccurrence(occurrenceId, value, dayId, date));
  }
  if (prior && renew) await rows.put("pastCalendar", prior, JSON.stringify([planId, prior.blockId]));
  await rows.put("version", { rev: 1, data: value }, id);
  await rows.put("calendar", calendar, planId);
  const states: PlanAgenda["states"] = occurrences.map(({ occurrenceId }) => ({ occurrenceId, status: "available" }));
  const doc = { rev: currentRev + 1, data: value, occurrences, agenda: { anchorDate, states } };
  requireCalendar(doc);
  await rows.put("current", doc);
  await rows.invalidateAgenda();
}

/** Superponer la copia local sin modificar la lectura del servidor. */
export async function withReservations(rows: RowsForOwner, doc: CurrentPlanRead): Promise<CurrentPlan> {
  const reservations: LocalReservation[] = [];
  if (!doc.data) return { rev: 0, data: null, occurrences: [], agenda: null, reservations };
  const states: OccurrenceState[] = [];
  for (const entry of doc.agenda.states) {
    const { occurrenceId } = entry;
    const hold = await rows.get("occurrence", occurrenceId);
    let status = entry.status;
    if (hold?.phase === "voided") status = "voided";
    else if (hold?.phase === "completed" && status === "available") status = "completed";
    else if (hold?.phase === "active") reservations.push({ occurrenceId, phase: "active" });
    else if (hold?.phase === "pending") {
      const item = hold.opId && await rows.get("operation", hold.opId);
      ensure(item && item.view.frozen?.start.occurrenceId === occurrenceId, "blocked");
      reservations.push({ occurrenceId, phase: item.view.state === "conflict" ? "conflict" : "pending" });
    }
    states.push({ occurrenceId, status });
  }
  return { rev: doc.rev, data: doc.data, occurrences: doc.occurrences,
    agenda: { anchorDate: doc.agenda.anchorDate, states }, reservations };
}
