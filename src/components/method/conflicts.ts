import type { ConflictComparison, Operation } from "../../lib/method-client/types.ts";
import type { Interview, PlanDraft, PlanVersion } from "../../lib/method/contracts.ts";
import { INTERVIEW_STEPS } from "../../lib/method/contracts.ts";
import { manualPlan, nextStep } from "../../lib/method/plan.ts";
import { firstPlan, priorSteps, sameData } from "./model.ts";

export const conflictNames = {
  "PUT /interview": "Entrevista",
  "PUT /plans/{planId}/draft": "Borrador de rutina",
  "POST /plans/{planId}/versions": "Versión de rutina",
  "POST /plans/{planId}/proposals": "Propuesta de cambios",
  "POST /plans/{planId}/decisions": "Selección de cambios",
};

export type PlanConflict = Extract<ConflictComparison, { kind: keyof typeof conflictNames }>;
export type DraftConflict = Extract<PlanConflict, { kind: "PUT /plans/{planId}/draft" }>;
export const unverifiedAttempt = "No podemos comprobar si este intento llegó a guardarse. Se conserva en este dispositivo";

export function rejectedProposal(c: PlanConflict) {
  // Solo el cliente puede acreditar el rechazo de la primera orden y el ámbito de su consulta.
  return c.kind === "POST /plans/{planId}/proposals" && c.baseRev === 0 && c.current.rev === 0 &&
    c.current.data === null && c.choices.includes("edit") && c.choices.includes("account");
}
export type ConflictItem = Operation & { state: "conflict"; imported?: never; kind: keyof typeof conflictNames };

export function importedConflict(op: Operation) {
  return op.state === "conflict" && !!op.imported;
}

export function isPlanConflict(op: Operation): op is ConflictItem {
  return op.state === "conflict" && !op.imported && Object.hasOwn(conflictNames, op.kind);
}

// Referencia de lectura, nunca se utiliza para navegar, comparar ni resolver.
function reference(id: string) {
  let value = 0;
  for (const char of id) value = (Math.imul(value, 31) ^ char.charCodeAt(0)) >>> 0;
  return value.toString(36).toUpperCase().padStart(6, "0");
}

export function attemptTitle(item: ConflictItem, pending: readonly ConflictItem[]) {
  const code = reference(item.opId);
  const collisions = pending.filter(other => other.kind === item.kind && reference(other.opId) === code);
  const suffix = collisions.length > 1 ? "-" + (1 + collisions.filter(other => other.opId < item.opId).length) : "";
  return conflictNames[item.kind] + " · Ref. " + code + suffix;
}

export function changedAnswers(account: Interview | null, local: Interview) {
  return INTERVIEW_STEPS.filter(key => !sameData(account?.answers[key], local.answers[key]));
}

// La diferencia entre dos copias no acredita quién modificó cada respuesta.
export function revisitAnswers(account: Interview, local: Interview): Interview {
  const relevant = priorSteps({ ...account, step: "done" });
  const first = changedAnswers(account, local).find(key => relevant.includes(key));
  const step = first ?? nextStep(account.answers);
  return { answers: account.answers, step: step === "done" ? "level" : step };
}

export function sameBase(draft: PlanDraft, current: PlanVersion | null) {
  return current ? draft.planId === current.plan.planId && draft.baseVersion === current.plan.version :
    draft.baseVersion === 0 && (draft.planId === firstPlan.manual || draft.planId === firstPlan.method);
}

export function withCurrentProfile(draft: PlanDraft, rev: number): PlanDraft {
  if (draft.origin !== "method" || !Number.isSafeInteger(rev) || rev < 1 || rev < (draft.profileRev ?? 0)) {
    throw new RangeError("Revisa tu perfil.");
  }
  return { ...draft, profileRev: rev };
}

// Solo al elegir «Crear la mía». No se transfieren las razones ni el vínculo de la recomendación.
export function manualCopy(draft: PlanDraft): PlanDraft {
  return { ...manualPlan(draft.planId, draft.baseVersion, draft.weeklyFrequency), days: draft.days,
    ...(draft.timeBudget === undefined ? {} : { timeBudget: draft.timeBudget }) };
}
