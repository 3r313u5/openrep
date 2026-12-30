import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { useMethod } from "@/components/navigation/MethodContext";
import type { ConflictComparison } from "@/lib/method-client/types";
import { attemptTitle, conflictNames, isPlanConflict, rejectedProposal, sameBase, unverifiedAttempt,
  type ConflictItem, type DraftConflict, type PlanConflict } from "./conflicts";
import { ConflictVersions } from "./ConflictDetails";
import { loadDocuments, type Documents } from "./documents";
import { sameData } from "./model";
import { Action, AgendaProblem, type BindBack, Problem, Sheet, useBack, useTask } from "./ui";
import s from "./Method.module.css";

type Props = {
  operation: ConflictItem;
  fromEdit: boolean;
  bindBack?: BindBack;
  back: () => void;
  resolved: (comparison: PlanConflict, edit?: Documents) => void;
  editAttempt: (comparison: DraftConflict, docs: Documents) => void;
};

function matches(value: ConflictComparison, op: ConflictItem): value is PlanConflict {
  return !value.imported && value.kind === op.kind && value.opId === op.opId && value.rev === op.rev &&
    value.resourceId === op.resourceId;
}

export function PlanConflictView({ operation, fromEdit, bindBack, back, resolved, editAttempt }: Props) {
  const { client, state } = useMethod();
  const { enabled, run, cancel, busy } = useTask("Plan");
  const [comparison, show] = useState<PlanConflict>();
  const [draftBase, setDraftBase] = useState<Documents["current"]["data"]>(null);
  const [confirm, setConfirm] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, fail] = useState("");
  const screen = useRef<HTMLDivElement>(null);
  const destination = useRef<"account" | "retry" | "edit" | "remove" | null>(null);
  const item = state.pending.find(p => p.opId === operation.opId && p.resourceId === operation.resourceId &&
    p.kind === operation.kind && isPlanConflict(p));
  const shown = item?.rev === comparison?.rev ? comparison : undefined;
  const writable = enabled && state.writable;
  const actions = client.operations;
  if (confirm && (!shown || !writable)) setConfirm(false);

  function leave() {
    cancel();
    back();
  }
  useBack(bindBack, leave);

  // Otra pestaña puede retirar la operación mientras su diálogo tiene el foco.
  const missing = !item && !busy;
  useLayoutEffect(() => {
    if (enabled && missing && document.activeElement === document.body) {
      screen.current?.querySelector("h2")?.focus();
    }
  }, [enabled, missing]);

  useLayoutEffect(() => {
    const next = destination.current;
    if (!next || !enabled) return;
    destination.current = null;
    const element = screen.current?.querySelector<HTMLElement>(
      next === "account" ? "h3" : '[data-action="' + next + '"]');
    element?.focus();
    element?.scrollIntoView({ block: "nearest", behavior: "instant" });
  });

  function unreadable(problem?: Problem) {
    show(undefined);
    setConfirm(false);
    setNotice("");
    const uncertain = (operation.kind === "POST /plans/{planId}/proposals" ||
      operation.kind === "PUT /plans/{planId}/draft") &&
      (problem?.failure?.reason === "uncertain" || problem?.failure?.reason === "not_found");
    fail(uncertain ? unverifiedAttempt : problem instanceof AgendaProblem && problem.failure?.reason === "stale" ?
      "Ha cambiado la agenda. Tu intento sigue en este dispositivo. Vuelve a consultar la rutina." :
      "No se ha podido consultar la versión de tu cuenta. Tu intento sigue en este dispositivo.");
    destination.current = "retry";
  }
  function compare() {
    if (!actions || !item || !isPlanConflict(item)) return;
    const key = { opId: item.opId, rev: item.rev };
    void run("compare", async v => {
      const result = await v.read(actions.compare(key, v.current));
      if (!matches(result, item)) return unreadable();
      // La revisión del borrador es independiente de la versión aceptada sobre la que se editó.
      if (result.kind === "PUT /plans/{planId}/draft") {
        const base = await v.readPlan();
        v.check();
        setDraftBase(base.data);
      }
      setConfirm(false);
      show(result);
      fail("");
      setNotice("");
      if (error || comparison) destination.current = "account";
    }, unreadable);
  }
  const start = useEffectEvent(compare);
  useEffect(() => { start(); }, []);

  function choose(choice: "account" | "edit") {
    if (!shown || !writable || !actions || !shown.choices.includes(choice) || error) return;
    const selected = shown;
    void run(choice, async v => {
      v.check(true);
      fail("");
      setNotice("");
      // La revisión es otra edición. Nunca reutilizar la orden, aprobación o selección anterior.
      const docs = choice === "edit" ? await loadDocuments(v) : undefined;
      v.check(true);
      if (docs && selected.kind === "PUT /plans/{planId}/draft" && !sameData(docs.current.data, draftBase)) {
        return unreadable(new AgendaProblem({ ok: false, reason: "stale" }));
      }
      const live = client.getSnapshot().pending.find(op => op.opId === selected.opId);
      if (!live || !isPlanConflict(live) || !matches(selected, live)) return unreadable();
      if (docs && selected.kind === "PUT /plans/{planId}/draft" && selected.local.origin === "method") {
        if (!sameData(docs.drafts.get(selected.local.planId), selected.current)) return unreadable();
        // El intento es la única copia durable. Solo se sustituye al guardar desde el editor.
        return editAttempt(selected, docs);
      }
      const result = await actions.resolve(selected, choice, v.current);
      v.check();
      if (!result.ok && result.reason === "unavailable") {
        // El cliente ya consumió esta comparación. El mismo botón permite leer otra, nunca repetir la decisión.
        fail("No se ha podido guardar tu elección en este dispositivo. El intento sigue aquí.");
        destination.current = choice === "edit" ? "edit" : "remove";
        return;
      }
      if (!result.ok) throw new Problem("Vuelve a consultar.", result);
      if (result.value.status === "changed") {
        const updated = result.value.comparison;
        if (!matches(updated, live)) return unreadable();
        setConfirm(false);
        show(updated);
        setNotice("La versión de tu cuenta ha cambiado. Revísala antes de elegir de nuevo.");
        destination.current = "account";
        return;
      }
      resolved(selected, docs);
    }, unreadable);
  }

  function cancelRemoval() {
    cancel();
    if (busy || error) {
      show(undefined);
      fail("Vuelve a consultar la versión de tu cuenta antes de elegir.");
      destination.current = "retry";
    }
    setConfirm(false);
  }

  const keepDraft = shown?.kind === "PUT /plans/{planId}/draft" && shown.local.origin === "method";
  const rejected = shown && rejectedProposal(shown);
  const title = attemptTitle(operation, state.pending.filter(isPlanConflict));
  const canEdit = !fromEdit && shown?.choices.includes("edit") && (!keepDraft || sameBase(shown.local, draftBase));
  return <div ref={screen} className={s.stack}>
    <h2 tabIndex={-1}>Comparar versiones · {title}</h2>
    {fromEdit && <p>Tu edición está aparte. Puedes volver a ella sin incorporar este intento.</p>}
    {!item ? !busy && <p role="status">Este intento ya no está pendiente. Vuelve al plan para ver los datos actuales.</p> :
      !shown ? <>
        {!comparison && !error ? <p role="status">Consultando la versión de tu cuenta…</p> : <>
          <p role="alert" className={s.alert}>{error || "El intento ha cambiado. Vuelve a consultarlo."}</p>
          <Action data-action="retry" waiting={busy === "compare" && "Consultando…"} onClick={compare}>Volver a consultar</Action>
        </>}
      </> : <>
        {notice && <p role="status" className={s.status}>{notice}</p>}
        <ConflictVersions comparison={shown} draftBase={draftBase}/>
        {!writable || !shown.choices.length ? <>
          <p>{keepDraft && !shown.choices.length ? unverifiedAttempt : "Ahora solo puedes consultar. Tu intento sigue en este dispositivo."}</p>
          <Action waiting={!!busy && "Consultando…"} onClick={compare}>Volver a consultar</Action>
        </> : <>
          {rejected ? <p>Volver a elegir cambios quitará solo este intento y abrirá la revisión vigente.
            El borrador y la rutina no cambiarán. También puedes quitar el intento sin revisar o volver al plan y decidir más tarde.</p> :
          fromEdit ? <p>Para trabajar con este intento, ábrelo desde Plan.</p> :
          keepDraft ? <p>{canEdit ? "Puedes revisar tu edición. El intento se conserva hasta que guardes el borrador actualizado." :
            "La rutina de partida ha cambiado. Puedes consultar tu edición, pero ya no se puede guardar sobre esa versión."}</p> :
          shown.choices.includes("edit") && <p>Revisar retira este intento del dispositivo sin guardar nada en tu cuenta.{" "}
            {shown.kind === "PUT /interview" ? "Elige de nuevo sobre las respuestas actuales." :
              shown.kind === "PUT /plans/{planId}/draft" && sameBase(shown.local, draftBase) ?
                "Podrás editar tu copia. Para sustituir el borrador de la cuenta tendrás que confirmarlo." :
              shown.kind === "PUT /plans/{planId}/draft" ?
                "La rutina ha cambiado. Revisar abrirá la versión vigente sin trasladar este borrador." :
                "Volverás a la rutina y al borrador vigentes. Tendrás que elegir los cambios de nuevo."}</p>}
          {error && !confirm && <p role="alert" className={s.alert}>{error}</p>}
          {canEdit &&
            <Action data-action="edit" aria-disabled={!!busy} waiting={!confirm && !!busy && "Comprobando…"}
              onClick={error ? compare : () => choose("edit")}>{error ? "Volver a consultar" :
                rejected ? "Volver a elegir cambios" : "Revisar mi cambio"}</Action>}
          {shown.choices.includes("account") && <Action aria-disabled={!!busy || !!error} onClick={() =>
            setConfirm(true)}>{rejected ? "Quitar este intento" : "Conservar la de mi cuenta"}</Action>}
          {confirm && <Sheet title={rejected ? "Quitar este intento" : "Conservar la versión de tu cuenta"}
            bindBack={bindBack} close={cancelRemoval}>
            {rejected ? <p>Se quitará solo este intento del dispositivo. El borrador y la rutina no cambiarán.</p> :
              <p>Se quitará solo este intento de {conflictNames[shown.kind].toLowerCase()} del dispositivo.
                Lo guardado en tu cuenta seguirá igual.</p>}
            {error && <p role="alert" className={s.alert}>{error}</p>}
            <Action data-first onClick={cancelRemoval}>Seguir comparando</Action>
            <Action data-action="remove" className={error ? undefined : s.danger} waiting={!!busy && "Comprobando…"}
              onClick={error ? compare : () => choose("account")}>{error ? "Volver a consultar" :
                rejected ? "Confirmar retirada" : "Quitar mi intento"}</Action>
          </Sheet>}
        </>}
      </>}
    <Action onClick={leave}>{fromEdit ? "Volver a mi edición" : "Volver al plan"}</Action>
  </div>;
}
