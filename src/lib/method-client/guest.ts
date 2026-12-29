import type {
  OperationData, OperationKind, PlanRef, ResourceRead, SessionClosure,
} from "../method/contracts.ts";
import { effectiveSession, type SessionFacts } from "../method/history.ts";
import { habit, offerRirPractice } from "../method/metrics.ts";
import { acceptDraft, restoreVersion } from "../method/plan.ts";
import { buildPlanReview, applyPlanReview } from "../method/review.ts";
import { validateOperationData } from "../method/validation.ts";
import { reserve, separate } from "./active.ts";
import { activate, requireCalendar, withReservations } from "./schedule.ts";
import { ensure, type RowsForOwner } from "./storage.ts";
import type { ActiveSession, MethodRecords, Operation, Page, Period, Task } from "./types.ts";

export type Run = <T>(work: (rows: RowsForOwner) => Promise<T>) => Task<T>;
export const DEFAULT_PREFERENCES = { achievements: true, challenges: true, practice: false };
const versionKey = ({ planId, version }: PlanRef) => JSON.stringify([planId, version]);
const proposalKey = (planId: string, proposalId: string) => JSON.stringify([planId, proposalId]);
const missing = { rev: 0, data: null } as const;

function compare(rev: number, stored?: ResourceRead<unknown>) {
  ensure(!stored?.deleted, "conflict", "resource_deleted");
  ensure(Number.isSafeInteger(rev) && rev === (stored?.rev ?? 0), "conflict", "revision_conflict");
}

async function reviewInputs(rows: RowsForOwner, base: PlanRef, draftRev: number) {
  const current = (await rows.get("current"));
  const draft = (await rows.get("draft", base.planId));
  ensure(current?.data && current.data.plan.planId === base.planId && current.data.plan.version === base.version &&
    draft?.data && draft.rev === draftRev, "conflict", "revision_conflict");
  return { current: current.data, currentRev: current.rev, draft: draft.data };
}

function local(kind: OperationKind, resourceId: string): Operation {
  return { opId: crypto.randomUUID(), kind, resourceId, state: "local", rev: 1, canRetry: false };
}

export async function award(rows: RowsForOwner, opId: string) {
  if (await rows.get("offered")) return {};
  const prefs = await rows.get("preferences") ?? DEFAULT_PREFERENCES;
  const beginner = (await rows.get("profile"))?.data?.level === "beginner";
  await rows.put("offered", { opId });
  return { milestone: true, inviteRir: beginner && prefs.achievements && prefs.challenges && !prefs.practice };
}

export async function closeLocal(rows: RowsForOwner, reviewed: ActiveSession, closure: SessionClosure) {
  const sessionId = closure.start.sessionId;
  const view = local("POST /closures", sessionId);
  await separate(rows, reviewed, view.opId);
  const facts: SessionFacts = { sessionId, rev: 1, provenance: "method", closure };
  const current = effectiveSession(facts);
  ensure(current.state === "completed");
  const before = (await rows.all("facts")).map(effectiveSession);
  const reached = offerRirPractice(before, current, !!await rows.get("offered"));
  const summary = { ...view, ...(reached ? await award(rows, view.opId) : {}) };
  await rows.put("facts", facts, sessionId);
  await rows.invalidateActivity();
  await reserve(rows, closure.start, "completed", view.opId);
  await rows.put("operation", { view: { ...summary, inviteRir: false } }, view.opId);
  return { ...summary, current };
}

const within = (value: string, { from, to }: Period) => (!from || value >= from) && (!to || value <= to);

/** El cursor solo es válido en esta visita y en el mismo corte de la colección. */
export function guestRecords(read: Run, write: Run, now: () => string, zone?: string): MethodRecords {
  const cursors = new Map<string, { filter: string; cut: number; index: number }>();
  async function page<T>(rows: RowsForOwner, filter: string, items: T[], cursor?: string): Promise<Page<T>> {
    const cut = await rows.get("counter", "records") ?? 0;
    const token = cursor === undefined ? { filter, cut, index: 0 } : cursors.get(cursor);
    ensure(token && token.filter === filter && token.cut === cut, "conflict", "cursor_stale");
    const index = token.index + 50;
    const nextCursor = index < items.length ? crypto.randomUUID() : null;
    if (nextCursor) cursors.set(nextCursor, { filter, cut, index });
    return { items: items.slice(token.index, index), nextCursor };
  }
  const save = <K extends OperationKind>(kind: K, id: string, source: OperationData[K],
    apply: (rows: RowsForOwner, data: OperationData[K]) => Promise<unknown>) => {
    const data = structuredClone(source);
    return write(async rows => {
      ensure(validateOperationData(kind, data));
      await apply(rows, data);
      return local(kind, id);
    });
  };

  async function updateSession(rows: RowsForOwner, id: string, rev: number,
    correction?: OperationData["POST /sessions/{sessionId}/corrections"]) {
    const original = await rows.get("facts", id);
    ensure(original && original.sessionId === id, "not_found");
    ensure(original.rev === rev && !original.voided, "conflict", "revision_conflict");
    const prior = effectiveSession(original);
    ensure(prior.state === "completed", "blocked");
    const next = correction
      ? { ...original, rev: rev + 1, corrections: [...original.corrections ?? [], correction] }
      : { ...original, rev: rev + 1, voided: true };
    ensure(effectiveSession(next).state === (correction ? "completed" : "voided"));
    await rows.put("facts", next, id);
    await rows.invalidateActivity();
    if (!correction) {
      const hold = await rows.get("session", id);
      if (hold) await reserve(rows, prior.data.closure.start, "voided", hold.opId);
      if (hold?.opId) await rows.remove("operation", hold.opId);
    }
  }

  function accept(planId: string, action: OperationData["POST /plans/{planId}/versions"], rev: number) {
    return write(async r => {
      ensure(validateOperationData("POST /plans/{planId}/versions", action));
      const view = local("POST /plans/{planId}/versions", planId);
      const prior = await r.get("acceptance", view.opId);
      if (prior) {
        ensure(prior.view.resourceId === planId && prior.baseRev === rev &&
          JSON.stringify(prior.action) === JSON.stringify(action), "conflict", "operation_conflict");
        return prior.view;
      }
      const current = await r.get("current");
      compare(rev, current);
      const base = action.baseVersion;
      if (base) ensure(current?.data?.plan.planId === planId && current.data.plan.version === base,
        "conflict", "revision_conflict");
      if (action.action === "restore") {
        const previous = await r.get("version", versionKey({ planId, version: action.restoreVersion }));
        ensure(previous?.data && current?.data, "not_found");
        const next = restoreVersion(previous.data, current.data, base, now());
        ensure(next, "conflict", "revision_conflict");
        await activate(r, next, rev, zone, action.renewBlock);
      } else {
        const draft = await r.get("draft", planId);
        ensure(draft?.data && draft.rev === action.draftRev && draft.data.baseVersion === base,
          "conflict", "revision_conflict");
        const next = acceptDraft(draft.data, base && current?.data ? current.data : 0, now(),
          { answers: (await r.get("interview"))?.data?.answers });
        ensure(next);
        await activate(r, next, rev, zone, action.renewBlock);
      }
      await r.put("acceptance", { view, baseRev: rev, action }, view.opId);
      return view;
    });
  }

  return {
    profile: () => read(async r => await r.get("profile") ?? missing),
    saveProfile: (input, rev) => save("PUT /profile", "self", input, async (r, data) => {
      compare(rev, await r.get("profile"));
      await r.put("profile", { rev: rev + 1, data });
    }),
    interview: () => read(async r => await r.get("interview") ?? missing),
    saveInterview: (input, rev) => save("PUT /interview", "self", input, async (r, data) => {
      compare(rev, await r.get("interview"));
      await r.put("interview", { rev: rev + 1, data });
    }),
    currentPlan: () => read(async r => {
      const current = await r.get("current") ?? { ...missing, occurrences: [], agenda: null };
      requireCalendar(current);
      return withReservations(r, current);
    }),
    version: ref => read(async r => {
      const version = await r.get("version", versionKey(ref));
      ensure(version, "not_found");
      return version;
    }),
    draft: id => read(async r => await r.get("draft", id) ?? missing),
    saveDraft: (input, rev) => save("PUT /plans/{planId}/draft", input.planId, input, async (r, data) => {
      compare(rev, await r.get("draft", data.planId));
      await r.put("draft", { rev: rev + 1, data }, data.planId);
    }),
    accept: (planId, choice, rev) => accept(planId, structuredClone(choice), rev),
    proposal: (planId, id) => read(async r => {
      const proposal = await r.get("proposal", proposalKey(planId, id));
      ensure(proposal, "not_found");
      return proposal;
    }),
    propose: input => save("POST /plans/{planId}/proposals", input.proposalId, input, async (r, data) => {
      const key = proposalKey(data.base.planId, data.proposalId);
      compare(0, await r.get("proposal", key));
      const { current, draft } = await reviewInputs(r, data.base, data.draftRev);
      const review = buildPlanReview(current, draft, data.draftRev, data.proposalId);
      const byId = new Map(data.changes.map(change => [change.changeId, change]));
      ensure(byId.size === review.proposal.changes.length && review.proposal.changes.every(change => {
        const given = byId.get(change.changeId);
        return given && given.decision === "pending" && given.summary === change.summary &&
          JSON.stringify(given.reasons) === JSON.stringify(change.reasons) &&
          JSON.stringify(given.dependsOn) === JSON.stringify(change.dependsOn);
      }));
      await r.put("review", review, key);
      await r.put("proposal", { rev: 1, data: review.proposal }, key);
    }),
    decide: (input, rev) => save("POST /plans/{planId}/decisions", input.proposalId, input, async (r, data) => {
      const key = proposalKey(data.base.planId, data.proposalId);
      const review = await r.get("review", key);
      ensure(review && rev === 1, "conflict", "revision_conflict");
      compare(rev, await r.get("proposal", key));
      const { current, currentRev, draft } = await reviewInputs(r, data.base, review.draftRev);
      const result = applyPlanReview(current, draft, review.draftRev, review, data, now());
      ensure(result, "conflict", "revision_conflict");
      if (result.version) await activate(r, result.version, currentRev, zone);
      await r.put("proposal", { rev: rev + 1, data: result.proposal }, key);
    }),
    session: id => read(async r => {
      const facts = await r.get("facts", id);
      ensure(facts && facts.sessionId === id, "not_found");
      return effectiveSession(facts);
    }),
    history: (query = {}) => read(async r => {
      const { from, to, variantId, cursor } = query;
      const matches = (await r.all("facts")).flatMap(f => {
        const value = effectiveSession(f);
        const start = value.state === "completed" ? value.data.closure.start : f.closure?.start;
        if (start && !within(start.habitDate, query)) return [];
        if (variantId && (value.state !== "completed" ||
          !value.data.closure.positions.some(p => p.variant === variantId && p.done))) return [];
        return [{ value, at: start?.startedAt ?? f.v1?.startedAt ?? "" }];
      });
      matches.sort((a, b) => b.at.localeCompare(a.at) || a.value.sessionId.localeCompare(b.value.sessionId));
      return page(r, JSON.stringify(["history", from, to, variantId]), matches.map(m => m.value), cursor);
    }),
    habit: (period = {}) => read(async r => {
      const dates = habit((await r.all("facts")).map(effectiveSession)).dates.filter(d => within(d, period));
      return { dates, count: dates.length, rirInvitationOpId: (await r.get("offered"))?.opId ?? null };
    }),
    correct: (input, rev) => save("POST /sessions/{sessionId}/corrections", input.sessionId, input,
      (r, data) => updateSession(r, data.sessionId, rev, data)),
    voidSession: (id, rev) => save("POST /sessions/{sessionId}/void", id, null, r => updateSession(r, id, rev)),
    references: cursor => read(async r => page(r, "references",
      (await r.all("reference")).flatMap(x => x.data ? [x.data] : []), cursor)),
    reference: id => read(async r => await r.get("reference", id) ?? missing),
    saveReference: (input, rev) => save("PUT /references/{id}", input.referenceId, input, async (r, data) => {
      compare(rev, await r.get("reference", data.referenceId));
      await r.put("reference", { rev: rev + 1, data }, data.referenceId);
    }),
    deleteReference: (id, rev) => save("DELETE /references/{id}", id, null, async r => {
      ensure(rev > 0);
      compare(rev, await r.get("reference", id));
      await r.put("reference", { rev: rev + 1, data: null, deleted: true }, id);
    }),
    measures: cursor => read(async r => page(r, "measures",
      (await r.all("measure")).flatMap(x => x.data ? [x.data] : []), cursor)),
    measure: id => read(async r => await r.get("measure", id) ?? missing),
    saveMeasure: (input, rev) => save("PUT /measures/{id}", input.measureId, input, async (r, data) => {
      compare(rev, await r.get("measure", data.measureId));
      await r.put("measure", { rev: rev + 1, data }, data.measureId);
    }),
    deleteMeasure: (id, rev) => save("DELETE /measures/{id}", id, null, async r => {
      ensure(rev > 0);
      compare(rev, await r.get("measure", id));
      await r.put("measure", { rev: rev + 1, data: null, deleted: true }, id);
    }),
  };
}
