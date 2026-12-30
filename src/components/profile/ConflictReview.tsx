import { useId, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { useMethod } from "@/components/navigation/MethodContext";
import type { ConflictComparison, Operation } from "@/lib/method-client/types";
import { Sheet, useAction, type Back } from "./controls";
import css from "./profile.module.css";

type Versions = {
  account: ReactNode;
  local: ReactNode;
  review?: string | {label: string; description: string};
};
type Props = Back & {
  operation?: Operation;
  trigger?: Ref<HTMLButtonElement>;
  message: ReactNode;
  versions: (comparison: ConflictComparison) => Versions | undefined;
  observed?: (comparison: ConflictComparison) => void;
  resolved: (comparison: ConflictComparison, edit: boolean) => void;
};

const failed = "No se ha podido consultar la versión de tu cuenta. Tu copia sigue aquí.";
export const importHelp = "Para revisar esta importación, ve a Perfil → Ajustes → Tu cuenta. El original se conserva.";

function matches(op: Operation, other: Operation | ConflictComparison) {
  return op.opId === other.opId && op.rev === other.rev &&
    op.kind === other.kind && op.resourceId === other.resourceId;
}

// El cliente conserva el intento. Solo esta hoja conserva la instancia que se
// leyó para decidir. Cerrar, volver o cambiar de visita invalida la acción.
export function ConflictReview({operation, bindBack, trigger, message, versions, observed, resolved}: Props) {
  const {client, state} = useMethod();
  const action = useAction();
  const reviewHint = useId();
  const [opened, open] = useState<Operation>();
  const [comparison, show] = useState<ConflictComparison>();
  const [confirming, confirm] = useState(false);
  const [changed, mark] = useState(false);
  const account = useRef<HTMLHeadingElement>(null);
  const again = useRef<HTMLButtonElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const exit = useRef<HTMLButtonElement>(null);
  const focus = useRef<"account" | "again" | "keep" | "cancel" | null>(null);
  useLayoutEffect(() => {
    const target = focus.current;
    focus.current = null;
    if (target && client.current() && document.activeElement !== exit.current)
      ({account, again, keep, cancel})[target].current?.focus();
  });

  const op = operation?.state === "conflict" ? operation : undefined;
  const operations = client.operations;
  if (!op || !operations || !state.readable || state.status !== "ready") return null;
  const active = opened && matches(op, opened);
  if (op.imported || (active && comparison?.imported && matches(op, comparison)))
    return <p role="status">{importHelp}</p>;
  const info = active && comparison && matches(op, comparison) ? versions(comparison) : undefined;
  const discard = comparison?.choices.includes("account");
  const review = !comparison?.imported && comparison?.choices.includes("edit") && info?.review;
  const reviewAction = review && (typeof review === "string" ? {
    label:"Revisar mi cambio",
    description:review + " Se retirará el intento anterior sin enviar nada.",
    id:undefined,
  } : {...review, id:reviewHint});

  function close() {
    action.cancel();
    open(undefined);
    show(undefined);
    confirm(false);
    mark(false);
  }

  function read(choice?: "account" | "edit") {
    const live = client.getSnapshot();
    if (!operations || !op || action.busy || !live.readable || live.status !== "ready" ||
      !live.pending.some(item => item.state === "conflict" && !item.imported && matches(op, item))) return;
    if (choice && (!live.writable || !info || !comparison ||
      (choice === "account" ? !confirming || !discard : !review))) return;
    open(op);
    void action.run(async valid => {
      const current = () => valid() && client.getSnapshot().readable;
      const result = choice && comparison
        ? await operations.resolve(comparison, choice, current)
        : await operations.compare({opId:op.opId, rev:op.rev}, current);
      if (!current()) return;
      if (result.ok && "status" in result.value && result.value.status === "resolved") {
        if (comparison && choice) {
          close();
          resolved(comparison, choice === "edit");
        }
        return;
      }
      confirm(false);
      const next = !result.ok ? undefined : "status" in result.value
        ? result.value.status === "changed" ? result.value.comparison : undefined : result.value;
      if (!next || !matches(op, next)) {
        show(undefined);
        // Incluso si falla la transacción local la instancia usada ha caducado.
        action.setError(!result.ok && choice && result.reason === "unavailable"
          ? "No se ha podido terminar la decisión. Tu copia sigue aquí." : failed);
        focus.current = "again";
        return;
      }
      if (!next.imported) observed?.(next);
      show(next);
      mark(!!choice);
      focus.current = "account";
    }, failed);
  }

  return <>
    <p className={css.error} role="status">{message}</p>
    <button type="button" ref={trigger} onClick={() => read()}>Comparar versiones</button>
    {active && <Sheet bindBack={bindBack} title="Comparar versiones" onClose={close}>
      {info && comparison ? <>
        <div className={css.panel}>
          <h3 ref={account} tabIndex={-1}>En tu cuenta</h3>
          {changed && <p role="status">La versión ha cambiado. Revísala antes de decidir.</p>}
          {info.account}
        </div>
        <div className={css.panel}>
          <h3>En este dispositivo</h3>
          {info.local}
        </div>
        {!state.writable ? <p>Solo lectura. Tu copia sigue aquí.</p> : confirming ? <>
          <p>Se quitará solo este intento del dispositivo. Lo que figura en la cuenta se conservará.</p>
          <button type="button" ref={cancel} aria-disabled={action.busy} onClick={() => {
            if (!action.busy) {focus.current = "keep"; confirm(false); action.setError("");}
          }}>Seguir comparando</button>
          <button type="button" className={css.danger} aria-disabled={action.busy}
            onClick={() => read("account")}>Quitar mi copia</button>
        </> : <>
          {discard && <button type="button" ref={keep} aria-disabled={action.busy} onClick={() => {
            if (!action.busy) {focus.current = "cancel"; confirm(true); action.setError("");}
          }}>Conservar la de mi cuenta</button>}
          {reviewAction && <>
            <p id={reviewAction.id}>{reviewAction.description}</p>
            <button type="button" aria-disabled={action.busy} aria-describedby={reviewAction.id} onClick={() => read("edit")}>
              {reviewAction.label}
            </button>
          </>}
        </>}
      </> : null}
      <p role="status" className={action.error ? css.error : undefined}>
        {action.busy ? "Consultando…" : action.error || (!info && failed)}
      </p>
      {(!info || !discard && !review) && <button type="button" ref={again}
        aria-disabled={action.busy} onClick={() => read()}>Volver a consultar</button>}
      <button type="button" ref={exit} onClick={close}>Cerrar</button>
    </Sheet>}
  </>;
}
