import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useMethod } from "@/components/navigation/MethodContext";
import type { Task } from "@/lib/method-client/types";
import type { EffectiveSession, SessionPosition, SessionRead, SetCorrection, SetFigures } from "@/lib/method/contracts";
import { applyCorrection } from "@/lib/method/history";
import { sessionTimes, sessionTotals } from "@/lib/method/metrics";
import { exerciseById } from "@/lib/training-exercises";
import { breakdown, completionText, confirmed, dateLabel, figuresText, modes, number, positionName, removalNotice, seriesText, sessionWhen, totalText, value, type Completed } from "./readings";
import { historyError, Reading, Sheet, Status, Title, useAction, useBack, useObserved, useRead, useReadingFocus, type Back, type Scope } from "./controls";
import { FigureError, FiguresFields, readFigures } from "./Fields";
import { blocksEdit, isChange, SessionChanges, type SessionCheck } from "./SessionChanges";
import { ConflictReview } from "./ConflictReview";
import css from "./profile.module.css";

export function Series({lines}: {lines: readonly string[]}) {
  return <>{lines.map((line, i) => <span key={line} className={i ? css.muted : undefined}>
    {i > 0 && <br/>}{line}
  </span>)}</>;
}

export function Totals({session}: {session: EffectiveSession}) {
  const totals = sessionTotals(session);
  const kg = totalText(totals);
  const {compliance, tonnageCoverage} = totals;
  const {lines} = breakdown(session, totals);
  const times = sessionTimes(session);
  return <div className={css.stack}>
    <p className={css.value}><Series lines={lines}/></p>
    {!totals.workSets && <p>El {dateLabel(session.closure.start.habitDate, false)} cuenta como día de entreno.</p>}
    {!compliance && <p>Sin plan previsto</p>}
    {!compliance && session.closure.mode === "partial" && <p>Cierre parcial</p>}
    {compliance && totals.workSets > 0 &&
      <p>{session.closure.mode === "complete" && compliance.planned > 0 && compliance.done === compliance.planned
        ? "Plan completado" : "Cierre parcial"}
        {compliance.planned > 0 && " · " + completionText(totals)}
      </p>}
    {kg && <p>Total, {kg} · {tonnageCoverage.counted} de {tonnageCoverage.of} con carga comparable</p>}
    {!kg && totals.workSets > 0 && !totals.workSeconds && <p>Sin carga total comparable</p>}
    <p className={css.muted}>Duración · {number(Math.round(times.totalSec))} s
      {times.includesBulk && " · Incluye series confirmadas en bloque"}</p>
  </div>;
}

export function PositionText({session, position, advanced}: {
  session: EffectiveSession; position: SessionPosition; advanced: boolean;
}) {
  const {done, perceived, target, state, loadMode} = position;
  const bulk = done?.rirSource === "bulk_target";
  const showGoal = advanced && session.provenance === "method" && position.unit === "reps";
  return <>
    <p><strong>{exerciseById(position.variant)?.name} · {positionName(session, position)}</strong></p>
    {done ? <>
      <p>{done.rev > 1 ? "Corregida" : "Hecha"} · {figuresText(done)} · {modes[loadMode]}</p>
      <p className={css.muted}>{bulk && done.rir !== null ? "Objetivo RIR " + number(done.rir) + " · confirmado en bloque" :
        done.source === "plan" ? "Confirmada en bloque" : "Registro individual"}
        {showGoal && !bulk && (target?.rir == null ? " · Sin objetivo" : " · Objetivo " + number(target.rir))}
        {done.rirSource === "legacy" && done.rir !== null && " · RIR sin verificar · " + number(done.rir)}
      </p>
      {(showGoal || done.rirSource === "visible") && <p>RIR percibido · {done.rirSource === "visible" && done.rir !== null
        ? number(done.rir) : "Sin dato"}</p>}
      {perceived && <p>Respuesta al reto · {"rir" in perceived ? number(perceived.rir) +
          (perceived.answer === "at_least" ? " o más" : "") : perceived.answer === "unknown" ? "No lo sé" : "omitida"}</p>}
    </> : <p>{state === "removed" ? "Quitada" : state === "skipped" ? "Omitida" : "Sin hacer"}</p>}
  </>;
}

type Editing = {read: Completed; row?: SessionPosition; advanced?: boolean; proposal?: Partial<SetFigures>};
type Update = {id?: string; text: string};

function correctionText(fields: Partial<SetFigures>) {
  const parts: string[] = [];
  if (fields.weightKg !== undefined) parts.push(fields.weightKg === null ? "Sin peso" : number(fields.weightKg) + " kg");
  if (fields.reps != null) parts.push(number(fields.reps) + " repeticiones");
  if (fields.seconds != null) parts.push(number(fields.seconds) + " s");
  if (fields.rir !== undefined) parts.push(fields.rir === null ? "Sin RIR" : "RIR " + number(fields.rir));
  return parts.join(" · ");
}

function ChangeSession({bindBack, editing: {read, row, advanced = false, proposal}, close, changed, latest, failed, writing, setWriting, disputed}: Back & {
  editing: Editing; close: (reload: boolean) => void; changed: (update: Update) => void;
  disputed: (opId: string, correction?: SetCorrection) => void;
  latest?: SessionRead; failed: boolean; writing: boolean; setWriting: (active: boolean) => void;
}) {
  const {client, state} = useMethod();
  const seen = useObserved();
  const action = useAction();
  const [validation, setValidation] = useState<FigureError>();
  const {sessionId, rev} = read;
  const editRir = advanced && row?.unit === "reps" && read.data.provenance === "method";
  const perceived = row?.done?.rirSource === "visible" ? row.done.rir : null;
  const annulment = row ? undefined : state.pending.find(op =>
    op.kind === "POST /sessions/{sessionId}/void" && blocksEdit(op, sessionId));
  const conflict = latest && (latest.state !== "completed" || latest.rev !== rev);
  const outdated = !action.busy && (writing || !!annulment || conflict || failed);
  const reread = useRef<HTMLButtonElement>(null);
  const fromSubmit = useRef(false);
  const captureSubmit = useCallback((button: HTMLButtonElement | null) => {
    if (button) return () => { fromSubmit.current = document.activeElement === button; };
  }, []);
  useLayoutEffect(() => {
    if ((outdated || writing) && fromSubmit.current && client.current() && document.activeElement === document.body)
      reread.current?.focus();
    fromSubmit.current = false;
  }, [client, outdated, writing]);
  const date = read.data.closure.start.habitDate;
  const other = useRead(useCallback(async ({records, valid, state, seen}: Scope) => {
    const page = await value(records.history({from:date, to:date}));
    if (!valid() || page.nextCursor) return false;
    const items = seen.effective(page.items, state).filter(r => r.state !== "voided");
    return items.length === 1 && items[0].state === "completed" &&
      items[0].sessionId === sessionId && items[0].rev === rev;
  }, [sessionId, date, rev]), !row && !writing && !conflict);

  useLayoutEffect(() => {
    // A texto ampliado, la consecuencia del día puede llegar después del foco inicial.
    const sheet = reread.current?.closest("dialog");
    const button = document.activeElement;
    if (!client.current() || !sheet || !(button instanceof HTMLButtonElement) || !sheet.contains(button)) return;
    const bounds = sheet.getBoundingClientRect();
    const box = button.getBoundingClientRect();
    if (box.top < bounds.top + 6 || box.bottom > bounds.bottom - 6)
      button.scrollIntoView({block:"nearest", behavior:"instant"});
  }, [row, client, other.data, annulment?.state, action.busy, action.error]);

  function save(form?: HTMLFormElement) {
    const records = client.records;
    if (!records || !state.writable || state !== client.getSnapshot() || !latest || outdated || action.busy ||
      state.pending.some(item => blocksEdit(item, sessionId))) return;
    let correction: SetCorrection | undefined;
    if (row && row.done && form) {
      const changes: Partial<SetFigures> = {};
      try {
        const next = readFigures(form, row.unit);
        const keys = row.unit === "seconds" ? ["seconds", "rir"] as const : ["weightKg", "reps", "rir"] as const;
        for (const key of keys) {
          if (key === "rir" ? editRir && next.rir !== perceived : next[key] !== row.done[key]) changes[key] = next[key];
        }
      } catch (error) {
        if (!(error instanceof FigureError)) throw error;
        action.setError("");
        setValidation(error);
        return;
      }
      correction = {sessionId, positionId:row.positionId, baseSetRev:row.done.rev,
        correctedAt:new Date().toISOString(), changes};
      if (!applyCorrection(read, rev, correction)) {
        action.setError("Cambia una cifra de la serie y revisa sus valores.");
        return;
      }
    } else if (row) return;
    void action.run(async valid => {
      if (form && form.contains(document.activeElement) && document.activeElement instanceof HTMLInputElement)
        form.querySelector<HTMLButtonElement>("button[type=submit]")?.focus();
      setWriting(true);
      const result = await (correction ? records.correct(correction, rev) : records.voidSession(sessionId, rev));
      if (!valid()) return;
      if (!result.ok && result.reason === "stale") {
        action.setError("La sesión ha cambiado. Vuelve a leerla antes de editar.");
        return;
      }
      if (!result.ok && !correction) {
        action.setError(result.reason === "conflict" ? "La anulación está en conflicto. Revisa la sesión." :
          "No se pudo tramitar la anulación en este dispositivo. Revisa la sesión.");
        return;
      }
      if (!result.ok && result.reason === "invalid") {
        setWriting(false);
        action.setError("Revisa los valores. Se conserva tu edición.");
        return;
      }
      if (result.ok && result.value.state === "conflict" && result.value.resourceId === sessionId) {
        disputed(result.value.opId, correction);
        return;
      }
      if (!result.ok || result.value.resourceId !== sessionId || !confirmed(result.value)) {
        action.setError(result.ok && result.value.state === "rejected" ? "Se ha rechazado el cambio. Revisa la sesión." :
          result.ok && result.value.state === "conflict" ? "El cambio está en conflicto. Revisa la sesión." :
          result.ok && correction ? "No se ha podido confirmar el recibo. Puedes consultarlo en Historial." :
          "No se ha podido confirmar el cambio. Vuelve a leer la sesión antes de editar.");
        return;
      }
      seen.observe({sessionId, rev:rev+1, state:"incomplete"});
      if (result.value.current) seen.observe(result.value.current);
      const snapshot = client.getSnapshot();
      const fresh = await value(records.session(sessionId));
      if (!valid() || snapshot.activityRevision !== client.getSnapshot().activityRevision || fresh.sessionId !== sessionId) return;
      const [now] = seen.effective([fresh], snapshot);
      if (now.state === "voided" && fresh.state === "voided" && fresh.rev > rev) {
        changed({text:removalNotice(sessionWhen(read))});
        return;
      }
      const updated = now.data?.closure.positions.find(p => p.positionId === row?.positionId);
      if (!row || !correction || now.state !== "completed" || !updated?.done || updated.done.rev <= correction.baseSetRev)
        throw new Error();
      const totals = sessionTotals(now.data);
      const kg = totalText(totals);
      const label = positionName(read.data, row);
      changed({id:correction.positionId, text:label + " corregida" +
        (updated.kind === "warmup" ? "" : ". " + (kg ? "Total, " + kg : seriesText(totals)))});
    }, "No se ha podido comprobar el registro. Vuelve a leer la sesión.");
  }

  const cancel = () => close(writing || !!annulment);
  if (latest?.state === "voided") return <Sheet title="Sesión anulada" bindBack={bindBack} onClose={cancel}>
    <button type="button" onClick={cancel}>Volver</button>
  </Sheet>;
  if (!row) {
    // Una vez solicitada la baja, cerrar la hoja solo abandona la consulta.
    const asking = !action.busy && !outdated;
    const received = annulment?.state === "acknowledged";
    const uncertain = annulment?.state === "uncertain";
    const title = asking ? "Anular sesión" : received || uncertain ? "Anulación por confirmar" :
      action.busy ? "Anulación en curso" : "Revisar la sesión";
    const message = received ? "Solicitud recibida. Falta comprobar la sesión." :
      uncertain ? "No sabemos si se anuló la sesión. Puedes comprobarlo en el historial." :
      action.busy ? "Cerrar esta hoja no cancela la solicitud." :
      annulment?.state === "conflict" ? "La anulación está en conflicto. Revisa la sesión." :
      action.error || (failed ? "No se ha podido comprobar la revisión actual." :
        "La sesión ha cambiado. Comprueba el registro antes de continuar.");
    return <Sheet title={title} bindBack={bindBack} onClose={cancel}>
      {asking && <p>{sessionWhen(read)}</p>}
      <p role="status">{asking ? <>Se quitará del historial.
        {read.data.provenance === "method" && read.data.closure.start.origin.kind === "routine" &&
          " La cita no se volverá a abrir."}
        {other.data && " Es la única del " + dateLabel(date, false) + ", así que ese día dejará de contar."}</> : message}</p>
      <button ref={reread} type="button" data-initial onClick={cancel}>
        {asking ? "Conservar sesión" : action.busy ? "Cerrar" : "Ver estado de la sesión"}
      </button>
      {!outdated && (state.writable || action.busy) && <button ref={captureSubmit} className={css.danger} type="button"
        aria-disabled={action.busy || !latest} onClick={() => save()}>
        {action.busy ? (received ? "Consultando…" : "Anulando…") : "Confirmar anulación"}
      </button>}
    </Sheet>;
  }
  return <Sheet title={"Corregir " + positionName(read.data, row).toLowerCase()} bindBack={bindBack} onClose={cancel}>
    {!writing && conflict && <p role="status">La sesión ha cambiado. Comprueba el registro antes de continuar.</p>}
    {!writing && failed && <p role="status">No se ha podido comprobar la revisión actual.</p>}
    <form className={css.stack} onInput={() => setValidation(undefined)}
      onSubmit={event => {event.preventDefault(); save(event.currentTarget);}}>
      <fieldset className={css.stack} disabled={writing} hidden={writing}>
        {!conflict && !failed && <PositionText session={read.data} position={row} advanced={advanced}/>}
        <FiguresFields unit={row.unit} initial={row.done ? {...row.done, rir:perceived, ...proposal} : undefined}
          validation={validation} editRir={editRir} onClear={() => {setValidation(undefined); action.setError("");}}/>
      </fieldset>
      {(writing || action.error) && <p className={action.error ? css.error : undefined} role={action.error ? "alert" : "status"}>
        {action.error}{writing && " Cerrar esta hoja no cancela la solicitud."}
      </p>}
      <button ref={writing ? reread : undefined} type="button" onClick={cancel}>{writing ? "Cerrar" : "Cancelar"}</button>
      {(state.writable || action.busy) && !outdated && <button ref={captureSubmit} className={css.primary} aria-disabled={action.busy || !latest} type="submit">
        {action.busy ? "Guardando…" : "Guardar corrección"}</button>}
    </form>
    {!writing && outdated && <button ref={reread} type="button" onClick={cancel}>Volver a leer</button>}
  </Sheet>;
}

function Recovery({incomplete, failed, retry, recover, capture, secondary}: {
  incomplete: boolean; failed: boolean; retry: () => void; recover: () => void; secondary: boolean;
  capture: (node: HTMLButtonElement | null) => void | (() => void);
}) {
  const [requested, mark] = useState(false);
  if (!incomplete && !requested) return <Reading failed={failed} retry={retry}/>;
  const waiting = !incomplete && !failed;
  return <div className={css.stack}>
    <p role="status">{failed ? historyError : waiting ? "Cargando tu historial" : "Falta parte de este registro"}</p>
    <button type="button" className={secondary ? undefined : css.primary} ref={capture} aria-disabled={waiting}
      onClick={() => {if (!waiting) {mark(true); recover();}}}>Recuperar</button>
  </div>;
}

const readLevel = async ({records}: Scope) => (await value(records.profile())).data?.level === "advanced";

export function SessionDetails({sessionId, positionId, bindBack, back, lookup, recoveryRef, advanced}: Back & {
  sessionId: string; positionId?: string; back: (notice?: string) => void; lookup: SessionCheck;
  recoveryRef: RefObject<Task<SessionRead> | undefined>;
  advanced?: boolean;
}) {
  const {state, client} = useMethod();
  const seen = useObserved();
  const [edit, setEdit] = useState<Editing>();
  const [writing, setWriting] = useState(false);
  const [attempt, remember] = useState<{id: string; correction?: SetCorrection}>();
  const compare = useRef<HTMLButtonElement>(null);
  const after = useRef<"compare" | "detail" | null>(null);
  const [notice, setNotice] = useState<{text: string; revision: number}>();
  const preserve = useReadingFocus();
  const detail = useRef<HTMLDivElement>(null);
  const transfer = useRef(false);
  const fromEditor = useRef(false);
  const capture = useCallback((button: HTMLButtonElement | null) => {
    if (button) return () => { transfer.current = document.activeElement === button; };
  }, []);
  const focus = useRef(positionId);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  useBack(bindBack, () => back());
  // La conciliación ya consulta este mismo recurso. No adelantar otra
  // lectura del detalle mientras P4 pasa del recibo al estado efectivo.
  const checking = lookup.changes.some(op => op.opId === lookup.busy);
  const query = useRead(useCallback(async ({records, valid, seen, state}: Scope) => {
    // Consumir una sola vez la consulta iniciada por el botón, incluida la de la fila.
    // Las invalidaciones posteriores vuelven siempre a la lectura ordinaria.
    const request = recoveryRef.current;
    recoveryRef.current = undefined;
    const detail = await value(request ?? records.session(sessionId));
    if (!valid() || detail.sessionId !== sessionId) throw new Error();
    return seen.effective([detail], state)[0];
  }, [sessionId, recoveryRef]), !writing, "activity", checking);
  function recover() {
    if (recoveryRef.current || checking || !client.current() || !client.records || !client.getSnapshot().readable) return;
    recoveryRef.current = client.records.session(sessionId, {recover:true});
    query.retry();
  }
  const read = query.data;
  const level = useRead(readLevel, advanced === undefined && read?.state === "completed", "visit");
  const showRir = advanced ?? level.data ?? false;
  const voided = seen.voided(sessionId);
  const pending = state.pending.find(op => blocksEdit(op, sessionId));
  useLayoutEffect(() => {
    if (after.current && client.current()) {
      const target = after.current === "compare" ? compare.current : detail.current?.querySelector("h2");
      target?.focus();
      after.current = null;
      return;
    }
    const fromRecovery = transfer.current;
    transfer.current = false;
    const closed = fromEditor.current;
    fromEditor.current = false;
    if ((closed || (fromRecovery && read?.sessionId === sessionId && (read.state === "completed" || read.state === "voided"))) &&
        client.current() && document.activeElement === document.body) {
      detail.current?.querySelector("h2")?.focus();
      return;
    }
    if (!edit && read && focus.current) {
      buttons.current.get(focus.current)?.focus();
      focus.current = undefined;
    }
  }, [client, edit, read, sessionId, pending]);
  function close(result?: Update, reload = false) {
    if (result && !result.id) return back(result.text);
    fromEditor.current = reload;
    focus.current = fromEditor.current ? undefined : result?.id ?? edit?.row?.positionId;
    setWriting(false);
    setEdit(undefined);
    setNotice(result ? {text:result.text, revision:client.getSnapshot().activityRevision} : undefined);
    if (result || query.failed || reload) query.retry();
  }
  return <div ref={detail} className={css.stack}>
    <Title>Detalle de la sesión</Title>
    <button type="button" onClick={() => back()}>Volver a la lista</button>
    <Status>{!edit && voided ? "Sesión anulada" :
      read?.state === "completed" && notice?.revision === state.activityRevision && notice.text}</Status>
    <ConflictReview operation={!edit && pending && isChange(pending) ? pending : undefined}
      bindBack={bindBack} trigger={compare} message={<>
        Hay un conflicto con el cambio.
        {!voided && read?.state === "completed" && attempt?.id === pending?.opId && attempt?.correction &&
          " Tu corrección · " + correctionText(attempt.correction.changes)}
      </>}
      observed={c => {
        if (c.kind !== "POST /sessions/{sessionId}/corrections" && c.kind !== "POST /sessions/{sessionId}/void") return;
        if (c.current.sessionId !== sessionId) return;
        seen.observe(c.current);
        if (c.kind === "POST /sessions/{sessionId}/corrections" && c.current.state === "completed")
          remember({id:c.opId, correction:c.local});
        if (!read || read.rev < c.current.rev) query.retry();
      }}
      versions={c => {
        if (c.kind !== "POST /sessions/{sessionId}/corrections" && c.kind !== "POST /sessions/{sessionId}/void") return;
        const fresh = c.current;
        if (fresh.sessionId !== sessionId || (read && fresh.rev < read.rev) || fresh.state === "incomplete") return;
        if (fresh.state === "voided" || voided) return {account:"Sesión anulada", local:"Este cambio ya no se puede aplicar."};
        if (fresh.state !== "completed") return;
        if (c.kind === "POST /sessions/{sessionId}/void") return {
          account:<><p>{sessionWhen(fresh)}</p><Totals session={fresh.data}/></>,
          local:"Solicitaste anular la sesión.",
          review:"Se mostrará la sesión actual antes de volver a pedir confirmación.",
        };
        const row = fresh.data.closure.positions.find(r => r.positionId === c.local.positionId);
        return {
          account:row?.done ? <PositionText session={fresh.data} position={row} advanced={showRir}/> :
            "La serie ya no está disponible.",
          local:<p>Tu corrección · {correctionText(c.local.changes)}</p>,
          review:row?.done ? "Revisa las cifras que cambiaste sobre la serie actual. Después podrás guardar." : undefined,
        };
      }}
      resolved={(c, revise) => {
        if (c.kind !== "POST /sessions/{sessionId}/corrections" && c.kind !== "POST /sessions/{sessionId}/void") return;
        const fresh = c.current;
        if (fresh.sessionId !== sessionId) return;
        remember(undefined);
        if (revise && fresh.state === "completed" && !seen.voided(sessionId)) {
          if (c.kind === "POST /sessions/{sessionId}/void") setEdit({read:fresh});
          else {
            const row = fresh.data.closure.positions.find(r => r.positionId === c.local.positionId);
            if (row?.done) setEdit({read:fresh, row, advanced:showRir, proposal:c.local.changes});
          }
        } else {
          after.current = "detail";
          setNotice({text:"Se ha conservado la versión de tu cuenta.", revision:client.getSnapshot().activityRevision});
        }
        query.retry();
      }}/>
    {!edit && pending?.state === "queued" && <p>Esperando el recibo del cambio…</p>}
    {voided ? null : read?.state !== "completed" ?
      (read || (!edit && (query.failed || !notice))) &&
        <Recovery incomplete={read?.state === "incomplete"} failed={query.failed} retry={query.retry} recover={recover} capture={capture}
          secondary={lookup.changes.length > 0}/> :
      <section className={css.panel} ref={preserve}>
        <h3>{sessionWhen(read)} · {read.data.provenance === "legacy" ? "Sesión anterior" :
          read.data.closure.start.origin.kind === "free" ? "Sesión libre" : "Rutina"}</h3>
        <Totals session={read.data}/>
        <ul className={css.list}>
          {read.data.closure.positions.map(row => <li key={row.positionId} className={css.stack}>
            <PositionText session={read.data} position={row} advanced={showRir}/>
            {row.done && state.writable && !pending && <button type="button" ref={node => {
              if (node) buttons.current.set(row.positionId,node); else buttons.current.delete(row.positionId);
            }} onClick={() => {setNotice(undefined); setEdit({read,row,advanced:showRir});}}
              aria-label={"Corregir " + positionName(read.data, row).toLowerCase() + " de " + exerciseById(row.variant)?.name}>
              Corregir {positionName(read.data, row).toLowerCase()}
            </button>}
          </li>)}
        </ul>
        {state.writable && !pending && <button type="button" className={css.danger}
          onClick={() => {setNotice(undefined); setEdit({read});}}>Anular sesión</button>}
      </section>}
    {!edit && <SessionChanges lookup={lookup} rows={read && [read]} restore={() => detail.current?.querySelector("h2")?.focus()}
      retry={query.failed ? query.retry : undefined}/>}
    {edit && <ChangeSession editing={edit} bindBack={bindBack} close={reload => close(undefined, reload)}
      disputed={(id, correction) => {
        remember({id, correction});
        after.current = "compare";
        setWriting(false);
        setEdit(undefined);
        query.retry();
      }}
      latest={read} failed={query.failed} writing={writing} setWriting={setWriting} changed={close}/>}
  </div>;
}
