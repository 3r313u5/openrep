import { useLayoutEffect, useRef, useState } from "react";
import { useMethod } from "@/components/navigation/MethodContext";
import type { ConflictComparison } from "@/lib/method-client/types";
import type { PlanDraft } from "@/lib/method/contracts";
import { EQUIPMENT_LABELS } from "@/lib/training-exercises";
import { type DraftConflict, isPlanConflict, withCurrentProfile } from "./conflicts";
import { type Documents, DraftUpdateRequired, persist, readDraftInputs } from "./documents";
import { budgetText, sameData } from "./model";
import { Contents } from "./Preview";
import { Action, type BindBack, changed, PendingConflict, Problem, Sheet, useTask } from "./ui";
import s from "./Method.module.css";

type Props = {
  draft: PlanDraft;
  docs: Documents;
  attempt?: DraftConflict;
  bindBack?: BindBack;
  cancel: () => void;
  saved: (docs: Documents, draft: PlanDraft) => void;
  pending: (problem: Problem) => void;
  reread: (docs: Documents, attempt?: DraftConflict) => void;
};

export function DraftUpdate({ draft, docs, attempt, bindBack, cancel, saved, pending, reread }: Props) {
  const { state, client } = useMethod();
  const { run, busy, cancel: stop } = useTask("Plan");
  const [notice, setNotice] = useState("");
  const [error, fail] = useState("");
  const result = useRef<HTMLParagraphElement>(null);
  const remote = docs.drafts.get(draft.planId)!;
  const profile = docs.profile.data;
  const other = remote.data && !sameData(draft, remote.data) ? remote.data : null;
  const conflict = client.operations;
  const operation = state.pending.find(row => row.kind === "PUT /plans/{planId}/draft" && row.resourceId === draft.planId);
  const blocked = attempt ? !operation || operation.opId !== attempt.opId || operation.rev !== attempt.rev ||
    !isPlanConflict(operation) || !attempt.choices.includes("edit") : !!operation;
  const available = !!profile && !!docs.profile.rev && docs.profile.rev >= (draft.profileRev ?? 0);

  useLayoutEffect(() => {
    if ((error || notice) && !busy) result.current?.focus();
  }, [busy, error, notice]);

  function close() {
    stop();
    cancel();
  }

  function submit(readOnly: boolean) {
    if (busy || !state.writable || blocked) return;
    void run(readOnly ? "read" : "update", async v => {
      fail("");
      setNotice("");
      const next = readOnly ? undefined : withCurrentProfile(draft, docs.profile.rev);
      if (next && !attempt) {
        const updated = await persist(v, docs, next);
        v.check();
        return saved(updated, next);
      }

      let latest = attempt;
      if (attempt) {
        if (!conflict) throw changed();
        v.check(true);
        if (next) {
          const outcome = await v.read(conflict.replaceDraft(attempt, next, v.current));
          v.check();
          if (outcome.status === "submitted") {
            const op = outcome.operation;
            if (op.state === "conflict") throw new PendingConflict(op);
            if (op.state !== "confirmed") {
              return pending(new Problem("Falta confirmar el nuevo borrador. Comprueba su estado en Plan."));
            }
            const updated = await readDraftInputs(v, docs, next);
            v.check();
            const stored = updated.drafts.get(next.planId)!;
            if (stored.rev !== remote.rev + 1 || !sameData(stored.data, next)) throw changed();
            return saved(updated, next);
          }
          latest = checked(outcome.comparison);
        } else {
          latest = checked(await v.read(conflict.compare({ opId: attempt.opId, rev: attempt.rev }, v.current)));
        }
      }
      const updated = await readDraftInputs(v, docs, draft);
      v.check();
      if (latest && !sameData(latest.current, updated.drafts.get(draft.planId))) throw changed();
      reread(updated, latest);
      setNotice("Revisa los datos actuales y vuelve a elegir. No se ha enviado el borrador.");
    }, problem => {
      if (problem instanceof DraftUpdateRequired) {
        reread(problem.docs);
        setNotice("Han cambiado tus datos. Revisa los ajustes y vuelve a elegir.");
        return;
      }
      const live = client.getSnapshot().pending.find(row => row.kind === "PUT /plans/{planId}/draft" &&
        row.resourceId === draft.planId);
      if (problem instanceof PendingConflict || live?.opId !== attempt?.opId) {
        return pending(problem instanceof PendingConflict ? problem :
          new Problem("Comprueba en Plan qué borrador se ha guardado antes de continuar."));
      }
      fail("No se ha podido confirmar el guardado. Conservas tu edición. Vuelve a consultar antes de elegir.");
    });
  }

  function checked(value: ConflictComparison) {
    if (!attempt || value.kind !== attempt.kind || value.opId !== attempt.opId ||
      value.rev !== attempt.rev || value.imported || value.resourceId !== draft.planId ||
      !sameData(value.local, attempt.local)) throw changed();
    return value;
  }

  return <Sheet title="Actualizar el borrador" bindBack={bindBack} close={close}>
    <p>Se conservan los ejercicios, el orden y tus valores. Solo se guardará el borrador. Tu rutina seguirá igual.</p>
    {profile && available ? <div className={s.group}>
      <strong>Ajustes actuales · Perfil {docs.profile.rev}</strong>
      <p>{profile.level === "advanced" ? "Avanzado" : "Principiante"} · Vista {profile.detail === "detailed" ? "detallada" : "sencilla"}</p>
      <p>{budgetText(profile.timeBudget)}</p>
      <p>Material · {profile.equipment?.map(id => EQUIPMENT_LABELS[id]).join(", ") || "Sin indicar"}</p>
    </div> : <p>No se pudo verificar tu perfil actual.</p>}
    {other && <details><summary>Borrador de la cuenta · Revisión {remote.rev}</summary>
      <Contents plan={other}/></details>}
    <details><summary>Tu edición · Perfil {draft.profileRev}</summary><Contents plan={draft}/></details>
    {other && <p>Guardar sustituye el borrador de la cuenta por tu edición completa.</p>}
    {attempt && <p>Tu intento se sustituirá por un nuevo guardado.</p>}
    {(error || notice) && <p ref={result} tabIndex={-1} role={error ? "alert" : "status"}
      className={error ? s.alert : s.status}>{error || notice}</p>}
    {blocked && !busy ? <p>Ha cambiado el intento. Vuelve a Plan para comprobar su estado.</p> :
      state.writable && (error || !available ?
        <Action primary waiting={busy === "read" && "Consultando…"} onClick={() => submit(true)}>Volver a consultar</Action> :
        <Action primary waiting={busy === "update" && "Guardando…"} onClick={() => submit(false)}>
          Guardar borrador actualizado</Action>)}
    <Action onClick={close}>Cancelar</Action>
  </Sheet>;
}
