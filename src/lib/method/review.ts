/** Revisión por identidad estable. Los textos explican la diferencia y nunca se ejecutan. */
import { exerciseById } from "../training-exercises.ts";
import { scheduleConflict } from "./agenda.ts";
import type {
  PlanDay, PlanDraft, PlanProposal, PlanSlot, PlanVersion, ProposalChange, ProposalDecisions, TimeBudget,
} from "./contracts.ts";
import type { RuleKey } from "./rules.ts";
import { dayTiming } from "./time.ts";
import { validInstant, validateOperationData } from "./validation.ts";

type Difference =
  | { kind: "time"; before: TimeBudget | null; after: TimeBudget }
  | { kind: "day"; dayId: string; before: PlanDay | null; after: PlanDay | null }
  | { kind: "name"; dayId: string; before: string; after: string }
  | { kind: "slots"; dayId: string; before: PlanSlot[]; after: PlanSlot[] }
  | { kind: "order"; dayId: string | null; before: string[]; after: string[] };

export type PlanChange = Difference & ProposalChange;
export interface PlanReview {
  proposal: PlanProposal;
  draftRev: number;
  changes: Record<string, PlanChange>;
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  return Object.keys(a).length === Object.keys(b).length &&
    Object.entries(a).every(([k, v]) => Object.hasOwn(b, k) && same(v, Reflect.get(b, k)));
}

// No hay índices en las claves. Los segmentos se delimitan por su longitud para admitir IDs opacos.
const key = (...ids: string[]) => ids.map(x => x.length + "-" + x).join("-");
const slotKey = (s: PlanSlot) => s.slotId;
const dayKey = (d: PlanDay) => d.dayId;
const byOrdinal = (day: PlanDay) => [...day.slots].sort((a, b) => a.ordinal - b.ordinal);
const label = (slot: PlanSlot) => exerciseById(slot.variant)!.name;

function changedOrder(before: string[], after: string[]) {
  const prior = new Set(before);
  const next = new Set(after);
  return !same(before.filter(x => next.has(x)), after.filter(x => prior.has(x)));
}

function asDraft(base: PlanVersion): PlanDraft {
  const { plan, origin, catalogVersion, rulesVersion, profileRev, reasons, days, timeBudget, weeklyFrequency } = base;
  return { planId: plan.planId, baseVersion: plan.version, origin, catalogVersion, rulesVersion,
    profileRev, reasons, days, ...(timeBudget ? { timeBudget } : {}),
    ...(weeklyFrequency === undefined ? {} : { weeklyFrequency }) };
}

export function buildPlanReview(base: PlanVersion, draft: PlanDraft, draftRev: number, proposalId: string): PlanReview {
  if (!validateOperationData("PUT /plans/{planId}/draft", draft) ||
    !validateOperationData("PUT /plans/{planId}/draft", asDraft(base)) ||
    !Number.isSafeInteger(draftRev) || draftRev < 1 || !proposalId.trim() || draft.planId !== base.plan.planId ||
    base.plan.version < 1 || draft.baseVersion !== base.plan.version) throw new RangeError("Revisa la versión de partida.");

  const changes: Record<string, PlanChange> = {};
  const descriptions: ProposalChange[] = [];
  function add(changeId: string, diff: Difference, summary: string, reason: RuleKey, dependsOn: string[] = []) {
    const meta: ProposalChange = { changeId, summary, reasons: [reason], dependsOn, decision: "pending" };
    descriptions.push(meta);
    changes[changeId] = { ...meta, ...diff };
    return changeId;
  }
  if (draft.timeBudget && !same(base.timeBudget, draft.timeBudget)) {
    add("time", { kind: "time", before: base.timeBudget ?? null, after: draft.timeBudget },
      "Reservar " + draft.timeBudget.declaredMinutes + " minutos por sesión.", "time.usefulMinutes");
  }

  const dayDependencies: string[] = [];
  const previous = new Map(base.days.map(d => [d.dayId, d]));
  const proposed = new Map(draft.days.map(d => [d.dayId, d]));
  for (const dayId of new Set([...previous.keys(), ...proposed.keys()])) {
    const before = previous.get(dayId);
    const after = proposed.get(dayId);
    if (!before || !after) {
      // La revisión no ofrece un cambio de calendario. Una alta tampoco puede fijarlo implícitamente.
      const newDay = after ? { dayId, name: after.name, slots: after.slots } : null;
      dayDependencies.push(add(key("day", dayId), { kind: "day", dayId, before: before ?? null, after: newDay },
        after ? "Añadir " + after.name : "Retirar " + before!.name, "selection.priorities"));
      continue;
    }
    if (before.name !== after.name) add(key("name", dayId), { kind: "name", dayId, before: before.name, after: after.name },
      "Cambiar el nombre a " + after.name, "plan.changesNeedAcceptance");

    const prior = new Map(byOrdinal(before).map(s => [s.slotId, s]));
    const next = new Map(byOrdinal(after).map(s => [s.slotId, s]));
    // Una sustitución incluye las aproximaciones del mismo movimiento. Las cifras se deciden por serie.
    const groups = new Map<string, Extract<Difference, { kind: "slots" }>>();
    for (const id of new Set([...prior.keys(), ...next.keys()])) {
      const was = prior.get(id);
      const now = next.get(id);
      if (was && now && same({ ...was, ordinal: now.ordinal }, now)) continue;
      const group = was && now && was.variant === now.variant ? key("set", dayId, id) :
        key("movement", dayId, was?.variant ?? "", now?.variant ?? "");
      const diff = groups.get(group) ?? { kind: "slots" as const, dayId, before: [], after: [] };
      if (was) diff.before.push(was);
      if (now) diff.after.push(now);
      groups.set(group, diff);
    }
    const dependencies: string[] = [];
    for (const [changeId, diff] of groups) {
      const old = diff.before[0];
      const next = diff.after[0];
      const summary = !old ? "Añadir " + label(next) : !next ? "Retirar " + label(old) :
        old.variant !== next.variant ? "Sustituir " + label(old) + " por " + label(next) :
          "Ajustar la serie " + old.ordinal + " de " + label(old);
      add(changeId, diff, summary + " en " + before.name, old && next && old.variant === next.variant ?
        "progression.double" : "selection.priorities");
      if (!old || !next) dependencies.push(changeId);
    }
    const from = [...prior.keys()];
    const to = [...next.keys()];
    if (changedOrder(from, to)) add(key("order", dayId), { kind: "order", dayId, before: from, after: to },
      "Reordenar " + before.name, "selection.order", dependencies);
  }
  const from = base.days.map(dayKey);
  const to = draft.days.map(dayKey);
  if (changedOrder(from, to)) add("order", { kind: "order", dayId: null, before: from, after: to },
    "Reordenar los días", "selection.order", dayDependencies);
  const proposal = { proposalId, base: base.plan, draftRev, changes: descriptions };
  return structuredClone({ proposal, draftRev, changes });
}

/** Conserva el orden anterior salvo decisión expresa. Inserta altas junto al vecino estable del borrador. */
function ordered<T>(items: Map<string, T>, before: string[], after: string[], reorder: boolean): T[] {
  const ids = (reorder ? after : before).filter(id => items.has(id));
  let index = 0;
  for (const id of after) {
    if (!items.has(id)) continue;
    const existing = ids.indexOf(id);
    if (existing < 0) ids.splice(index++, 0, id);
    else index = existing + 1;
  }
  return ids.map(id => items.get(id)!);
}

export function applyPlanReview(
  base: PlanVersion, draft: PlanDraft, draftRev: number, review: PlanReview, decisions: ProposalDecisions, acceptedAt: string,
): { proposal: PlanProposal; version: PlanVersion | null } | null {
  if (!validInstant(acceptedAt) || !validateOperationData("POST /plans/{planId}/decisions", decisions) ||
    !validateOperationData("POST /plans/{planId}/proposals", review.proposal) ||
    review.draftRev !== draftRev || !same(decisions.base, base.plan) || review.proposal.proposalId !== decisions.proposalId) return null;
  let frozen: PlanReview;
  try {
    frozen = buildPlanReview(base, draft, draftRev, decisions.proposalId);
  } catch {
    return null;
  }
  if (!same(frozen, review)) return null;
  const selected = new Map(decisions.decisions.map(d => [d.changeId, d.decision]));
  if (decisions.decisions.some(d => !Object.hasOwn(frozen.changes, d.changeId))) return null;
  const accepted = Object.values(frozen.changes).filter(c => selected.get(c.changeId) === "accepted");
  if (accepted.some(c => c.dependsOn.some(id => selected.get(id) !== "accepted"))) return null;
  const proposal: PlanProposal = { ...frozen.proposal, changes: frozen.proposal.changes.map(c =>
    ({ ...c, decision: selected.get(c.changeId) ?? "pending" })) };
  if (!accepted.length) return { proposal, version: null };

  const days = new Map(base.days.map(d => [d.dayId, d]));
  let timeBudget = base.timeBudget;
  for (const diff of accepted) {
    if (diff.kind === "time") timeBudget = diff.after;
    if (diff.kind === "day") {
      if (diff.after) days.set(diff.dayId, diff.after);
      else days.delete(diff.dayId);
    }
  }
  for (const prior of base.days) {
    const dayId = prior.dayId;
    if (!days.has(dayId)) continue;
    const changes = accepted.filter(c => "dayId" in c && c.dayId === dayId);
    if (!changes.length) continue;
    const slots = new Map(prior.slots.map(s => [s.slotId, s]));
    let name = prior.name;
    for (const c of changes) {
      if (c.kind === "name") name = c.after;
      if (c.kind !== "slots") continue;
      for (const old of c.before) slots.delete(old.slotId);
      for (const next of c.after) slots.set(next.slotId, next);
    }
    const after = draft.days.find(d => d.dayId === dayId)!;
    const original = byOrdinal(prior);
    const sequence = ordered(slots, original.map(slotKey), byOrdinal(after).map(slotKey), changes.some(c => c.kind === "order"));
    const reordered = !same(sequence.map(slotKey), original.map(slotKey));
    days.set(dayId, { ...prior, name, slots: sequence.map((slot, i) => ({
      ...slot, ordinal: reordered ? i + 1 : original[i].ordinal,
    })) });
  }
  const version: PlanVersion = {
    ...base, plan: { planId: base.plan.planId, version: base.plan.version + 1 }, parentVersion: base.plan.version, acceptedAt,
    days: ordered(days, base.days.map(dayKey), draft.days.map(dayKey), accepted.some(c => c.kind === "order" && !c.dayId)),
    ...(timeBudget ? { timeBudget } : {}), reasons: [...new Set([...base.reasons, ...accepted.flatMap(c => c.reasons)])],
  };
  if (!validateOperationData("PUT /plans/{planId}/draft", asDraft(version)) || scheduleConflict(version) ||
    !version.days.some(d => d.slots.some(s => s.kind === "work")) ||
    version.days.some(day => dayTiming(day, version.timeBudget ?? null).fit === "over")) return null;
  return { proposal, version: structuredClone(version) };
}
