import type {
  BaseRev, CurrentPlanRead, Interview, LocalDate, Measure, MethodApiErrorCode, MethodFailureReason,
  MethodProfile, Occurrence, OperationData, OperationKind, Owner, PendingOperationState, PlanAcceptance, PlanDraft, PlanProposal,
  PlanRef, PlanSlot, PlanVersion, PositionAdjustment, ProposalDecisions, ResourceRead, Rev, RirPerception,
  SessionClosure, SessionRead, SetCorrection, SetFigures, StrengthReference, VariantId,
} from "../method/contracts.ts";
import type { CloseOptions, MethodDraft, Replacement } from "../method/session.ts";

export type Failure = {
  ok: false;
  reason: MethodFailureReason | "stale";
  code?: MethodApiErrorCode;
  retryAfter?: number;
};
export type Result<T> = { ok: true; value: T } | Failure;
export type Task<T> = Promise<Result<T>>;

export interface Selection {
  positionId: string;
  field?: keyof SetFigures;
  start?: number;
  end?: number;
}

/** La revisión corresponde al borrador guardado, nunca a la versión de su plan. */
export interface ActiveSession {
  rev: Rev;
  draft: MethodDraft;
  selection: Selection | null;
  /** Solo para el descanso sin duración. Un null persistido nunca vuelve a abrirlo. */
  openRestAfter: string | null;
}

export type Start = { plan: PlanVersion; occurrence: Occurrence } | { plan?: never; occurrence?: never };
export type Edit =
  | { type: "select"; selection: Selection | null }
  | { type: "add"; slot: PlanSlot }
  | { type: "adjust"; id: string; adjustment: PositionAdjustment | null; selection?: Selection }
  | { type: "state"; id: string; state: "pending" | "removed" | "skipped" }
  | { type: "substitute"; id: string; replacement: Replacement }
  | { type: "propose"; id: string; proposal: SetFigures }
  | { type: "postpone" | "undo"; id: string }
  | { type: "register"; id: string; rirVisible: boolean }
  | { type: "correct"; id: string; adjustment: PositionAdjustment; rirVisible: boolean }
  | { type: "answer"; id: string; perceived: RirPerception }
  | { type: "extendRest" | "finishRest" };

export type Close = Omit<CloseOptions, "closedAt">;
export interface OperationKey { opId: string; rev: Rev }
export interface Operation extends OperationKey {
  kind: OperationKind;
  resourceId: string;
  state: PendingOperationState;
  failure?: Failure;
  canRetry: boolean;
  imported?: true;
  /** Solo para la copia pendiente, nunca se usa para los totales. */
  frozen?: SessionClosure;
  current?: SessionRead;
  milestone?: boolean;
  inviteRir?: boolean;
}
export interface SessionActions {
  start(input?: Start): Task<ActiveSession>;
  edit(active: ActiveSession, action: Edit): Task<ActiveSession>;
  discard(active: ActiveSession): Task<void>;
  close(reviewed: ActiveSession, options: Close): Task<Operation>;
}
export type ConflictChoice = "account" | "edit" | "free";
export type ConflictSource<K extends OperationKind> =
  K extends "POST /closures" | "POST /sessions/{sessionId}/corrections" | "POST /sessions/{sessionId}/void" ? SessionRead :
  K extends "POST /plans/{planId}/versions" ? CurrentPlanRead :
  K extends "POST /plans/{planId}/proposals" | "POST /plans/{planId}/decisions" ? ResourceRead<PlanProposal> :
  K extends "DELETE /measures/{id}" ? ResourceRead<Measure> :
  K extends "DELETE /references/{id}" ? ResourceRead<StrengthReference> :
  ResourceRead<OperationData[K]>;
export type ConflictComparison = {
  [K in OperationKind]: OperationKey & {
    kind: K;
    resourceId: string;
    baseRev: BaseRev;
    imported: boolean;
    local: OperationData[K];
    current: ConflictSource<K>;
    choices: readonly ConflictChoice[];
  }
}[OperationKind];
export type ConflictResolution =
  | { status: "changed"; comparison: ConflictComparison }
  | { status: "resolved"; active: ActiveSession | null };
export type DraftReplacement =
  | { status: "changed"; comparison: ConflictComparison }
  | { status: "submitted"; operation: Operation };

export interface PendingActions {
  compare(key: OperationKey, current: () => boolean): Task<ConflictComparison>;
  resolve(comparison: ConflictComparison, choice: ConflictChoice, current: () => boolean): Task<ConflictResolution>;
  replaceDraft(comparison: ConflictComparison, draft: PlanDraft, current: () => boolean): Task<DraftReplacement>;
  check(operation: OperationKey): Task<Operation>;
  retry(operation: OperationKey): Task<Operation>;
  reopen(operation: OperationKey): Task<ActiveSession>;
}

export interface Period { from?: LocalDate; to?: LocalDate }
export interface HistoryQuery extends Period { variantId?: VariantId; cursor?: string }
export interface Page<T> { items: readonly T[]; nextCursor: string | null }
type Read<T> = Task<ResourceRead<T>>;
export interface LocalReservation {
  occurrenceId: string;
  phase: "active" | "pending" | "conflict";
}
export type CurrentPlan = CurrentPlanRead & { reservations: readonly LocalReservation[] };
export interface Habit {
  dates: readonly LocalDate[];
  count: number;
  rirInvitationOpId: string | null;
}
export interface MethodRecords {
  profile(): Read<MethodProfile>;
  saveProfile(profile: MethodProfile, baseRev: BaseRev): Task<Operation>;
  interview(): Read<Interview>;
  saveInterview(interview: Interview, baseRev: BaseRev): Task<Operation>;
  currentPlan(): Task<CurrentPlan>;
  version(ref: PlanRef): Read<PlanVersion>;
  draft(planId: string): Read<PlanDraft>;
  saveDraft(draft: PlanDraft, baseRev: BaseRev): Task<Operation>;
  accept(planId: string, acceptance: PlanAcceptance, currentRev: BaseRev): Task<Operation>;
  proposal(planId: string, proposalId: string): Read<PlanProposal>;
  propose(proposal: PlanProposal): Task<Operation>;
  decide(decisions: ProposalDecisions, proposalRev: Rev): Task<Operation>;
  /** recover solo para el gesto Recuperar de la fila o del detalle. */
  session(sessionId: string, options?: { recover: true }): Task<SessionRead>;
  history(query?: HistoryQuery): Task<Page<SessionRead>>;
  habit(period?: Period): Task<Habit>;
  correct(correction: SetCorrection, sessionRev: Rev): Task<Operation>;
  voidSession(sessionId: string, sessionRev: Rev): Task<Operation>;
  references(cursor?: string): Task<Page<StrengthReference>>;
  reference(id: string): Read<StrengthReference>;
  saveReference(reference: StrengthReference, baseRev: BaseRev): Task<Operation>;
  deleteReference(id: string, rev: Rev): Task<Operation>;
  measures(cursor?: string): Task<Page<Measure>>;
  measure(id: string): Read<Measure>;
  saveMeasure(measure: Measure, baseRev: BaseRev): Task<Operation>;
  deleteMeasure(id: string, rev: Rev): Task<Operation>;
}

export interface MethodState {
  status: "loading" | "ready" | "blocked";
  /** Solo se publica si existe un vínculo v1 de este titular. El original permanece intacto. */
  previous?: "staged" | "adopted" | "finishing" | "changed";
  /** Invalidación local de citas y reservas. Nunca se envía como baseRev del plan. */
  agendaRevision: number;
  /** Invalida historial, detalle y hábito del titular, incluso en sesiones libres. */
  activityRevision: number;
  guest: boolean;
  readable: boolean;
  writable: boolean;
  active: ActiveSession | null;
  pending: readonly Operation[];
  summaries: readonly Operation[];
  preferences: Preferences;
  failure?: Failure;
}
export interface Preferences {
  achievements: boolean;
  challenges: boolean;
  practice: boolean;
}
export type ImportCategory = "plans" | "closures" | "references" | "measures";
export interface MethodPreview {
  counts: Record<ImportCategory, number>;
  excluded: number;
}
export interface MethodImports {
  eligibleLegacy(ids: readonly string[]): Task<readonly string[]>;
  preview(): Task<MethodPreview>;
  confirm(preview: MethodPreview, categories: readonly ImportCategory[], current?: () => boolean):
    Task<{ confirmed: number; existing: number; inactive: number; pending: number }>;
}
export interface MethodClient {
  getSnapshot(): MethodState;
  getServerSnapshot(): MethodState;
  subscribe(listener: () => void): () => void;
  current(): boolean;
  refresh(): Task<void>;
  adoptPrevious(): Task<"none" | "active" | "finishing" | "adopted">;
  preferences(value: Preferences): Task<void>;
  dismissSummary(operation: OperationKey): Task<void>;
  session: SessionActions;
  readonly records: MethodRecords | null;
  readonly operations: PendingActions | null;
  readonly imports: MethodImports | null;
}

export interface Access {
  owner: Owner;
  generation: number;
  current(): boolean;
  zone?: string;
  legacyBlocked(): boolean;
  previous?(): Pick<Storage, "getItem" | "setItem"> | null;
  invalidate?(reason: "expired" | "outdated", sameOwner?: boolean): void;
  /** Solo después del commit local de datos propios de este acceso. */
  localCopy?(saved: boolean): void;
}
