import { useLayoutEffect, useRef, useState } from "react";
import { useMethod } from "@/components/navigation/MethodContext";
import type { Operation } from "@/lib/method-client/types";
import type { SessionClosure } from "@/lib/method/contracts";
import { closureDestination, effective, exerciseName, figuresText, findClosure, mayRetry, series, type Back } from "./method-session";
import { useVisit } from "./use-method-draft";
import { useBack } from "./MethodFields";

function Version({ title, data }: { title: string; data?: SessionClosure }) {
  return (
    <section className="ms-stack">
      <h3>{title}</h3>
      {data ? <>
        <p>{data.start.habitDate}</p>
        {data.positions.filter(p => p.done).map(p =>
          <p key={p.positionId}>{exerciseName(p)} · Serie {p.ordinal} · {figuresText(p)}</p>)}
        {data.mode === "empty" && <p>Sin series de trabajo</p>}
      </> : <p>No se puede consultar esta versión ahora.</p>}
    </section>
  );
}

function rejection(op: Operation) {
  switch (op.failure?.code) {
    case "resource_deleted": return "El registro ya no está disponible.";
    case "session_mismatch": return "La sesión corresponde a otro acceso.";
    case "dedup_unavailable": return "No se puede evitar un envío duplicado.";
    case "client_outdated": return "Actualiza la página para continuar.";
    case "invalid": return "Revisa las cifras de las series.";
    default: return "El servidor ha rechazado el cierre. Conservas la copia en este dispositivo.";
  }
}

export function MethodPending({ opId, onSummary, bindBack }: {
  opId: string; onSummary: (id: string) => void; bindBack?: Back;
}) {
  const { client, state, go } = useMethod();
  const op = findClosure(state, opId);
  const title = useRef<HTMLHeadingElement>(null);
  const [comparing, setComparing] = useState(false);
  const [failure, setFailure] = useState<{ rev: number; text: string } | null>(null);
  const [busy, setBusy] = useState("");
  const lock = useRef(false);
  const visit = useVisit(client);
  const compare = comparing && op?.state === "conflict";
  useBack(bindBack, () => setComparing(false), compare);
  useLayoutEffect(() => { title.current?.focus(); }, [compare]);

  if (!op) return <div className="ms-stack">
    <h2 tabIndex={-1} ref={title}>Este cierre ya no está pendiente</h2>
    <button type="button" className="ms-primary" onClick={() => go("Hoy")}>Volver a Hoy</button>
  </div>;

  const retry = mayRetry(state, op);
  const rejected = op.state === "rejected";
  const conflict = op.state === "conflict";
  const resolved = effective(op);
  const failed = failure?.rev === op.rev && !resolved && !conflict && !rejected && !retry ? failure.text : "";
  const count = op.frozen?.positions.filter(p => p.done && p.kind === "work").length;
  const message = failed || (resolved ? "Ya puedes consultar el resultado." :
    conflict ? "Esta sesión tiene otra versión guardada" : rejected ? `La sesión no se ha guardado. ${rejection(op)}` :
    retry ? "La sesión no consta como guardada. Puedes enviarla otra vez" :
    `Falta confirmar si se ha guardado. ${count === undefined ? "Tus series siguen" :
      count === 1 ? "Tu serie sigue" : "Tus " + series(count) + " siguen"} en este dispositivo`);
  const action = resolved ? "Ver resumen" : rejected ? "Volver a editar" : conflict ? "Comparar versiones" :
    retry ? "Reintentar envío" : "Comprobar ahora";

  async function act(displayed: Operation, reopen = false) {
    const snapshot = client.getSnapshot();
    const current = findClosure(snapshot, opId);
    if (!client.current() || lock.current || snapshot.active || !snapshot.readable || !current ||
      current.rev !== displayed.rev || current.state !== displayed.state || current.resourceId !== displayed.resourceId) return;
    if (effective(current)) return onSummary(opId);
    if (conflict && !reopen) return setComparing(true);
    const api = client.operations;
    const editing = reopen || rejected;
    if (!api || (editing && !snapshot.writable) || (retry && !mayRetry(snapshot, current))) {
      setFailure({ rev: current.rev, text: "Esta acción no está disponible ahora. Tus series siguen aquí" });
      return;
    }
    const valid = visit();
    lock.current = true;
    setBusy(editing ? "Abriendo sesión" : retry ? "Guardando sesión" : "Comprobando");
    const key = { opId, rev: current.rev };
    try {
      if (editing) {
        const response = await api.reopen(key);
        if (!valid()) return;
        const active = client.getSnapshot().active;
        if (response.ok && response.value.rev === active?.rev && active.draft.start.sessionId === current.resourceId) {
          go("Sesión");
        } else if (!active && !response.ok && response.reason !== "stale") {
          setFailure({ rev: current.rev, text: "No se ha podido abrir la copia. Tus series siguen aquí" });
        }
        return;
      }
      const result = await (retry ? api.retry(key) : api.check(key));
      const next = client.getSnapshot();
      if (!valid() || next.active) return;
      if (!result.ok) {
        if (result.reason !== "stale" && findClosure(next, opId)?.rev === current.rev) {
          setFailure({ rev: current.rev, text: "Seguimos sin poder confirmarlo. Tus series siguen aquí" });
        }
      } else if (result.value.opId === opId) {
        const destination = closureDestination(next, result.value, current.resourceId);
        if (destination === "summary") onSummary(opId);
        if (destination === "pending") setFailure(!retry && result.value.failure &&
          ["queued", "uncertain", "acknowledged"].includes(result.value.state) ? {
          rev: result.value.rev, text: "Seguimos sin poder confirmarlo. Tus series siguen aquí",
        } : null);
      }
    } finally {
      if (valid()) {
        lock.current = false;
        setBusy("");
      }
    }
  }

  return (
    <section className="ms-stack">
      <h2 ref={title} tabIndex={-1} aria-describedby="ms-pending-text">
        {compare ? "Comparar versiones" : resolved ? "Resultado disponible" : rejected ? "Cierre rechazado" :
          conflict ? "Conflicto de sesión" : "Cierre por confirmar"}
      </h2>
      <p role="status" id="ms-pending-text">{message}
        {failure?.rev === op.rev && (rejected || conflict) && <span> {failure.text}</span>}
      </p>
      {!resolved && <Version title="En este dispositivo" data={op.frozen} />}
      {compare && <Version title="En tu cuenta" data={op.current?.state === "completed" ? op.current.data.closure : undefined} />}
      <button type="button" onClick={() => go("Hoy")}>Volver a Hoy</button>
      {compare ? <>
        <button type="button" onClick={() => setComparing(false)}>Volver</button>
        {state.writable && client.operations &&
          <button type="button" data-intent="reopen" aria-disabled={!!busy} onClick={() => act(op, true)}>
            {busy || "Volver a editar la copia local"}
          </button>}
      </> : <button type="button" className="ms-primary" data-intent={action} aria-disabled={!!busy}
        onClick={() => act(op)}>{busy || action}</button>}
    </section>
  );
}
