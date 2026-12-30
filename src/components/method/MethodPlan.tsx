"use client";

import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useMethod } from "@/components/navigation/MethodContext";
import type { Operation } from "@/lib/method-client/types";
import type { Interview, InterviewStep, PlanDraft } from "@/lib/method/contracts";
import { normalizePlanSchedule, scheduleConflict } from "@/lib/method/agenda";
import { BlockActions } from "./BlockActions";
import { attemptTitle, importedConflict, isPlanConflict, manualCopy, revisitAnswers, sameBase,
  type ConflictItem, type DraftConflict, type PlanConflict } from "./conflicts";
import { PlanConflictView } from "./PlanConflictView";
import { DraftUpdate } from "./DraftUpdate";
import { currentPlanEdit, observePendingPlanEdit, replacePlanEdit, type PlanEdit } from "./plan-edit";
import { type EditDestination, LossNotice, PlanEditPrompt } from "./PlanEditPrompt";
import { answered, blankDay, editDay, manualPlan, nextStep, planRestrictions, recommendPlan,
  type PersonalTiming, type Recommendation } from "@/lib/method/plan";
import { accept, ActivationFailure, availableFor, comparisonFor, decide, DraftUpdateRequired, loadDocuments, persist,
  prepareProfile, propose, saveAnswers,
  type Documents } from "./documents";
import { agenda, asDraft, firstPlan, formatDate, priorSteps, sameData, stepNames, validAgenda } from "./model";
import { Question } from "./Interview";
import { Editor } from "./Editor";
import { Contents, Preview } from "./Preview";
import { Review, type Comparison } from "./Review";
import { AccessNotice, Action, AgendaProblem, type BindBack, ImportNotice, PendingConflict, PendingDraft,
  PendingVersion, Problem, Sheet, useBack, useTask } from "./ui";
import s from "./Method.module.css";

type Page = "plan" | "question" | "answers" | "preview" | "edit" | "review" | "failed" | "conflict" | "resolve";
const empty: Interview = { step: "level", answers: {} };

function recommend(docs: Documents, timing: PersonalTiming): Recommendation {
  const { current, profile, interview, references } = docs;
  if (!profile.data || !interview.data || nextStep(interview.data.answers) !== "done") {
    throw new Problem("No se ha podido preparar. Tus respuestas siguen aquí");
  }
  return recommendPlan({ planId: current.data?.plan.planId ?? firstPlan.method,
    baseVersion: current.data?.plan.version, profile: profile.data, profileRev: profile.rev,
    interview: interview.data, references, timing });
}

function savedDraft(docs: Documents, id: string) {
  const draft = docs.drafts.get(id)?.data;
  return draft && draft.baseVersion === (docs.current.data?.plan.version ?? 0) ? draft : undefined;
}

export function MethodPlan({ bindBack }: { bindBack?: BindBack }) {
  const { target, state, go, client } = useMethod();
  const { run, enabled, busy, cancel } = useTask("Plan");
  const memory = useSyncExternalStore(
    useCallback(notify => observePendingPlanEdit(client, notify), [client]),
    () => currentPlanEdit(client), () => undefined);
  const [opening, setOpening] = useState<EditDestination>();
  const [docs, setDocs] = useState<Documents>();
  const [blockOpen, setBlockOpen] = useState(false);
  const [page, setPage] = useState<Page>("plan");
  const [interview, setInterview] = useState(empty);
  const [draft, setDraft] = useState<PlanDraft>();
  const [origin, setOrigin] = useState<PlanDraft>();
  const [replacing, setReplacing] = useState<"save" | "use" | "blocked">();
  const [editingSaved, setEditingSaved] = useState<PlanDraft>();
  const [dayId, select] = useState<string>();
  const [comparison, setComparison] = useState<Comparison>();
  const [dispute, setDispute] = useState<ConflictItem>();
  const [resumeEdit, setResumeEdit] = useState<Page>();
  const [attempt, setAttempt] = useState<DraftConflict>();
  const [update, setUpdate] = useState<{ docs: Documents; draft: PlanDraft }>();
  const conflicts = state.pending.filter(isPlanConflict);
  const [rec, setRec] = useState<Recommendation>();
  const [shorter, setShorter] = useState(false);
  const [timing, setTiming] = useState<PersonalTiming>({});
  const [message, setMessage] = useState("");
  const [problem, setProblem] = useState<Problem>();
  const returnTo = useRef<"plan" | "review" | null>(null);
  const resolution = useRef("");
  const [reload, setReload] = useState(0);
  const [fromEditor, setFromEditor] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const changedPage = useRef(false);
  const returning = useRef(false);
  const pendingVersions = state.pending.filter(op => op.kind === "POST /plans/{planId}/versions" &&
    (op.state === "uncertain" || op.state === "acknowledged"));
  const pendingDrafts = state.pending.filter(op => op.kind === "PUT /plans/{planId}/draft" &&
    (op.state === "uncertain" || op.state === "acknowledged" || op.state === "queued"));
  const { writable } = state;
  const current = docs?.current.data;
  const writing = !!busy && busy !== "read";
  const displayed = shorter && rec?.shorter ? rec.shorter : draft;
  const ownEdit = memory && sameData(memory.draft, displayed) ? memory : undefined;

  function remember(value: PlanDraft) {
    if (!docs || !draft || !origin || (memory && !ownEdit)) return;
    const basis = docs.drafts.get(value.planId);
    const protectedCopy = sameData(value, basis?.data) || (current && sameData(value, asDraft(current))) ||
      (attempt && sameData(value, attempt.local)) || (!editingSaved && !attempt && sameData(value, origin));
    const next = protectedCopy ? undefined : { draft: value, origin, attempt, dayId, basis: ownEdit?.basis ?? basis };
    if (!replacePlanEdit(client, memory, next)) return;
    setMessage("");
    setDraft(value);
  }

  function release(edit?: PlanEdit) {
    if (edit) replacePlanEdit(client, edit);
  }

  function visit(next: Page, notice = "") {
    changedPage.current = true;
    setPage(next);
    setBlockOpen(false);
    setReplacing(undefined);
    setUpdate(undefined);
    setProblem(undefined);
    setMessage(notice);
  }
  useLayoutEffect(() => {
    if (!enabled) return;
    // El diálogo devuelve el foco al origen salvo que se haya retirado por un cambio de acceso.
    const lostOrigin = returning.current && document.activeElement === document.body;
    returning.current = false;
    if (!changedPage.current && !lostOrigin) return;
    changedPage.current = false;
    const title = page === "plan" ? document.querySelector<HTMLElement>("[data-view-title]") :
      root.current?.querySelector<HTMLElement>("h2");
    (title ?? root.current)?.focus();
  });
  function compareConflict(op: ConflictItem, resume?: Page) {
    cancel();
    setResumeEdit(resume);
    setDispute(op);
    visit("resolve");
  }
  function failure(e: Problem) {
    if (e instanceof DraftUpdateRequired) {
      setProblem(undefined);
      setMessage("");
      setUpdate({ docs: e.docs, draft: e.draft });
    } else if (e instanceof PendingConflict && isPlanConflict(e.operation)) {
      compareConflict(e.operation);
    } else if (e instanceof PendingVersion) {
      // La orden ya salió. Leer el puntero deja accesible su consulta sin volver a activar el borrador.
      visit("plan");
      returnTo.current = "plan";
      setReload(n => n + 1);
    } else if (e.failure?.reason === "conflict") {
      visit("conflict", e.message === "Tu rutina ha cambiado desde esta propuesta" ? "" : e.message);
    } else {
      setMessage("");
      setProblem(e);
    }
  }

  function manual(source: Documents) {
    if (source.current.data) {
      const base = asDraft(source.current.data);
      return state.guest ? base : manualCopy(base);
    }
    const existing = savedDraft(source, firstPlan.manual);
    return existing ?? editDay(manualPlan(firstPlan.manual, 0, null), blankDay(crypto.randomUUID(), "Día 1", null));
  }

  function openEditor(value: PlanDraft, start: PlanDraft, source: Documents, retained?: DraftConflict) {
    const next = normalizePlanSchedule(value, source.current.data);
    setAttempt(retained);
    setDraft(next);
    setOrigin(start);
    setEditingSaved(sameData(value, source.drafts.get(value.planId)?.data) ? value : undefined);
    setRec(undefined);
    setShorter(false);
    setFromEditor(true);
    setComparison(undefined);
    visit("edit", retained ? "Tu intento sigue en este dispositivo. Revisa los ajustes antes de guardarlo." : "");
  }
  function edit(value: PlanDraft, start = value, source = docs, retained?: DraftConflict) {
    if (!source) return;
    if (memory) {
      if (sameData(memory.draft, value)) return resume(memory, source);
      setOpening({ seen: memory, source,
        valid: retained && (() => client.getSnapshot().pending.some(op => isPlanConflict(op) &&
          op.opId === retained.opId && op.rev === retained.rev && op.resourceId === retained.resourceId)),
        open: fresh => {
          setDocs(fresh);
          setInterview(fresh.interview.data ?? empty);
          openEditor(value, start, fresh, retained);
        } });
      return;
    }
    openEditor(value, start, source, retained);
  }
  function resume(edit: PlanEdit, source: Documents) {
    if (currentPlanEdit(client) !== edit) return;
    const retained = edit.attempt && client.getSnapshot().pending.some(op => isPlanConflict(op) &&
      op.opId === edit.attempt?.opId && op.rev === edit.attempt.rev) ? edit.attempt : undefined;
    openEditor(edit.draft, edit.origin, source, retained);
    select(edit.dayId);
    setEditingSaved(edit.basis?.data ?? undefined);
  }
  function showRecommendation(source: Documents) {
    try {
      const proposed = recommend(source, timing);
      setAttempt(undefined);
      setRec(proposed);
      setDraft(proposed.draft);
      setOrigin(proposed.draft);
      setEditingSaved(undefined);
      setShorter(false);
      setFromEditor(false);
      visit("preview");
    } catch { visit("failed"); }
  }

  function showReview(source: Documents, value?: PlanDraft) {
    const base = source.current.data;
    if (!base) return visit("plan");
    const stored = value ?? savedDraft(source, base.plan.planId);
    setAttempt(undefined);
    setDraft(stored);
    setRec(undefined);
    setShorter(false);
    setComparison(stored ? comparisonFor(base, stored, source, value ? origin : undefined) : undefined);
    visit("review");
  }

  function finishConflict(result: PlanConflict, updated?: Documents) {
    if (attempt?.opId === result.opId) setAttempt(undefined);
    setDispute(undefined);
    if (resumeEdit) {
      visit(resumeEdit, "Se ha quitado solo el intento en conflicto. Tu edición sigue aquí.");
      setResumeEdit(undefined);
      return;
    }
    setComparison(undefined);
    setRec(undefined);
    setEditingSaved(undefined);
    // Un borrador guardado antes de la disputa no es una edición nueva al cambiar la cuenta.
    if (draft && (sameData(draft, docs?.drafts.get(draft.planId)?.data) ||
      (result.kind === "PUT /plans/{planId}/draft" && sameData(draft, result.local)))) setDraft(undefined);
    if (!updated) {
      resolution.current = "Se ha quitado el intento de este dispositivo. Lo guardado en tu cuenta sigue igual.";
      returnTo.current = "plan";
      setDocs(undefined);
      setReload(n => n + 1);
      setPage("plan");
      return;
    }
    setDocs(updated);
    const session = updated.interview.data ?? empty;
    setInterview(session);
    if (result.kind === "PUT /interview") {
      setInterview(revisitAnswers(session, result.local));
      return visit("question", "Revisa las respuestas de tu cuenta. Tu cambio aún no se ha guardado.");
    }
    const base = updated.current.data;
    if (result.kind === "PUT /plans/{planId}/draft" && sameBase(result.local, base)) {
      edit(result.local, result.local, updated);
      setMessage("Estás revisando tu intento. El borrador de la cuenta sigue igual.");
    } else if (base) {
      showReview(updated);
      setMessage("Revisa la rutina vigente. No se ha aplicado ningún cambio.");
    } else {
      visit("plan", "No hay una rutina vigente. Revisa los borradores antes de continuar.");
    }
  }

  const load = useEffectEvent(() => {
    if (!enabled) return;
    cancel();
    void run("read", async v => {
      const seen = currentPlanEdit(client);
      const value = await loadDocuments(v).catch(error => {
        v.check();
        if (error instanceof AgendaProblem && error.failure?.reason === "stale") return loadDocuments(v);
        throw error;
      });
      v.check();
      const session = value.interview.data ?? empty;
      const pendingEdit = currentPlanEdit(client);
      if (pendingEdit && pendingEdit === seen && (sameData(value.drafts.get(pendingEdit.draft.planId)?.data, pendingEdit.draft) ||
        (value.current.data && sameData(asDraft(value.current.data), pendingEdit.draft)))) release(pendingEdit);
      setDocs(value);
      setProblem(undefined);
      setInterview(session);
      const restorePage = returnTo.current;
      returnTo.current = null;
      if (!writable || pendingEdit || restorePage === "plan" || pendingVersions.length || pendingDrafts.length || conflicts.length) {
        const notice = resolution.current;
        resolution.current = "";
        return visit("plan", notice);
      }
      if (restorePage === "review") return showReview(value);
      if (target === "plan-entrevista") {
        if (session.step === "done") showRecommendation(value);
        else visit("question");
      } else if (target === "plan-manual") {
        const previous = draft?.origin === "manual" && draft.baseVersion === (value.current.data?.plan.version ?? 0)
          && !value.current.data && sameData(value.drafts.get(draft.planId), docs?.drafts.get(draft.planId));
        edit(previous ? draft : manual(value), undefined, value);
      } else if (target === "plan-revision" && value.current.data) {
        showReview(value);
      } else {
        visit("plan");
      }
    }, failure);
  });
  useEffect(() => { load(); }, [enabled, client, target, reload]);
  const outdated = !!docs && docs.agendaRevision !== state.agendaRevision && !blockOpen;
  // Una reserva puede cambiar sin cambiar la versión. Una edición en curso conserva su base observada.
  const reloadAgenda = useEffectEvent(() => {
    if (!docs) return;
    void run("read", async v => {
      const current = await v.readPlan();
      v.check();
      if (!validAgenda(current)) throw new AgendaProblem();
      if (current.rev !== docs.current.rev || !sameData(current.data, docs.current.data)) {
        const updated = await loadDocuments(v);
        v.check();
        setDocs(updated);
        setInterview(updated.interview.data ?? empty);
      } else {
        setDocs({ ...docs, current, agendaRevision: v.revision() });
      }
    }, error => {
      if (error.failure?.reason === "stale" && state.agendaRevision !== client.getSnapshot().agendaRevision) return;
      setProblem(error);
    });
  });
  useEffect(() => {
    if (enabled && page === "plan" && outdated && !problem && !busy) reloadAgenda();
  }, [enabled, page, outdated, busy, problem]);

  function checkOperation(op: Operation) {
    void run(op.opId, async v => {
      const current = client.getSnapshot().pending.find(row => row.opId === op.opId && row.rev === op.rev);
      if (!current || !client.operations) return;
      const result = await v.read(client.operations.check({ opId: current.opId, rev: current.rev }));
      v.check();
      if (result.opId !== op.opId || result.resourceId !== op.resourceId) return;
      const updated = await loadDocuments(v);
      v.check();
      setDocs(updated);
      setInterview(updated.interview.data ?? empty);
      setProblem(undefined);
      setMessage(result.state === "confirmed" ? (op.kind === "PUT /plans/{planId}/draft" ?
        "Borrador comprobado." : "Versión comprobada.") : "Aún no se ha podido confirmar la solicitud.");
    }, failure);
  }

  function previous(value = interview) {
    cancel();
    const step = priorSteps(value).at(-1);
    setInterview({ ...value, step: step ?? "level" });
    visit(step ? "question" : "plan");
  }
  function back() {
    cancel();
    if (page === "answers" && rec) return visit("preview");
    if (page === "preview" && shorter) { setShorter(false); return visit("preview"); }
    if (page === "preview" && fromEditor) return visit("edit");
    if (page === "preview" && rec) return previous({ ...interview, step: "done" });
    if (page === "review" && comparison?.proposalRev) {
      const review = docs && comparisonFor(comparison.base, comparison.draft, docs);
      setComparison(review ? { ...review, selected: comparison.selected } : undefined);
      return visit("review");
    }
    visit("plan");
  }
  useBack(enabled ? bindBack : undefined, page !== "question" && page !== "edit" && page !== "plan" &&
    page !== "resolve" ? back : undefined);

  if (!enabled) return <AccessNotice />;
  const anchor = target === "plan-entrevista" || target === "plan-manual" || target === "plan-revision" ? target : undefined;
  const pending = <>{conflicts.map(op => {
    const title = attemptTitle(op, conflicts);
    return <div key={op.opId} className={s.panel}>
      <h3>{title} · En conflicto</h3>
      <p>Tu intento sigue en este dispositivo. Compáralo con la versión de tu cuenta.</p>
      <Action aria-label={"Comparar versiones · " + title} onClick={() => compareConflict(op)}>
        Comparar versiones</Action>
    </div>;
  })}{state.pending.some(importedConflict) && <ImportNotice/>}</>;
  if (page === "resolve" && dispute) return <section id={anchor} tabIndex={-1} className={s.surface} ref={root}>
    <PlanConflictView key={dispute.opId} operation={dispute} fromEdit={!!resumeEdit} bindBack={bindBack} resolved={finishConflict}
      editAttempt={(selected, fresh) => {
        setDispute(undefined);
        setDocs(fresh);
        visit("plan");
        edit(selected.local, selected.local, fresh, selected);
      }}
      back={() => {
        setDispute(undefined);
        if (resumeEdit) {
          setResumeEdit(undefined);
          return visit(resumeEdit);
        }
        visit("plan");
        returnTo.current = "plan";
        setReload(n => n + 1);
      }}/>
  </section>;
  if (!docs) return <section id={anchor} tabIndex={-1} className={s.surface}>
    {problem && memory && <LossNotice/>}
    {pending}
    {problem ? <><p role="status">{problem.message}</p>
      <Action primary={problem instanceof AgendaProblem} waiting={busy === "read" && "Consultando…"}
        onClick={() => setReload(n => n + 1)}>{problem instanceof AgendaProblem ? "Reintentar" : "Volver a leer"}</Action></> :
      <p>Consultando tu rutina…</p>}
  </section>;
  const source = docs;
  const blockedDraft = state.pending.find(op => op.kind === "PUT /plans/{planId}/draft" &&
    op.resourceId === displayed?.planId);
  const replacingDraft = replacing && displayed && savedDraft(source, displayed.planId);
  const availability = availableFor(source, displayed, !state.guest);
  const advanced = (source.profile.data?.level ?? answered(availability, "level")) === "advanced";
  const detailed = source.profile.data?.detail === "detailed";
  const stored = Array.from(source.drafts.keys()).flatMap(id => {
    const row = savedDraft(source, id);
    return row && (!current || !sameData(row, asDraft(current))) ? [row] : [];
  });
  const uncommitted = draft && !sameData(source.drafts.get(draft.planId)?.data, draft) &&
    (!current || !sameData(draft, asDraft(current))) && draft.baseVersion === (current?.plan.version ?? 0);
  const hasChanges = !!memory || !!uncommitted || stored.length > 0;
  const entries = agenda(source.current);
  const next = entries.find(row => !row.status);
  const issues = displayed ? planRestrictions(displayed, availability) : [];
  const calendarIssue = displayed && scheduleConflict(normalizePlanSchedule(displayed, current));
  if (calendarIssue) issues.unshift(calendarIssue + " Corrige el día antes de continuar.");
  if (displayed && !displayed.days.some(d => d.slots.some(row => row.kind === "work"))) {
    issues.push("Añade al menos una serie de trabajo.");
  }

  function proceed(value: Interview, action: "manual" | "previous" | "next") {
    if (action === "previous") return previous(value);
    setProblem(undefined);
    void run(action, async v => {
      let updated = await saveAnswers(v, source, value);
      v.check();
      setDocs(updated);
      setInterview(value);
      if (action === "manual") {
        edit(draft?.origin === "manual" ? draft : manual(updated), undefined, updated);
      } else if (value.step === "done") {
        try {
          updated = await prepareProfile(v, updated, value);
        } catch (error) {
          v.check();
          if (error instanceof Problem && error.failure?.reason !== "conflict") return visit("failed");
          throw error;
        }
        v.check();
        setDocs(updated);
        showRecommendation(updated);
        const invalid = Object.entries(value.answers).filter(([, answer]) => answer.state === "invalidated")
          .map(([key]) => stepNames[key as InterviewStep]);
        if (invalid.length) setMessage("Han dejado de aplicarse estas respuestas · " + invalid.join(", "));
      } else {
        visit("question");
      }
    }, failure);
  }

  function saveDraft(use: boolean, replace = false) {
    if (!displayed) return;
    if (memory && !ownEdit) return edit(displayed);
    if (attempt) {
      setMessage("");
      setUpdate({ docs: source, draft: displayed });
      return;
    }
    const existing = savedDraft(source, displayed.planId);
    if (blockedDraft) return setReplacing("blocked");
    if (ownEdit && displayed.origin === "method" && !sameData(ownEdit.basis, source.drafts.get(displayed.planId))) {
      setUpdate({ docs: source, draft: displayed });
      return;
    }
    if (!replace && existing && ![origin, editingSaved, displayed].some(row => sameData(existing, row)) &&
      (!current || !sameData(existing, asDraft(current)))) {
      setReplacing(use ? "use" : "save");
      return;
    }
    setReplacing(undefined);
    setProblem(undefined);
    setMessage("");
    const shown = displayed;
    void run(use ? "use" : "save", async v => {
      const saved = await persist(v, source, shown);
      v.check();
      release(ownEdit);
      setDocs(saved);
      setEditingSaved(shown);
      if (!use) {
        setMessage("Borrador guardado. La rutina vigente sigue igual.");
        return;
      }
      if (current) return showReview(saved, shown);
      const accepted = await accept(v, saved, shown, timing);
      v.check();
      setDocs(accepted);
      setDraft(undefined);
      setRec(undefined);
      visit("plan", "Rutina aceptada.");
    }, error => {
      if ((error instanceof PendingConflict || error instanceof PendingDraft) &&
        error.operation.kind === "PUT /plans/{planId}/draft" && error.operation.resourceId === shown.planId &&
        client.getSnapshot().pending.some(op => op.opId === error.operation.opId && op.rev === error.operation.rev)) {
        release(ownEdit);
        if (error instanceof PendingDraft) return visit("plan");
      }
      failure(error);
    });
  }
  function useWhole() {
    if (!comparison) return;
    setProblem(undefined);
    void run("whole", async v => {
      const result = await accept(v, source, comparison.draft, timing);
      v.check();
      setDocs(result);
      setDraft(undefined);
      setComparison(undefined);
      visit("plan", "Rutina aceptada.");
    }, failure);
  }

  function apply(rejectAll = false) {
    if (!comparison) return;
    setProblem(undefined);
    const shown = rejectAll ? { ...comparison, selected: [] } : comparison;
    if (!shown.proposalRev) {
      void run("compare", async v => {
        const proposed = await propose(v, source, shown);
        v.check();
        setComparison(proposed);
        visit("review");
      }, failure);
      return;
    }
    void run(rejectAll ? "reject" : "decide", async v => {
      const result = await decide(v, source, shown, timing);
      v.check();
      setDocs(result);
      setComparison(undefined);
      setDraft(undefined);
      setRec(undefined);
      const count = shown.selected.length;
      const duration = result.current.data?.timeBudget?.declaredMinutes;
      const sameTime = duration && duration === shown.base.timeBudget?.declaredMinutes;
      visit("plan", count ? count + (count === 1 ? " cambio aplicado." : " cambios aplicados.") +
        (sameTime ? " Tus sesiones siguen siendo de " + duration + " minutos." :
          duration ? " Tus sesiones pasan a " + duration + " minutos." : "") : "Todo sigue igual");
    }, failure);
  }

  function ask(step: InterviewStep) {
    setInterview({ ...interview, step });
    visit("question");
  }

  function updateTiming(value: PersonalTiming) {
    if (problem instanceof ActivationFailure) setProblem(undefined);
    setTiming(value);
    if (rec) {
      const proposed = recommend(source, value);
      setRec(proposed);
      setDraft(proposed.draft);
      if (!proposed.shorter) setShorter(false);
    }
    setMessage("Estimación actualizada.");
  }

  const activationFailed = state.guest && problem instanceof ActivationFailure;
  const notice = <>
    {memory && (page === "plan" || ((page === "edit" || page === "preview") && ownEdit)) &&
      <LossNotice behindSheet={!!update}/>}
    <p className={s.status} role="status">{message}</p>
    {problem && !activationFailed && <div className={s.alert}><p role="alert">{problem.message}
      {page === "question" && " Si sales ahora, podrías perder los cambios sin guardar."}</p>
      <Action primary={problem instanceof AgendaProblem} onClick={() => setReload(n => n + 1)}>
        {problem instanceof AgendaProblem ? "Reintentar" : "Volver a leer"}</Action></div>}
  </>;
  return <section id={anchor} tabIndex={-1} className={s.surface} ref={root}>
    <div className={s.stack} onClickCapture={e => {
      if (writing && (e.target as Element).closest("button")) { e.preventDefault(); e.stopPropagation(); }
    }}>
      {page !== "preview" && page !== "edit" && notice}
      {opening && <PlanEditPrompt destination={opening} bindBack={bindBack} close={fresh => {
        returning.current = true;
        setOpening(undefined);
        if (fresh) {
          setDocs(fresh);
          setInterview(fresh.interview.data ?? empty);
        }
      }}/>}
      {replacing && (blockedDraft || replacing === "blocked") ? <Sheet title="Revisa el guardado anterior" bindBack={bindBack}
        close={() => setReplacing(undefined)}>
        {!blockedDraft ? <p>El intento ha cambiado. Tu edición sigue aquí. Vuelve a revisar el borrador.</p> : <>
          <p>Tu edición sigue aquí. Revisa primero el intento pendiente de esta rutina.</p>
          {isPlanConflict(blockedDraft) ? <Action onClick={() => compareConflict(blockedDraft, page)}>
            Comparar versiones · {attemptTitle(blockedDraft, conflicts)}</Action> :
            <p>Comprueba el guardado en {importedConflict(blockedDraft) ? "Perfil, Ajustes, Tu cuenta" : "Plan"}.</p>}
        </>}
        <Action onClick={() => setReplacing(undefined)}>Volver a mi edición</Action>
      </Sheet> : replacingDraft && <Sheet title="Ya tienes un borrador guardado" bindBack={bindBack}
        close={() => setReplacing(undefined)}>
        <p>Revisa el borrador anterior antes de sustituirlo por el que tienes en pantalla.</p>
        <details><summary>Borrador anterior</summary>
          <Contents plan={replacingDraft}/></details>
        <Action data-first onClick={() => setReplacing(undefined)}>Conservar borrador</Action>
        <Action onClick={() => saveDraft(replacing === "use", true)}>Sustituir borrador y continuar</Action>
      </Sheet>}
      {!writable && <p>Solo consulta. Tus cambios no se aplicarán.</p>}
      {page === "plan" && <>
        {state.active && <Action primary onClick={() => go("Sesión")}>Reanudar sesión</Action>}
        {pending}
        {[...pendingVersions, ...pendingDrafts].map(op => <div key={op.opId} className={s.panel}>
          {op.kind === "PUT /plans/{planId}/draft" ? <p role="status">Falta confirmar el guardado del borrador.</p> :
            <p>{op.state === "acknowledged" ? "Solicitud recibida. Falta comprobar la versión." :
              "Falta confirmar la solicitud de cambio de rutina."}</p>}
          {client.operations && <Action waiting={busy === op.opId && "Comprobando…"}
            onClick={() => checkOperation(op)}>Comprobar ahora</Action>}
        </div>)}
        {hasChanges && writable && <div className={s.panel}>
          <h2 tabIndex={-1}>Tienes cambios sin aplicar</h2>
          {memory ? <Action onClick={() => resume(memory, source)}>Continuar edición</Action> :
            uncommitted && draft && !blockedDraft && <Action onClick={() => edit(draft, origin, source, attempt)}>
              Continuar edición</Action>}
          {stored.map(value => <Action key={value.planId} onClick={() => edit(value)}>
            {value.origin === "manual" ? "Abrir borrador manual" : "Abrir borrador recomendado"}</Action>)}
        </div>}
        {current ? <>
          <h2 tabIndex={-1}>Rutina vigente · Versión {current.plan.version}</h2>
          {outdated ? <p>Consultando tu agenda…</p> : next ? <p>Próxima cita · {next.day.name} · {next.flexible && "Fecha sugerida · "}
            {formatDate(next.occurrence.date)}</p> : <p>No quedan citas disponibles en esta tanda.</p>}
          {!outdated && entries.filter(row => row.status && row.status !== "Sesión guardada" && row.status !== "Anulada")
            .map(({ occurrence, day, status }) => {
              const pending = state.pending.find(op => op.kind === "POST /closures" && !importedConflict(op) &&
                op.frozen?.start.occurrenceId === occurrence.occurrenceId);
              const date = pending?.frozen?.start.habitDate;
              return <p key={occurrence.occurrenceId}>{day.name} · {date ? formatDate(date, true) :
                formatDate(occurrence.date)} · {status}</p>;
            })}
          <Contents plan={current} timing={timing} detailed={detailed}
            action={<Action primary={!state.active} onClick={() => go("Hoy")}>Volver a Hoy</Action>}/>
          {writable && <div className={s.row}>
            <Action aria-disabled={outdated} onClick={() => edit(savedDraft(source, current.plan.planId) ?? asDraft(current))}>Editar</Action>
            <Action aria-disabled={outdated} onClick={() => showReview(source)}>Revisar rutina</Action>
          </div>}
        </> : <>
          {!hasChanges && <h2 tabIndex={-1}>Aún no tienes rutina</h2>}
          {writable && <Action onClick={() => edit(manual(source))}>Crear la mía</Action>}
        </>}
        {current && <BlockActions place="Plan" shown={outdated ? undefined : current} reviewing={setBlockOpen} timing={timing} bindBack={bindBack}
          unsaved={!!memory || !!uncommitted} done={(result, message) => {
            setDocs(result);
            setDraft(undefined);
            visit("plan", message);
          }}/>}
        {writable && <Action primary={!current && !state.active} onClick={() => {
          if (interview.step === "done") showRecommendation(source);
          else visit("question");
        }}>{interview.step === "done" ? "Ver mi propuesta" : source.interview.rev ?
          "Continuar entrevista" : "Preparar mi rutina"}</Action>}
        {!!source.interview.rev && writable && <Action onClick={() => visit("answers")}>Cambiar respuestas</Action>}
      </>}
      {page === "question" && interview.step !== "done" &&
        <Question key={interview.step} step={interview.step} interview={interview} profile={source.profile.data}
          references={source.references} addReference={row => setDocs({ ...source, references: [row, ...source.references] })}
          proceed={proceed} busy={writing ? busy : ""} bindBack={bindBack}/>}
      {page === "answers" && <>
        <h2 tabIndex={-1}>Cambiar respuestas</h2>
        {priorSteps({ ...interview, step: "done" }).map(key => <Action key={key} onClick={() => ask(key)}>
          Cambiar {stepNames[key]}</Action>)}
        {nextStep(interview.answers) !== "done" && <Action onClick={() => ask(nextStep(interview.answers) as InterviewStep)}>
          Continuar entrevista</Action>}
        <Action onClick={back}>Atrás</Action>
      </>}
      {page === "edit" && draft && <Editor draft={draft} dayId={dayId} select={select}
        update={remember}
        answers={availability} advanced={advanced} timing={timing} setTiming={updateTiming}
        notice={notice} save={() => saveDraft(false)} preview={() => visit("preview")} back={back} bindBack={bindBack} saving={busy === "save"}/>}
      {page === "preview" && displayed && <Preview draft={displayed} detailed={detailed} notice={notice} action={choice => {
        if (choice === "edit") edit(displayed, origin, source, attempt);
        if (choice === "save" || choice === "use") saveDraft(choice === "use");
        if (choice === "manual") edit(manual(source));
        if (choice === "short" || choice === "original") { setShorter(choice === "short"); visit("preview"); }
        if (choice === "answers") visit("answers");
        if (choice === "back") back();
      }} timing={timing} setTiming={updateTiming} busy={busy} shorter={shorter}
        activationFailed={activationFailed} recommendation={rec} references={source.references} issues={issues}/>}
      {page === "review" && current && <Review comparison={comparison} timing={timing} activationFailed={activationFailed} change={selected => {
        if (!writing && comparison) setComparison({ ...comparison, selected });
      }} apply={() => apply()} reject={() => apply(true)} useWhole={useWhole} busy={busy} back={back} edit={() => edit(comparison?.draft ?? asDraft(current))}/>}
      {page === "conflict" && <>
        <h2 tabIndex={-1}>Tu rutina ha cambiado desde esta propuesta</h2>
        {pending}
        <p>Revisa la versión vigente y el borrador antes de decidir. No se ha aplicado una parte por separado.</p>
        {draft && <details><summary>Lo que estaba editando</summary><Contents plan={draft} timing={timing}/></details>}
        <Action onClick={() => { returnTo.current = "plan"; setReload(n => n + 1); }}>Conservar mi rutina</Action>
        <Action primary onClick={() => { returnTo.current = "review"; setReload(n => n + 1); }}>Revisar de nuevo</Action>
      </>}
      {page === "failed" && <>
        <h2 tabIndex={-1}>No se ha podido preparar. Tus respuestas siguen aquí</h2>
        <Action onClick={() => edit(manual(source))}>Crear la mía</Action>
        <Action primary onClick={() => proceed(interview, "next")}>Reintentar</Action>
      </>}
      {update && <DraftUpdate {...update} unsaved={!!ownEdit} attempt={attempt} bindBack={bindBack} cancel={() => setUpdate(undefined)}
        reread={(fresh, latest) => {
          setUpdate({ docs: fresh, draft: update.draft });
          setAttempt(latest);
        }}
        pending={(error, protectedCopy) => {
          setAttempt(undefined);
          if (protectedCopy) release(ownEdit);
          if (error instanceof PendingConflict) return failure(error);
          const waiting = client.getSnapshot().pending.some(op => op.kind === "PUT /plans/{planId}/draft" &&
            op.resourceId === update.draft.planId);
          visit("plan", waiting ? "" : error.message);
        }}
        saved={(fresh, value) => {
          release(ownEdit);
          setDocs(fresh);
          setInterview(fresh.interview.data ?? empty);
          if (page === "review" && current) {
            const review = comparisonFor(current, value, fresh);
            setComparison(comparison && !comparison.proposalRev ?
              { ...review, selected: comparison.selected } : review);
            setDraft(value);
            visit("review", "Borrador actualizado. Vuelve a comparar los cambios.");
          } else {
            openEditor(value, origin ?? value, fresh);
            setMessage("Borrador actualizado. La rutina vigente sigue igual.");
          }
        }}/>}
    </div>
  </section>;
}
