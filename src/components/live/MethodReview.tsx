import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useMethod } from "@/components/navigation/MethodContext";
import { dateLabel } from "@/components/profile/readings";
import type { ActiveSession, Close, MethodClient } from "@/lib/method-client/types";
import type { SessionPosition, SessionStart } from "@/lib/method/contracts";
import { approximations, editText, exerciseName, figuresText, positionLabel, recordedText, reservedDate,
  reviewWork, series, type Back } from "./method-session";
import { useBack } from "./MethodFields";

function ReservedAppointment({ start }: { start: SessionStart }) {
  const { client, state } = useMethod();
  const { agendaRevision } = state;
  const { sessionId, occurrenceId } = start;
  const [verified, setVerified] = useState<{ client: MethodClient; revision: number; date: string } | null>(null);
  const current = state.readable && state.status === "ready" && state.active?.draft.start.sessionId === sessionId &&
    state.active.draft.start.occurrenceId === occurrenceId;

  // La consulta solo precisa el texto. Guardar nunca depende de su respuesta.
  useEffect(() => {
    if (!current) return;
    let visiting = true;
    void client.records?.currentPlan().then(result => {
      if (!visiting || !client.current()) return;
      const live = client.getSnapshot();
      const activeStart = live.active?.draft.start;
      if (!live.readable || live.status !== "ready" || live.agendaRevision !== agendaRevision ||
        activeStart?.sessionId !== sessionId || activeStart.occurrenceId !== occurrenceId) return;
      const date = result.ok && reservedDate(activeStart, result.value);
      setVerified(date ? { client, revision: agendaRevision, date } : null);
    });
    return () => { visiting = false; };
  }, [client, current, agendaRevision, sessionId, occurrenceId]);

  const date = current && verified?.client === client && verified.revision === agendaRevision && verified.date;
  return <p className="ms-appointment">{date ? <>Se cerrará la cita del <time dateTime={date}>{dateLabel(date)}</time>.</> :
    "Se cerrará esta cita de tu rutina."}</p>;
}

export function MethodReview({ active, bindBack, onContinue, onClose, onEdit, onDiscard, busy, saving, error, notice, retry }: {
  active: ActiveSession; bindBack?: Back; onContinue: (row?: SessionPosition) => void;
  onClose: (reviewed: ActiveSession, choice: Close) => void; onEdit: (row: SessionPosition) => void;
  onDiscard: () => void; busy: boolean; saving: boolean; error: string; notice: string; retry: boolean;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  const [exclude, setExclude] = useState<string[]>([]);
  const [checked, setChecked] = useState<string[] | null>(null);
  const [reason, setReason] = useState("");
  const { draft } = active;
  const { start } = draft;
  const { pending, edited, done, removed, skipped, work, extra, planned, covered } = reviewWork(draft);
  const unreviewed = edited.find(p => !exclude.includes(p.positionId));
  const warmups = done.length - work.length;
  const complete = planned !== undefined && covered === planned && !!planned;
  const eligible = pending.filter(p => p.kind === "work");
  const ids = eligible.filter(p => checked?.includes(p.positionId)).map(p => p.positionId);
  const noWork = !work.length && !ids.length;
  const empty = !done.length && !ids.length;
  const bulk = checked !== null;

  useBack(bindBack, () => { if (!busy) onContinue(); });
  useBack(bindBack, () => { if (!busy) setChecked(null); }, bulk);
  useLayoutEffect(() => { title.current?.focus(); }, [bulk, unreviewed?.positionId, retry]);

  function save() {
    if (busy) return;
    if (unreviewed) return onContinue(unreviewed);
    onClose(active, {
      ...(ids.length ? { confirm: ids } : {}),
      ...(exclude.length ? { excludeEdits: exclude } : {}),
      ...(noWork ? { confirmEmpty: true } : {}),
      endReason: reason.trim() || null,
    });
  }

  const action = saving ? "Guardando sesión" : retry ? "Reintentar" :
    unreviewed ? `Volver a la ${positionLabel(draft, unreviewed, true)}` : ids.length ? `Añadir ${ids.length} y guardar` :
    empty ? "Cerrar sin series" : noWork ? `Guardar ${approximations(warmups)}` :
    complete || planned === undefined ? "Guardar sesión" : `Guardar ${series(work.length)}`;

  return (
    <section className="ms-stack ms-review">
      <h2 tabIndex={-1} ref={title} aria-describedby={retry ? "ms-close-error" : undefined}>
        {retry ? "Error de guardado" : unreviewed ? `La ${positionLabel(draft, unreviewed, true)} tiene valores sin registrar` :
          bulk ? "Revisa las series pendientes" : "Revisar sesión"}
      </h2>
      {unreviewed ? <>
        <p>{exerciseName(unreviewed)} · {editText(unreviewed)}</p>
        <button type="button" onClick={() => setExclude([...exclude, unreviewed.positionId])}>Guardar sin esos valores</button>
      </> : <>
        {planned ? <p>{complete ? "" : "Has registrado "}{covered} de {series(planned)} de trabajo</p>
          : <p>{planned === undefined ? "Sesión libre · Sin plan previsto" : "Sin objetivo de trabajo"} · {series(work.length)} de trabajo</p>}
        {!!planned && extra > 0 && <p>Extras · {series(extra)}</p>}
        {warmups > 0 && <p>Aproximaciones · {warmups}</p>}
        {empty && <p>Cierre vacío</p>}
        {!empty && noWork && <p>Las aproximaciones no suman volumen de trabajo.</p>}
        {start.origin.kind === "routine" && start.occurrenceId && <ReservedAppointment start={start} />}
        <p>Inicio · <time dateTime={start.startedAt}>{dateLabel(start.habitDate)} a las{" "}
          {new Date(start.startedAt).toLocaleTimeString("es-ES", {
            timeZone: start.startZone, hour: "2-digit", minute: "2-digit", timeZoneName: "short",
          })}</time>. Esta fecha contará como día de entreno.</p>
        {done.map(row => (
          <button type="button" key={row.positionId} className="ms-row" onClick={() => onEdit(row)}>
            <strong>{exerciseName(row)} · {positionLabel(draft, row)}</strong>
            <span>{recordedText(row)}</span>
            <span>Corregir {positionLabel(draft, row, true)}</span>
          </button>
        ))}
        {[...skipped, ...removed].map(row => <p key={row.positionId}>
          {exerciseName(row)} · {positionLabel(draft, row)} · {row.state === "skipped" ? "Omitida" : "Quitada"}
        </p>)}
        {edited.map(row => <p key={row.positionId}>{exerciseName(row)} · {positionLabel(draft, row)} · Ajustes excluidos · {editText(row)}</p>)}
        {eligible.length > 0 && !bulk && <button type="button" onClick={() => setChecked(eligible.map(p => p.positionId))}>
          {eligible.length === 1 ? "También hice la pendiente" : `También hice las ${eligible.length} pendientes`}
        </button>}
        {bulk && <>
          {eligible.some(p => p.proposal?.rir != null) &&
            <p>El RIR de estas series quedará como objetivo confirmado, sin valoración del esfuerzo.</p>}
          {eligible.map(row => (
            <div className="ms-row" key={row.positionId}>
              <label>
                <input type="checkbox" checked={ids.includes(row.positionId)}
                  onChange={event => setChecked(event.target.checked ? [...ids, row.positionId] :
                    ids.filter(id => id !== row.positionId))} />
                {exerciseName(row)} · {positionLabel(draft, row)} · {figuresText(row)}
              </label>
              <button type="button" aria-label={`Editar ${positionLabel(draft, row, true)} · ${exerciseName(row)}`}
                onClick={() => onEdit(row)}>Editar {positionLabel(draft, row, true)}</button>
            </div>
          ))}
          <button type="button" onClick={() => setChecked(null)}>Volver a lo registrado</button>
        </>}
        {!complete && <button type="button" onClick={() => onContinue(eligible[0])}>Anotar lo que hice</button>}
        <label>Motivo opcional<input value={reason} onChange={e => setReason(e.target.value)} readOnly={busy} /></label>
        {empty && <button type="button" className="ms-danger" onClick={onDiscard}>Descartar sesión</button>}
      </>}
      <button type="button" onClick={() => onContinue()}>Seguir entrenando</button>
      <p className={error ? "ms-error" : "ms-note"} role="status" id="ms-close-error">{error || notice}</p>
      <button type="button" className="ms-primary" data-intent="close" aria-disabled={busy} onClick={save}>{action}</button>
    </section>
  );
}
