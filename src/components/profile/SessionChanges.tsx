import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useMethod } from "@/components/navigation/MethodContext";
import type { Operation } from "@/lib/method-client/types";
import type { SessionRead } from "@/lib/method/contracts";
import { useAction, useObserved } from "./controls";
import { dateLabel } from "./readings";
import css from "./profile.module.css";

const correction = "POST /sessions/{sessionId}/corrections";
const annulment = "POST /sessions/{sessionId}/void";
const isChange = (op: Operation) => op.kind === correction || op.kind === annulment;
const checkable = (op: Operation) => op.state === "uncertain" || op.state === "acknowledged";

export function blocksEdit(op: Operation, sessionId: string) {
  return op.resourceId === sessionId && (isChange(op) || op.kind === "POST /closures") && op.state !== "rejected";
}

// Una consulta en curso sigue ocupada al pasar de la lista al detalle.
// P4 publica la revisión nueva antes de resolver la promesa.
export function useSessionCheck(destination?: {sessionId: string}) {
  const {client, state, view, target} = useMethod();
  const action = useAction();
  const seen = useObserved();
  const scope = useMemo(() => ({client, view, target, destination}), [client, view, target, destination]);
  const [request, setRequest] = useState<{opId: string; scope: typeof scope; rev: number}>();
  const changes = state.pending.filter(op => isChange(op) && checkable(op) &&
    (!destination || op.resourceId === destination.sessionId));
  const failure = "Seguimos sin poder confirmarlo. Tu copia sigue aquí.";

  function check(op: Operation, resolved: (voided: boolean, refresh: boolean) => void) {
    const operations = client.operations;
    const snapshot = client.getSnapshot();
    if (!operations || action.busy || !snapshot.readable || snapshot.status !== "ready" ||
        !changes.includes(op) || !snapshot.pending.includes(op)) return;
    const {opId, rev} = op;
    void action.run(async valid => {
      setRequest({opId, scope, rev});
      const result = await operations.check({opId, rev});
      if (!valid() || (!result.ok && result.reason === "stale")) return;
      const current = client.getSnapshot();
      const pending = current.pending.find(item => item.opId === opId);
      if (result.ok) {
        const answer = result.value;
        if (answer.opId !== opId || answer.kind !== op.kind || answer.resourceId !== op.resourceId) return;
        if (!pending && answer.state === "confirmed" && answer.current?.sessionId === op.resourceId) {
          const [read] = seen.effective([answer.current], current);
          resolved(read.state === "voided", current.activityRevision === snapshot.activityRevision);
        }
      }
      if (!pending || pending.kind !== op.kind || pending.resourceId !== op.resourceId || !checkable(pending)) return;
      if ((result.ok ? result.value.rev : rev) !== pending.rev) return;
      setRequest({opId, scope, rev:pending.rev});
      action.setError(failure);
    }, failure);
  }
  return {changes, check, busy:action.busy ? request?.opId : undefined,
    error:request?.scope === scope && action.error ? {...request, text:action.error} : undefined};
}

export type SessionCheck = ReturnType<typeof useSessionCheck>;

export function SessionChanges({lookup, rows, restore, retry, onVoided}: {
  lookup: SessionCheck; rows?: readonly SessionRead[]; restore: () => void; retry?: () => void;
  onVoided?: () => void;
}) {
  const {client} = useMethod();
  const seen = useObserved();
  const {changes, check, busy, error} = lookup;
  const [chosen, choose] = useState<string>();
  const change = changes.find(item => item.opId === chosen) ?? changes[0];
  const description = useId();
  const message = useRef<HTMLParagraphElement>(null);
  const transfer = useRef(false);
  const result = useRef<{retry?: () => void; onVoided?: () => void}>(null);
  useLayoutEffect(() => {
    result.current = {retry, onVoided};
    return () => { result.current = null; };
  }, [retry, onVoided]);
  const capture = useCallback((button: HTMLButtonElement | HTMLSelectElement | null) => {
    if (button) return () => { if (document.activeElement === button) transfer.current = true; };
  }, []);
  useLayoutEffect(() => {
    if (transfer.current && client.current() && document.activeElement === document.body) restore();
    transfer.current = false;
  });
  const failed = !!change && error?.opId === change.opId && error.rev === change.rev;
  useLayoutEffect(() => {
    if (failed && client.current() && document.activeElement?.getAttribute("aria-describedby") === description)
      message.current?.scrollIntoView({block:"nearest", behavior:"instant"});
  }, [client, description, failed]);
  if (!change || !client.operations) return null;
  const label = (op: Operation) => {
    const row = rows?.find(item => item.sessionId === op.resourceId);
    if (seen.voided(op.resourceId)) return op.kind === correction ? "Recibo de la corrección" : "Recibo de la anulación";
    const date = row?.state === "completed" ? " · " + dateLabel(row.data.closure.start.habitDate) : "";
    return (op.kind === correction ? "Corrección" : "Anulación") + " por confirmar" + date;
  };
  const waiting = busy === change.opId;
  return <section className={css.panel}>
    {changes.length > 1 ? <label>Cambios por confirmar
      <select ref={capture} id={description} value={changes.indexOf(change)} onChange={e => choose(changes[e.target.selectedIndex].opId)}>
        {changes.map((op,index) => <option key={op.opId} value={index}>{index+1} · {label(op)}</option>)}
      </select>
    </label> : <h3 id={description}>{label(change)}</h3>}
    <p ref={message} role={failed ? "alert" : undefined} className={failed ? css.error : undefined}>
      {seen.voided(change.resourceId) ?
        (failed || change.failure ? "No se ha podido completar la comprobación del recibo." : "Puedes consultar el recibo sin repetir el envío.") :
        failed ? error.text : change.state === "acknowledged" ? "Falta comprobar el estado de la sesión." :
          "Puedes consultar el resultado sin volver a enviar el cambio."}
    </p>
    <button key={change.opId} type="button" className={css.primary} ref={capture}
      aria-describedby={description} aria-disabled={!!busy} onFocus={() => choose(change.opId)}
      onClick={() => check(change, (voided, refresh) => {
        if (voided) result.current?.onVoided?.();
        if (refresh) result.current?.retry?.();
      })}>
      {waiting ? "Comprobando…" : "Comprobar ahora"}
    </button>
  </section>;
}
