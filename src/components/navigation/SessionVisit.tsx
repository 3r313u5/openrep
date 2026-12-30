import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { MethodSession } from "../live/MethodSession";
import { MethodSummary } from "../profile/MethodSummary";
import { recoveredSession } from "./destination";
import { useMethod } from "./MethodContext";
import type { useNavigation } from "./useNavigation";

type Navigation = ReturnType<typeof useNavigation>;
type Props = {
  visit: Navigation;
  onSummary: (id: string) => void;
  onPending: (id: string) => void;
};

/** Durante el bloqueo el editor sale del DOM, incluido cualquier campo con texto sin guardar. */
export function SessionRecovery({ visit: { current }, sessionId, rev }: {
  visit: Navigation; sessionId: string; rev: number;
}) {
  const { client, state, go } = useMethod();
  const ended = state.status === "ready" && state.active?.draft.start.sessionId !== sessionId;
  const title = useRef<HTMLHeadingElement>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const lock = useRef(false);
  const [reading, setReading] = useState(false);
  const [failed, setFailed] = useState(false);

  useLayoutEffect(() => {
    if (client.current() && current() && !document.querySelector("dialog[open]")) title.current?.focus();
  }, [client, current]);

  const attachRetry = useCallback((button: HTMLButtonElement | null) => {
    retry.current = button;
    if (!button) return;
    const main = button.closest("main");
    const authorized = client.current;
    return () => {
      retry.current = null;
      if (!main || document.activeElement !== button) return;
      // Esperar al montaje del título, sin recuperar el foco si la persona ya se movió.
      queueMicrotask(() => {
        if (button.isConnected || !main.isConnected || !authorized() || !current() ||
          document.activeElement !== document.body || document.querySelector("dialog[open]")) return;
        if (title.current && !retry.current) {
          title.current.focus();
          return;
        }
        if (!recoveredSession(client.getSnapshot(), sessionId, rev)) return;
        const heading = main.querySelector<HTMLElement>(
          '.ms-session .ms-review h2[tabindex="-1"], .ms-session h2[data-exercise][tabindex="-1"]');
        if (heading?.getClientRects().length) heading.focus();
      });
    };
  }, [client, current, sessionId, rev]);

  async function check() {
    if (lock.current || !client.current() || !current()) return;
    lock.current = true;
    setReading(true);
    setFailed(false);
    await client.refresh();
    if (!client.current() || !current() || !retry.current) return;
    lock.current = false;
    setReading(false);
    setFailed(!recoveredSession(client.getSnapshot(), sessionId, rev));
  }

  return <>
    <h1 className="workspace-title text-3xl font-bold focus:outline-2 focus:outline-offset-3 focus:outline-[color:var(--focus-ring)]"
      data-view-title tabIndex={-1} ref={title}>Sesión</h1>
    {ended ? <p>Esta sesión ya no está activa. Vuelve a Hoy para continuar.</p> : <section className="panel space-y-3 p-4">
      <p>No se ha podido comprobar tu sesión. Si cierras o recargas esta página, podrías perder los últimos cambios</p>
      <button ref={attachRetry} type="button" className="btn" aria-disabled={reading} onClick={check}>Volver a leer</button>
    </section>}
    <button type="button" className="btn" onClick={() => go("Hoy")}>Volver a Hoy</button>
    <p role="status">{!ended && failed && "Todavía no se ha podido comprobar tu sesión."}</p>
  </>;
}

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
