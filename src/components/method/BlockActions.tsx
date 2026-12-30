import { useLayoutEffect, useRef, useState } from "react";
import { useMethod } from "@/components/navigation/MethodContext";
import type { PlanVersion } from "@/lib/method/contracts";
import { normalizePlanSchedule, scheduleConflict } from "@/lib/method/agenda";
import type { PersonalTiming } from "@/lib/method/plan";
import { accept, loadDocuments, persist, restore, type Documents } from "./documents";
import { asDraft, sameData } from "./model";
import { Contents } from "./Preview";
import { Action, type BindBack, changed, Sheet, useTask } from "./ui";
import s from "./Method.module.css";

type ReviewBlock = { docs: Documents; current: PlanVersion; previous?: PlanVersion };

export function BlockActions({ place, shown, timing = {}, bindBack, done, unsaved, reviewing }: {
  place: "Hoy" | "Plan";
  shown?: PlanVersion;
  timing?: PersonalTiming;
  bindBack?: BindBack;
  done: (value: Documents, message: string) => void;
  unsaved?: boolean;
  reviewing?: (open: boolean) => void;
}) {
  const { go, state } = useMethod();
  const { enabled, run, cancel, busy } = useTask(place);
  const [review, setReview] = useState<ReviewBlock>();
  const [problem, setProblem] = useState("");
  const recovery = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (problem && review && enabled) recovery.current?.querySelector("button")?.focus();
  }, [enabled, problem, review]);

  function close() {
    cancel();
    reviewing?.(false);
    setProblem("");
    setReview(undefined);
  }
  function show(restore: boolean) {
    if (!shown) return;
    setProblem("");
    void run(restore ? "previous" : "renew", async v => {
      const docs = await loadDocuments(v);
      v.check(true);
      const current = docs.current.data;
      if (!current || !sameData(current, shown)) throw changed();
      const previous = restore ? (await v.read(v.records.version({
        planId: current.plan.planId, version: current.plan.version - 1,
      }))).data : undefined;
      v.check(true);
      if (restore && (!previous || previous.plan.planId !== current.plan.planId ||
        previous.plan.version !== current.plan.version - 1)) throw changed();
      reviewing?.(true);
      setReview({ docs, current, previous: previous ?? undefined });
    }, error => setProblem(error.message));
  }

  if (!enabled || !state.writable) return null;
  const actions = shown && <div className={s.group}>
    {!review && problem && <p role="alert" className={s.alert}>{problem}</p>}
    {unsaved ? <p>Guarda la edición antes de continuar con otra tanda.</p> : <>
      <Action waiting={busy === "renew" && "Consultando…"} onClick={() => show(false)}>Continuar con otra tanda</Action>
      {place === "Plan" && shown.plan.version > 1 &&
        <Action waiting={busy === "previous" && "Consultando…"} onClick={() => show(true)}>Recuperar versión anterior</Action>}
    </>}
  </div>;
  if (!review) return actions;

  const { docs, current, previous } = review;
  const stored = docs.drafts.get(current.plan.planId)!.data;
  const draft = stored?.baseVersion === current.plan.version ? stored : asDraft(current);
  const edited = !sameData(asDraft(current), draft);
  const candidate = normalizePlanSchedule(previous ?? draft, current);
  const conflict = scheduleConflict(candidate);
  const blocked = conflict || (previous && edited);
  const confirm = () => {
    if (blocked || busy) return;
    setProblem("");
    void run("confirm", async v => {
      const result = previous ? await restore(v, docs, previous) :
        await accept(v, await persist(v, docs, draft), draft, timing, true);
      v.check();
      setReview(undefined);
      reviewing?.(false);
      done(result, previous ? "Versión recuperada. Se mantiene la tanda." : "Nueva tanda preparada.");
    }, error => setProblem(error.message));
  };
  return <>{actions}<Sheet title={previous ? "Recuperar versión " + previous.plan.version : "Revisar la nueva tanda"}
    bindBack={bindBack} close={close}>
    <p>{previous ? "La versión recuperada conservará tus citas y las sesiones anteriores." :
      "Se crearán citas para otras cuatro semanas. Tus sesiones y cierres pendientes se conservarán."}</p>
    {edited && <p className={s.accent}>{previous ? "Hay un borrador sin aplicar. Revísalo antes de recuperar una versión." :
      "La nueva tanda incluirá los cambios de este borrador."}</p>}
    {(edited || previous) && <details><summary>Rutina vigente · Versión {current.plan.version}</summary>
      <Contents plan={current} timing={timing}/></details>}
    <Contents plan={candidate} timing={timing}/>
    {conflict && <p className={s.alert}>{conflict} Revisa los días antes de continuar.</p>}
    {problem && <p role="alert" className={s.alert}>{problem}</p>}
    <div ref={recovery} className={s.group}>
      <Action onClick={close}>Conservar mi rutina</Action>
    </div>
    {(blocked || edited || problem) && <Action onClick={() => { close(); go("Plan", "plan-revision"); }}>
      Revisar cambios</Action>}
    {!blocked && !problem && <Action primary waiting={busy === "confirm" && "Comprobando…"} onClick={confirm}>
      {previous ? "Recuperar esta versión" : "Confirmar nueva tanda"}</Action>}
  </Sheet></>;
}
