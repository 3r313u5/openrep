// Este módulo se carga en Chromium. Usa el cliente público y el almacenamiento del perfil.
import { createMethodClient } from "../../src/lib/method-client/client.ts";
import { sessionTotals } from "../../src/lib/method/metrics.ts";
import { buildPlanReview } from "../../src/lib/method/review.ts";
import { validateCurrentPlanRead } from "../../src/lib/method/validation.ts";
import { REFERENCE_CASES as rc } from "../../src/lib/method/reference-cases.fixtures.ts";

const client = createMethodClient({
  owner: "u:" + window.user.id, generation: 1, zone: window.user.defaultZone,
  current: () => true, legacyBlocked: () => false,
});
const { session, getSnapshot: state } = client;
Object.defineProperties(window, {
  records: { get: () => client.records },
  operations: { get: () => client.operations },
});
async function read(task) {
  const result = await task;
  if (!result.ok) throw Error(result.code ?? result.reason);
  return result.value;
}
async function confirm(task) {
  const value = await read(task);
  if (value.state !== "confirmed") throw Error(value.failure?.code ?? value.state);
  return value.current;
}

const slots = rc.correction.input.closure.positions.map(({ slotId, ordinal, kind, variant, unit, loadMode, target }) =>
  ({ slotId, ordinal, kind, variant, unit, loadMode, target }));
const draft = {
  planId: "plan", baseVersion: 0, origin: "manual", rulesVersion: rc.correction.input.closure.start.rulesVersion,
  catalogVersion: rc.correction.input.closure.start.catalogVersion, profileRev: null, reasons: [],
  weeklyFrequency: null, timeBudget: rc.usefulTime.input, days: [{ dayId: "a", name: "A", weekday: null, slots }],
};
async function current() {
  const { reservations, ...value } = await read(records.currentPlan());
  if (!validateCurrentPlanRead(value)) throw Error("Lectura de agenda incoherente");
  return { ...value, reservations };
}
async function accept(plan = draft) {
  const prior = await current();
  const { rev } = await read(records.draft(plan.planId));
  await confirm(records.saveDraft(plan, rev));
  await confirm(records.accept(plan.planId, { action: "accept", baseVersion: plan.baseVersion, draftRev: rev + 1 }, prior.rev));
  return current();
}
function asDraft({ plan, ...content }) {
  delete content.parentVersion;
  delete content.acceptedAt;
  return { ...content, planId: plan.planId, baseVersion: plan.version };
}
const planned = doc => ({ plan: doc.data, occurrence: doc.occurrences[0] });
async function work(doc) {
  let active = await read(session.start(doc && planned(doc)));
  if (!doc) active = await read(session.edit(active, { type: "add", slot: slots[0] }));
  return read(session.edit(active, { type: "register", id: active.draft.positions[0].positionId, rirVisible: false }));
}
async function correct(id) {
  const { rev, data } = await read(records.session(id));
  return confirm(records.correct({ ...rc.correction.input.correction, sessionId: id,
    positionId: data.closure.positions[0].positionId, correctedAt: new Date().toISOString() }, rev));
}
const check = opId => read(operations.check(state().pending.find(p => p.opId === opId)));
Object.assign(window, { client, session, state, read, confirm, rc, sessionTotals,
  buildPlanReview, current, accept, asDraft, planned, work, correct, check, slots });
// La suscripción se monta con la visita ya abierta, sin solapar el pageshow inicial.
window.addEventListener("pageshow", () => {
  client.subscribe(() => { window.ready = state().status === "ready"; });
}, { once: true });
