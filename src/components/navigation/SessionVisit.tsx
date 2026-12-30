import { useLayoutEffect, useRef, useState } from "react";
import { MethodSession } from "../live/MethodSession";
import { MethodSummary } from "../profile/MethodSummary";
import { useMethod } from "./MethodContext";
import type { useNavigation } from "./useNavigation";

type Navigation = ReturnType<typeof useNavigation>;
type Props = {
  visit: Navigation;
  onSummary: (id: string) => void;
  onPending: (id: string) => void;
};

/** Listo y Atrás retiran exclusivamente el resumen que abrió esta visita. */
export function SessionVisit({ visit, onPending, onSummary }: Props) {
  const { client, state, go } = useMethod();
  const lock = useRef(false);
  const [failed, setFailed] = useState(false);
  const { detail, bindBack } = visit;
  const summary = detail?.kind === "summary" ? detail : null;
  const latest = useRef<() => void>(() => {});

  async function leave() {
    if (!client.current() || !visit.current() || lock.current || !summary) return;
    const snapshot = client.getSnapshot();
    if (snapshot.active || !snapshot.summaries.some(item => item.opId === summary.opId && item.rev === summary.rev)) {
      go("Hoy");
      return;
    }
    lock.current = true;
    const result = await client.dismissSummary({ opId: summary.opId, rev: summary.rev });
    if (!client.current() || !visit.current()) return;
    lock.current = false;
    if (result.ok) go("Hoy");
    else setFailed(true);
  }

  useLayoutEffect(() => {
    latest.current = () => {
      if (summary) void leave();
      // La salida de P7 espera a que se guarde el último ajuste antes de navegar.
      else if (state.active) document.querySelector<HTMLButtonElement>(".ms-session [data-navigate]")?.click();
      else go("Hoy");
    };
  });
  useLayoutEffect(() => bindBack(() => latest.current()), [bindBack]);

  if (!summary || state.active) return <MethodSession bindBack={bindBack}
    pendingOpId={detail?.kind === "pending" ? detail.opId : null} onPending={onPending} onSummary={onSummary}/>;
  return <>
    <MethodSummary opId={summary.opId} bindBack={bindBack} onDone={leave}/>
    {failed && <div role="alert" className="notice space-y-3 p-4">
      <p>No se pudo retirar el resumen. Puedes volver a intentarlo sin repetir el cierre.</p>
      <button type="button" className="btn" onClick={leave}>Reintentar salida</button>
      <button type="button" className="btn" onClick={() => go("Hoy")}>Conservar el resumen y volver a Hoy</button>
    </div>}
  </>;
}
