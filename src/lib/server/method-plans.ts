import { isDeepStrictEqual } from "node:util";
import { normalizePlanSchedule } from "../method/agenda.ts";
import { NEW_RESOURCE_REV } from "../method/contracts.ts";
import type {
  CurrentPlanRead, PlanAcceptance, PlanDraft, PlanProposal, PlanVersion, ProposalDecisions,
} from "../method/contracts.ts";
import { applyPlanReview, buildPlanReview } from "../method/review.ts";
import { acceptDraft, answered, dayTiming, restoreVersion } from "../method/plan.ts";
import type { PlanReview } from "../method/review.ts";
import { validInstant, validateCurrentPlanRead, validateOperationData } from "../method/validation.ts";
import type { SqlExecutor } from "./db.ts";
import { conflict, identifier, invalid, missing, revision } from "./method-access.ts";
import { readDocument, verifyReferences, writeDocument } from "./method-documents.ts";
import { readAgenda, requireSchedule, scheduleChange, schedulePlan } from "./method-agenda.ts";

export async function versionAt(db: SqlExecutor, user: string, id: string, version: number) {
  if (!Number.isInteger(version) || version < 1 || version > 2147483647) missing();
  const [row] = await db.query<{ data: PlanVersion }>(
    `SELECT data FROM method_versions WHERE user_id = $1 AND plan_id = $2 AND version = $3`, [user, id, version]);
  if (!row) missing();
  const { plan, parentVersion, acceptedAt, ...content } = row.data;
  if (plan.planId !== id || plan.version !== version || !validInstant(acceptedAt) || !Number.isInteger(parentVersion) ||
    parentVersion < 0 || parentVersion >= version ||
    !validateOperationData("PUT /plans/{planId}/draft", { ...content, planId: id, baseVersion: parentVersion })) {
    throw new Error("Versión de plan inconsistente");
  }
  return row.data;
}

async function latestVersion(db: SqlExecutor, user: string, id: string) {
  const [row] = await db.query<{ version: number }>(
    `SELECT COALESCE(max(version),0) AS version FROM method_versions WHERE user_id = $1 AND plan_id = $2`, [user, id]);
  return row.version;
}

export async function currentPlan(db: SqlExecutor, user: string): Promise<CurrentPlanRead> {
  const [row] = await db.query<{ rev: number; plan_id: string; version: number; stale: boolean }>(
    `SELECT p.rev, p.plan_id, p.version, EXISTS (
        SELECT 1 FROM method_versions v WHERE v.user_id=p.user_id AND v.plan_id=p.plan_id AND v.version>p.version
      ) AS stale FROM method_current p WHERE p.user_id = $1`, [user]);
  let read: CurrentPlanRead;
  if (row) {
    if (row.stale) throw new Error("Puntero de plan desfasado");
    const data = await versionAt(db, user, row.plan_id, row.version);
    read = { rev: row.rev, data, ...await readAgenda(db, user, data) };
  } else {
    read = { rev: NEW_RESOURCE_REV, data: null, occurrences: [], agenda: null };
  }
  if (!validateCurrentPlanRead(read)) throw new Error("Lectura de plan incoherente");
  return read;
}

async function publish(db: SqlExecutor, user: string, version: PlanVersion, pointerRev: number, renew = false) {
  requireSchedule(version);
  const { planId, version: v } = version.plan;
  await db.query(`INSERT INTO method_versions (user_id, plan_id, version, data) VALUES ($1,$2,$3,$4::jsonb)`,
    [user, planId, v, JSON.stringify(version)]);
  await schedulePlan(db, user, version, renew);
  await db.query(`INSERT INTO method_current (user_id, plan_id, version, rev) VALUES ($1,$2,$3,$4)
    ON CONFLICT (user_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, version = EXCLUDED.version, rev = EXCLUDED.rev`,
    [user, planId, v, pointerRev + 1]);
}

export async function saveDraft(db: SqlExecutor, user: string, id: string, base: number, draft: PlanDraft, imported: boolean) {
  if (draft.planId !== id) invalid();
  // Una copia no puede atribuirse por coincidencia numérica la versión o el perfil de otra cuenta.
  if (imported && (draft.baseVersion || draft.profileRev !== null)) conflict("import_conflict");
  revision(draft.baseVersion, await latestVersion(db, user, id));
  if (draft.profileRev !== null) revision(draft.profileRev, (await readDocument(db, user, "profile", "self")).rev);
  return writeDocument(db, user, "draft", id, base, draft);
}

async function exactDraft(db: SqlExecutor, user: string, id: string, draftRev: number, version: number) {
  const draft = await readDocument(db, user, "draft", id);
  revision(draftRev, draft.rev);
  if (!draft.data) missing();
  revision(draft.data.baseVersion, version);
  if (draft.data.profileRev !== null) revision(draft.data.profileRev, (await readDocument(db, user, "profile", "self")).rev);
  return draft.data;
}

async function acceptPersisted(db: SqlExecutor, user: string, draft: PlanDraft, latest: number, acceptedAt: string) {
  const interview = await readDocument(db, user, "interview", "self");
  const profile = await readDocument(db, user, "profile", "self");
  const answers = { ...interview.data?.answers };
  if (!answers.equipment && profile.data?.equipment) {
    answers.equipment = { state: "answered", value: profile.data.equipment };
  }
  await verifyReferences(db, user, answered(answers, "references") ?? []);
  // Un presupuesto heredado se pasa completo al motor. Sin tiempo propio solo se verifica
  // el encaje declarado. No se convierte la preferencia del perfil en un cambio del plan.
  const budget = answered(answers, "time") ?? (answers.time ? null : profile.data?.timeBudget);
  if (!draft.timeBudget && budget && draft.days.some(day => dayTiming(day, budget).fit === "over")) invalid();
  return acceptDraft(draft, latest, acceptedAt, { answers });
}

export async function acceptPlan(db: SqlExecutor, user: string, id: string, base: number, data: PlanAcceptance, now: Date) {
  const current = await currentPlan(db, user);
  revision(base, current.rev);
  const latest = await latestVersion(db, user, id);
  revision(data.baseVersion, latest);
  if (latest && (current.data?.plan.planId !== id || current.data.plan.version !== latest)) conflict("revision_conflict");
  const acceptedAt = now.toISOString();
  let version: PlanVersion | null;
  if (data.action === "restore") {
    const active = current.data;
    if (!active || active.plan.planId !== id) conflict("revision_conflict");
    const restored = await versionAt(db, user, id, data.restoreVersion);
    version = restoreVersion(restored, active, data.baseVersion, acceptedAt);
    if (!version) {
      requireSchedule(scheduleChange(() => normalizePlanSchedule(restored, active)));
      invalid();
    }
  } else {
    const persisted = await exactDraft(db, user, id, data.draftRev, latest);
    const draft = scheduleChange(() => normalizePlanSchedule(persisted, latest ? current.data : null));
    const candidate = latest && !draft.timeBudget && current.data?.timeBudget
      ? { ...draft, timeBudget: current.data.timeBudget } : draft;
    version = await acceptPersisted(db, user, candidate, latest, acceptedAt);
    if (!version) {
      requireSchedule(candidate);
      invalid();
    }
  }
  await publish(db, user, version, base, data.renewBlock === true);
  return { resourceId: id, appliedRev: base + 1 };
}

type ProposalRow = { rev: number; pointer_rev: number; review: PlanReview; proposal: PlanProposal };

async function proposalRow(db: SqlExecutor, user: string, id: string, proposalId: string) {
  const [row] = await db.query<ProposalRow>(
    `SELECT rev, pointer_rev, review, proposal FROM method_proposals WHERE user_id = $1 AND plan_id = $2 AND id = $3`,
    [user, id, proposalId]);
  if (!row) missing();
  const { proposal, review } = row;
  if (!validateOperationData("POST /plans/{planId}/proposals", review.proposal) ||
    proposal.proposalId !== proposalId || proposal.base.planId !== id ||
    proposal.changes.some(c => !["pending", "accepted", "rejected"].includes(c.decision)) ||
    !isDeepStrictEqual(review.proposal, { ...proposal, changes: proposal.changes.map(c => ({ ...c, decision: "pending" })) })) {
    throw new Error("Propuesta inconsistente");
  }
  return row;
}

export async function readProposal(db: SqlExecutor, user: string, id: string, proposalId: string) {
  const row = await proposalRow(db, user, id, proposalId);
  return { rev: row.rev, data: row.proposal };
}

async function reviewBase(db: SqlExecutor, user: string, id: string, input: PlanProposal | ProposalDecisions) {
  if (input.base.planId !== id) invalid();
  identifier(input.proposalId);
  const current = await currentPlan(db, user);
  if (!current.data || !isDeepStrictEqual(current.data.plan, input.base)) conflict("revision_conflict");
  return { pointerRev: current.rev, version: current.data };
}

export async function propose(db: SqlExecutor, user: string, id: string, base: number, proposal: PlanProposal) {
  const { version, pointerRev } = await reviewBase(db, user, id, proposal);
  const { draftRev, proposalId } = proposal;
  const [existing] = await db.query<{ rev: number }>(
    `SELECT rev FROM method_proposals WHERE user_id = $1 AND id = $2`, [user, proposalId]);
  if (existing || base !== 0) conflict("revision_conflict");
  const draft = await exactDraft(db, user, id, draftRev, version.plan.version);
  const review = buildPlanReview(version, draft, draftRev, proposalId);
  const byId = (p: PlanProposal) => new Map(p.changes.map(c => [c.changeId, c]));
  if (!isDeepStrictEqual(byId(review.proposal), byId(proposal))) conflict("revision_conflict");
  await db.query(`INSERT INTO method_proposals (user_id, plan_id, version, id, rev, pointer_rev, review, proposal)
     VALUES ($1,$2,$3,$4,1,$5,$6::jsonb,$7::jsonb)`,
    [user, id, proposal.base.version, proposalId, pointerRev, JSON.stringify(review), JSON.stringify(review.proposal)]);
  return { resourceId: proposalId, appliedRev: 1 };
}

export async function decide(db: SqlExecutor, user: string, id: string, base: number, data: ProposalDecisions, now: Date) {
  const row = await proposalRow(db, user, id, identifier(data.proposalId));
  revision(base, row.rev);
  if (row.rev !== 1) conflict("revision_conflict");
  const { version, pointerRev } = await reviewBase(db, user, id, data);
  revision(row.pointer_rev, pointerRev);
  const draft = await exactDraft(db, user, id, row.proposal.draftRev, version.plan.version);
  const rebuilt = buildPlanReview(version, draft, row.proposal.draftRev, data.proposalId);
  if (!isDeepStrictEqual(row.review, rebuilt)) conflict("revision_conflict");
  const selected = new Map(data.decisions.map(part => [part.changeId, part.decision]));
  for (const [changeId, decision] of selected) {
    if (!Object.hasOwn(rebuilt.changes, changeId)) conflict("revision_conflict");
    const change = rebuilt.changes[changeId];
    if (decision === "accepted" && change.dependsOn.some(key => selected.get(key) !== "accepted")) conflict("revision_conflict");
  }
  const result = applyPlanReview(version, draft, row.proposal.draftRev, row.review, data, now.toISOString());
  if (!result) conflict("revision_conflict");
  if (result.version) await publish(db, user, result.version, pointerRev);
  await db.query(`UPDATE method_proposals SET rev = rev + 1, proposal = $4::jsonb WHERE user_id = $1 AND plan_id = $2 AND id = $3`,
    [user, id, data.proposalId, JSON.stringify(result.proposal)]);
  return { resourceId: data.proposalId, appliedRev: base + 1 };
}
