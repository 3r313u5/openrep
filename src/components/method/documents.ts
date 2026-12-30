import type { Interview, MethodProfile, PlanDraft, PlanVersion, ResourceRead, StrengthReference } from "@/lib/method/contracts";
import type { CurrentPlan } from "@/lib/method-client/types";
import { normalizePlanSchedule, scheduleConflict } from "@/lib/method/agenda";
import { acceptDraft, answered, restoreVersion, type PersonalTiming } from "@/lib/method/plan";
import { applyPlanReview, buildPlanReview } from "@/lib/method/review";
import { asDraft, firstPlan, restrictions, sameData, validAgenda } from "./model";
import type { Comparison } from "./Review";
import { AgendaProblem, changed, Problem, type Visit } from "./ui";

export type Documents = {
  current: CurrentPlan;
  agendaRevision: number;
  interview: ResourceRead<Interview>;
  profile: ResourceRead<MethodProfile>;
  drafts: Map<string, ResourceRead<PlanDraft>>;
  references: StrengthReference[];
};

export async function loadDocuments({ records, read, check, readPlan, revision }: Visit): Promise<Documents> {
  const agendaRevision = revision();
  const [current, interview, profile] = await Promise.all([
    readPlan(), read(records.interview()), read(records.profile()),
  ]);
  check();
  if (!validAgenda(current)) throw new AgendaProblem();
  const drafts = new Map<string, ResourceRead<PlanDraft>>();
  const ids = current.data ? [current.data.plan.planId] : Object.values(firstPlan);
  await Promise.all(ids.map(async id => {
    const resource = await read(records.draft(id));
    check();
    if (resource.deleted || (resource.data && resource.data.planId !== id)) throw changed();
    drafts.set(id, resource);
  }));
  check();
  const references: StrengthReference[] = [];
  if (profile.data?.level === "advanced" || answered(interview.data?.answers ?? {}, "level") === "advanced" ||
    !interview.data || interview.data.step === "level") {
    let cursor: string | undefined;
    do {
      const page = await read(records.references(cursor));
      check();
      references.push(...page.items);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
  }
  if (revision() !== agendaRevision) throw new AgendaProblem({ ok: false, reason: "stale" });
  return { current, profile, interview, drafts, references, agendaRevision };
}

export async function saveAnswers(v: Visit, docs: Documents, value: Interview) {
  if (sameData(docs.interview.data, value)) return docs;
  await v.save(() => v.records.saveInterview(value, docs.interview.rev));
  v.check();
  const interview = await v.read(v.records.interview());
  v.check();
  if (!sameData(interview.data, value) || interview.rev !== docs.interview.rev + 1) {
    throw new Problem("Las respuestas han cambiado en otra visita. Vuelve a leerlas.");
  }
  return { ...docs, interview };
}

export async function prepareProfile(v: Visit, docs: Documents, interview: Interview) {
  const level = answered(interview.answers, "level");
  if (!level) throw new Problem("Elige tu nivel para preparar la rutina.");
  const previous = docs.profile.data;
  const value: MethodProfile = {
    level, detail: previous?.detail ?? "simple",
    timeBudget: previous ? previous.timeBudget : answered(interview.answers, "time") ?? null,
    equipment: answered(interview.answers, "equipment") ?? previous?.equipment ?? null,
  };
  if (!sameData(value, previous)) await v.save(() => v.records.saveProfile(value, docs.profile.rev));
  v.check();
  const profile = await v.read(v.records.profile());
  v.check();
  if (!profile.data || !sameData(value, profile.data) || profile.rev < docs.profile.rev) {
    throw new Problem("Ha cambiado tu perfil. Vuelve a leerlo.");
  }
  return { ...docs, profile };
}

export class DraftUpdateRequired extends Problem {
  constructor(readonly docs: Documents, readonly draft: PlanDraft) {
    super("Revisa el borrador y los ajustes vigentes antes de continuar.");
  }
}

export async function readDraftInputs(v: Visit, docs: Documents, draft: PlanDraft): Promise<Documents> {
  v.check();
  const [current, saved, interview, profile] = await Promise.all([
    v.readPlan(), v.read(v.records.draft(draft.planId)),
    v.read(v.records.interview()), v.read(v.records.profile()),
  ]);
  v.check();
  if (!validAgenda(current) || current.rev !== docs.current.rev || !sameData(current.data, docs.current.data) ||
    saved.deleted || (saved.data && saved.data.planId !== draft.planId) || (current.data?.plan.version ?? 0) !== draft.baseVersion ||
    (current.data && current.data.plan.planId !== draft.planId)) throw changed();
  return { ...docs, current, interview, profile, drafts: new Map(docs.drafts).set(draft.planId, saved) };
}

function sameInputs(a: Documents, b: Documents, planId: string) {
  return sameData(a.profile, b.profile) && sameData(a.interview, b.interview) &&
    sameData(a.drafts.get(planId), b.drafts.get(planId));
}

async function verifyBase(v: Visit, docs: Documents, draft: PlanDraft, restore = false) {
  const fresh = await readDraftInputs(v, docs, draft);
  const saved = fresh.drafts.get(draft.planId)!;
  if (!restore && v.account && draft.origin === "method" && (
    !fresh.profile.data || draft.profileRev !== fresh.profile.rev || !sameInputs(fresh, docs, draft.planId))) {
    throw new DraftUpdateRequired(fresh, draft);
  }
  if (!sameData(saved, docs.drafts.get(draft.planId))) throw changed();
  if (!sameData(fresh.interview, docs.interview) || !sameData(fresh.profile, docs.profile)) {
    throw new Problem("Ha cambiado tu disponibilidad o tu perfil. Revisa los datos antes de continuar.",
      { ok: false, reason: "conflict" });
  }
  return saved;
}

export async function persist(v: Visit, docs: Documents, draft: PlanDraft) {
  let saved = await verifyBase(v, docs, draft);
  v.check(true);
  if (!sameData(saved.data, draft)) {
    const baseRev = saved.rev;
    await v.save(() => v.records.saveDraft(draft, baseRev));
    v.check();
    saved = await v.read(v.records.draft(draft.planId));
    v.check();
    if (saved.rev !== baseRev + 1 || !sameData(saved.data, draft)) throw changed();
  }
  return { ...docs, drafts: new Map(docs.drafts).set(draft.planId, saved) };
}

export function availableFor(docs: Documents, draft: PlanDraft | undefined, account: boolean) {
  return restrictions(account && draft?.origin === "manual" ? {} : docs.interview.data?.answers ?? {}, docs.profile.data);
}

function checkContent(docs: Documents, draft: PlanDraft, timing: PersonalTiming, account: boolean) {
  const answers = availableFor(docs, draft, account);
  const conflict = scheduleConflict(normalizePlanSchedule(draft, docs.current.data));
  if (conflict) throw new Problem(conflict + " Corrige el día antes de continuar.");
  const expected = acceptDraft(draft, docs.current.data ?? 0, new Date().toISOString(), { answers, timing });
  if (!expected) {
    throw new Problem("Revisa el tiempo, el material y las series de trabajo de la rutina.");
  }
  return expected;
}

// Solo identifica el fallo de la orden, nunca el guardado previo ni la lectura posterior.
export class ActivationFailure extends Problem {}

export async function accept(v: Visit, docs: Documents, draft: PlanDraft, timing: PersonalTiming, renew?: true) {
  if (renew && !draft.baseVersion) throw changed();
  const expected = checkContent(docs, draft, timing, v.account);
  const saved = await verifyBase(v, docs, draft);
  v.check(true);
  if (!sameData(saved.data, draft) || !saved.rev) throw changed();
  try {
    await v.save(() => v.records.accept(draft.planId, { action: "accept", baseVersion: draft.baseVersion,
      draftRev: saved.rev, ...(renew ? { renewBlock: true } : {}) }, docs.current.rev));
  } catch (error) {
    if (error instanceof Problem && error.failure?.reason === "unavailable") {
      throw new ActivationFailure(error.message, error.failure);
    }
    throw error;
  }
  v.check();
  const current = await v.readPlan();
  v.check();
  if (current.rev !== docs.current.rev + 1 || !validAgenda(current) || current.data?.plan.planId !== draft.planId ||
    !sameData(asDraft(current.data), asDraft(expected))) throw changed();
  return { ...docs, current, agendaRevision: v.revision() };
}

export async function restore(v: Visit, docs: Documents, previous: PlanVersion) {
  const base = docs.current.data;
  if (!base) throw changed();
  const expected = restoreVersion(previous, base, base.plan.version, new Date().toISOString());
  if (!expected) throw new Problem("El calendario de esa versión ya no es compatible. Revisa los días.");
  await verifyBase(v, docs, asDraft(base), true);
  v.check(true);
  await v.save(() => v.records.accept(base.plan.planId, { action: "restore", baseVersion: base.plan.version,
    restoreVersion: previous.plan.version }, docs.current.rev));
  v.check();
  const current = await v.readPlan();
  v.check();
  if (!validAgenda(current) || !current.data || current.rev !== docs.current.rev + 1 ||
    !sameData(asDraft(current.data), asDraft(expected))) throw changed();
  return { ...docs, current, agendaRevision: v.revision() };
}

export function comparisonFor(base: PlanVersion, draft: PlanDraft, docs: Documents, edited?: PlanDraft): Comparison {
  const stored = docs.drafts.get(draft.planId);
  if (!stored?.data || !sameData(stored.data, draft)) throw changed();
  const review = buildPlanReview(base, stored.data, stored.rev, crypto.randomUUID());
  // Un borrador recuperado no acredita qué pidió esta persona en la visita actual.
  const selected = Object.values(review.changes).filter(change => {
    if (!edited) return false;
    if (change.kind === "time") return !sameData(edited.timeBudget, draft.timeBudget);
    if (change.kind === "order" && change.dayId === null) return true;
    const before = edited.days.find(d => d.dayId === change.dayId);
    const after = draft.days.find(d => d.dayId === change.dayId);
    if (change.kind === "slots") return [...change.before, ...change.after].some(slot =>
      !sameData(before?.slots.find(s => s.slotId === slot.slotId), after?.slots.find(s => s.slotId === slot.slotId)));
    if (change.kind === "name") return before?.name !== after?.name;
    return !sameData(before, after);
  }).map(c => c.changeId);
  return { review, base, draft, selected, requested: selected };
}

export async function propose(v: Visit, docs: Documents, comparison: Comparison) {
  const { review, draft } = comparison;
  const saved = await verifyBase(v, docs, draft);
  v.check(true);
  if (saved.rev !== review.draftRev) throw changed();
  await v.save(() => v.records.propose(review.proposal));
  v.check();
  const { proposalId } = review.proposal;
  const proposal = await v.read(v.records.proposal(draft.planId, proposalId));
  v.check();
  const data = proposal.data;
  if (!data || !proposal.rev || !sameData(data.base, review.proposal.base) || data.proposalId !== proposalId ||
    data.draftRev !== saved.rev || data.changes.length !== review.proposal.changes.length ||
    !review.proposal.changes.every(row => sameData(row, data.changes.find(c => c.changeId === row.changeId)))) throw changed();
  return { ...comparison, requested: comparison.selected, proposalRev: proposal.rev };
}

export async function decide(v: Visit, docs: Documents, comparison: Comparison, timing: PersonalTiming) {
  const { review, draft, base, selected, proposalRev } = comparison;
  const { proposalId, changes } = review.proposal;
  if (!proposalRev) throw changed();
  if (changes.some(c => selected.includes(c.changeId) && c.dependsOn.some(id => !selected.includes(id)))) {
    throw new Problem("Marca los cambios necesarios o quita el cambio que depende de ellos.");
  }
  const decision = { base: base.plan, proposalId, decisions: changes.map(({ changeId }) =>
    ({ changeId, decision: selected.includes(changeId) ? "accepted" as const : "rejected" as const })) };
  const expected = applyPlanReview(base, draft, review.draftRev, review, decision, new Date().toISOString());
  if (!expected) throw new Problem("Esta selección no cabe en la rutina. Revisa el tiempo y los ejercicios.");
  if (expected.version) checkContent(docs, { ...asDraft(expected.version), baseVersion: base.plan.version }, timing, v.account);
  const saved = await verifyBase(v, docs, draft);
  v.check(true);
  if (saved.rev !== review.draftRev) throw changed();
  await v.save(() => v.records.decide(decision, proposalRev));
  v.check();
  const [proposal, current] = await Promise.all([
    v.read(v.records.proposal(draft.planId, proposalId)), v.readPlan(),
  ]);
  v.check();
  const version = expected.version ?? base;
  if (!validAgenda(current) || !current.data || !sameData(asDraft(current.data), asDraft(version)) ||
    current.rev !== docs.current.rev + (expected.version ? 1 : 0) ||
    !proposal.data || proposal.rev <= proposalRev || proposal.data.draftRev !== saved.rev ||
    !decision.decisions.every(d => proposal.data!.changes.some(c =>
      c.changeId === d.changeId && c.decision === d.decision))) throw changed();
  return { ...docs, current, agendaRevision: v.revision() };
}
