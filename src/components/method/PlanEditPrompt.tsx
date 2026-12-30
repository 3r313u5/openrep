import { useLayoutEffect, useRef, useState } from "react";
import { useMethod } from "@/components/navigation/MethodContext";
import { loadDocuments, type Documents } from "./documents";
import { sameData } from "./model";
import { currentPlanEdit, replacePlanEdit, type PlanEdit } from "./plan-edit";
import { Contents } from "./Preview";
import { Action, type BindBack, Sheet, useTask } from "./ui";
import s from "./Method.module.css";

export function LossNotice({ behindSheet = false }: { behindSheet?: boolean }) {
  // La hoja muestra su propio aviso. Conservar el espacio del original evita mover el botón al volver.
  return <p className={s.alert} role="status" style={behindSheet ? { visibility: "hidden" } : undefined}>
    Cambios sin guardar. Si cierras o recargas esta página, los perderás</p>;
}

export type EditDestination = {
  seen: PlanEdit;
  source: Documents;
  valid?: () => boolean;
  open: (fresh: Documents) => void;
};

function sameDestination(before: Documents, now: Documents) {
  return before.current.rev === now.current.rev && sameData(before.current.data, now.current.data) &&
    sameData(before.profile, now.profile) && sameData(before.interview, now.interview) &&
    sameData(before.references, now.references) &&
    before.drafts.size === now.drafts.size &&
    Array.from(before.drafts).every(([id, draft]) => sameData(draft, now.drafts.get(id)));
}

export function PlanEditPrompt({ destination, bindBack, close }: {
  destination: EditDestination;
  bindBack?: BindBack;
  close: (fresh?: Documents) => void;
}) {
  const { client, state } = useMethod();
  const { run, busy, cancel } = useTask("Plan");
  const [changed, setChanged] = useState<Documents>();
  const [error, fail] = useState("");
  const safe = useRef<HTMLDivElement>(null);
  const { seen, source, open } = destination;
  const invalid = !!changed || !state.writable || currentPlanEdit(client) !== seen;

  useLayoutEffect(() => {
    if (invalid || error) safe.current?.querySelector("button")?.focus();
  }, [invalid, error]);

  function stay() {
    cancel();
    close(changed);
  }
  function discard() {
    if (invalid) return;
    void run("verify", async v => {
      fail("");
      const fresh = await loadDocuments(v);
      v.check(true);
      if (!sameDestination(source, fresh) || destination.valid?.() === false || !replacePlanEdit(client, seen)) {
        setChanged(fresh);
        return;
      }
      close();
      open(fresh);
    }, () => fail("No se ha podido comprobar el borrador. Tu edición sigue aquí."));
  }

  return <Sheet title="¿Quieres abrir otro borrador?" bindBack={bindBack} close={stay}>
    <p>Si lo abres, perderás solo los cambios sin guardar de esta edición. Los borradores guardados y los intentos pendientes seguirán igual.</p>
    <details><summary>Tu edición</summary><Contents plan={seen.draft}/></details>
    {invalid ? <p role="alert">Ha cambiado la información. Revisa de nuevo el borrador antes de elegir.</p> :
      error && <p role="alert">{error}</p>}
    <div ref={safe} className={s.stack}>
      <Action data-first primary onClick={stay}>Seguir con mi edición</Action>
      {!invalid && <Action className={s.danger} waiting={!!busy && "Comprobando…"} onClick={discard}>
        Descartar mi edición y abrir</Action>}
    </div>
  </Sheet>;
}
