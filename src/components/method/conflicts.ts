import type { ConflictComparison, Operation } from "../../lib/method-client/types.ts";
import type { Interview, PlanDraft, PlanVersion } from "../../lib/method/contracts.ts";
import { INTERVIEW_STEPS } from "../../lib/method/contracts.ts";
import { nextStep } from "../../lib/method/plan.ts";
import { firstPlan, priorSteps, sameData } from "./model.ts";

export const conflictNames = {
  "PUT /interview": "Entrevista",
  "PUT /plans/{planId}/draft": "Borrador de rutina",
  "POST /plans/{planId}/versions": "Versión de rutina",
  "POST /plans/{planId}/proposals": "Propuesta de cambios",
  "POST /plans/{planId}/decisions": "Selección de cambios",
};

export type PlanConflict = Extract<ConflictComparison, { kind: keyof typeof conflictNames }>;
export type ConflictItem = Operation & { state: "conflict"; imported?: never; kind: keyof typeof conflictNames };

export function importedConflict(op: Operation) {
  return op.state === "conflict" && !!op.imported;
}

export function isPlanConflict(op: Operation): op is ConflictItem {
  return op.state === "conflict" && !op.imported && Object.hasOwn(conflictNames, op.kind);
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
