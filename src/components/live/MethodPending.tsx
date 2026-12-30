import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useMethod } from "@/components/navigation/MethodContext";
import { dateLabel } from "@/components/profile/readings";
import type { Operation } from "@/lib/method-client/types";
import type { SessionClosure } from "@/lib/method/contracts";
import { workPositions } from "@/lib/method/history";
import { approximations, closureDestination, exerciseName, mayRetry, pendingClosure, positionLabel,
  recordedText, series, type Back } from "./method-session";
import { useVisit } from "./use-method-draft";
import { useBack } from "./MethodFields";

function Version({ title, data }: { title: string; data?: SessionClosure }) {
  const done = data?.positions.filter(p => p.done) ?? [];
  const work = data ? workPositions(data).length : 0;
  const warmups = done.length - work;
  return (
    <section className="ms-stack">
      <h3>{title}</h3>
      {data ? <>
        <time dateTime={data.start.habitDate}>{dateLabel(data.start.habitDate)}</time>
        {warmups > 0 && <p>{series(work)} de trabajo · {approximations(warmups)}</p>}
        {done.map(p =>
          <p key={p.positionId}>{exerciseName(p)} · {positionLabel(data.positions, p)} · {recordedText(p)}</p>)}
        {!done.length && <p>Sin series de trabajo</p>}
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
  const pending = pendingClosure(state, opId);
  const [opened] = useState(() => ({ client, sessionId: pending?.resourceId }));
  const op = opened.client === client && pending?.resourceId === opened.sessionId ? pending : undefined;
  const title = useRef<HTMLHeadingElement>(null);
  const [comparing, setComparing] = useState(false);
  const [failure, setFailure] = useState<{ rev: number; text: string } | null>(null);
  const [busy, setBusy] = useState("");
  const lock = useRef(false);
  const leaving = useRef(false);
  const visit = useVisit(client);
  const compare = comparing && op?.state === "conflict";
  const home = useCallback(() => {
    if (leaving.current || !client.current()) return;
    leaving.current = true;
    go("Hoy");
  }, [client, go]);
  useBack(bindBack, () => setComparing(false), compare);
  useLayoutEffect(() => { title.current?.focus(); }, [compare]);
  // La consulta propia puede publicar el resumen antes de resolver. Con otro activo solo se vuelve a Hoy.
  useLayoutEffect(() => {
    if (!op && (!busy || (state.active && state.active.draft.start.sessionId !== opened.sessionId))) home();
  }, [op, busy, home, state.active, opened.sessionId]);

  if (!op?.frozen) return null;

  const retry = mayRetry(state, op);
  const rejected = op.state === "rejected";
  const conflict = op.state === "conflict";
  const canEdit = !state.active && state.writable && !!client.operations;
  const failed = failure?.rev === op.rev && !conflict && !rejected && !retry ? failure.text : "";
  const count = workPositions(op.frozen).length;
  const message = failed || (conflict ? "Esta sesión tiene otra versión guardada" : rejected ? `La sesión no se ha guardado. ${rejection(op)}` :
    retry ? "La sesión no consta como guardada. Puedes enviarla otra vez" :
    `Falta confirmar si se ha guardado. ${count === 0 ? "Tu sesión sigue" :
      count === 1 ? "Tu serie sigue" : "Tus " + series(count) + " siguen"} en este dispositivo`);
  const action = rejected ? "Volver a editar" : conflict ? "Comparar versiones" :
    retry ? "Reintentar envío" : "Comprobar ahora";
  const origin = op.frozen.start.origin.kind === "free" ? "Sesión libre" : "Sesión con rutina";
  const account = op.current?.state === "completed" && op.current.sessionId === op.resourceId &&
    op.current.data.closure.start.sessionId === op.resourceId ? op.current.data.closure : undefined;

  async function act(displayed: Operation, reopen = false) {
    const snapshot = client.getSnapshot();
    const current = pendingClosure(snapshot, opId);
    if (!client.current() || leaving.current || lock.current || !current ||
      current.rev !== displayed.rev || current.state !== displayed.state || current.resourceId !== displayed.resourceId) return;
    if (conflict && !reopen) return setComparing(true);
    const api = client.operations;
    const editing = reopen || rejected;
    if (!api || (editing && (snapshot.active || !snapshot.writable)) || (retry && !mayRetry(snapshot, current))) {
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
        if (!valid() || leaving.current) return;
        const active = client.getSnapshot().active;
        if (response.ok && response.value.rev === active?.rev && active.draft.start.sessionId === current.resourceId) {
          leaving.current = true;
          go("Sesión");
        } else if (!active && !response.ok && response.reason !== "stale") {
          setFailure({ rev: current.rev, text: "No se ha podido abrir la copia. Tus series siguen aquí" });
        }
        return;
      }
      const result = await (retry ? api.retry(key) : api.check(key));
      const next = client.getSnapshot();
      if (!valid() || leaving.current) return;
      const pending = pendingClosure(next, opId);
      if (!result.ok) {
        if (result.reason !== "stale" && pending?.rev === current.rev) {
          setFailure({ rev: current.rev, text: "Seguimos sin poder confirmarlo. Tus series siguen aquí" });
        }
      } else if (result.value.opId === opId && result.value.resourceId === current.resourceId) {
        const destination = closureDestination(next, result.value, current.resourceId);
        if (destination === "summary") {
          leaving.current = true;
          onSummary(opId);
        }
        if (pending?.rev === result.value.rev) setFailure(!retry && result.value.failure &&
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
        {compare ? "Comparar versiones" : rejected ? "Cierre rechazado" :
          conflict ? "Conflicto de sesión" : "Cierre por confirmar"}
      </h2>
      <p role="status" id="ms-pending-text">{message}
        {failure?.rev === op.rev && (rejected || conflict) && <span> {failure.text}</span>}
      </p>
      <Version title="En este dispositivo" data={op.frozen} />
      {compare && <Version title="En tu cuenta" data={account} />}
      <button type="button" data-navigate onClick={home}>Volver a Hoy</button>
      {compare ? <>
        <button type="button" onClick={() => setComparing(false)}>Volver</button>
        {canEdit &&
          <button type="button" data-intent="reopen" aria-disabled={!!busy} onClick={() => act(op, true)}>
            {busy || "Volver a editar la copia local"}
          </button>}
      </> : (!rejected || canEdit) && <button type="button" className="ms-primary" data-intent={action} aria-disabled={!!busy}
        aria-label={`${busy || action} · ${origin} del ${dateLabel(op.frozen.start.habitDate)}`}
        onClick={() => act(op)}>{busy || action}</button>}
    </section>
  );
}
