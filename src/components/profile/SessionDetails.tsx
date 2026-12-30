import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useMethod } from "@/components/navigation/MethodContext";
import type { EffectiveSession, SessionPosition, SessionRead, SetCorrection, SetFigures } from "@/lib/method/contracts";
import { applyCorrection } from "@/lib/method/history";
import { sessionTimes, sessionTotals } from "@/lib/method/metrics";
import { exerciseById } from "@/lib/training-exercises";
import { confirmed, dateLabel, figuresText, modes, number, seriesText, totalText, value, type Completed } from "./readings";
import { historyError, Reading, Sheet, Status, Title, useAction, useBack, useObserved, useRead, useReadingFocus, type Back, type Scope } from "./controls";
import { FigureError, FiguresFields, readFigures } from "./Fields";
import { blocksEdit, SessionChanges, type SessionCheck } from "./SessionChanges";
import css from "./profile.module.css";

export function Totals({session}: {session: EffectiveSession}) {
  const totals = sessionTotals(session);
  const kg = totalText(totals);
  const {compliance, extras, tonnageCoverage} = totals;
  const times = sessionTimes(session);
  return <div className={css.stack}>
    <p className={css.value}>{seriesText(totals)}</p>
    {!compliance && <p>Sin plan previsto</p>}
    {!compliance && session.closure.mode === "empty" && <p>Cierre vacío</p>}
    {!compliance && session.closure.mode === "partial" && <p>Cierre parcial</p>}
    {compliance &&
      <p>{session.closure.mode === "complete" && compliance.planned > 0 && compliance.done === compliance.planned
        ? "Plan completado" : session.closure.mode === "empty" ? "Cierre vacío" : "Cierre parcial"}
        {compliance.planned > 0 && " · " + number(compliance.done / compliance.planned * 100) + " %"}
      </p>}
    {!!extras && compliance && <p>{extras} {extras === 1 ? "serie extra" : "series extra"}</p>}
    {kg && <p>Total, {kg} · {tonnageCoverage.counted} de {tonnageCoverage.of} con carga comparable</p>}
    {!kg && totals.workSets > 0 && !totals.workSeconds && <p>Sin carga total comparable</p>}
    <p className={css.muted}>Duración · {number(Math.round(times.totalSec))} s
      {times.includesBulk && " · Incluye series confirmadas en bloque"}</p>
  </div>;
}

export function PositionText({position}: {position: SessionPosition}) {
  const {done, perceived, target, kind, ordinal, state, loadMode} = position;
  return <>
    <p><strong>{exerciseById(position.variant)?.name} · {kind === "work" ? "Serie" : "Aproximación"} {ordinal}</strong></p>
    {done ? <>
      <p>{done.rev > 1 ? "Corregida" : "Hecha"} · {figuresText(done)} · {modes[loadMode]}</p>
      <p className={css.muted}>{done.source === "plan" ? "Confirmada en bloque" : "Registro individual"}
        {done.rir !== null && " · RIR " + number(done.rir) +
          (done.rirSource === "legacy" ? " sin verificar" : done.rirSource === "bulk_target" ? " · objetivo confirmado" : " informado")}
        {target?.rir != null && " · Objetivo de RIR " + number(target.rir)}
        {perceived && " · Percepción " + ("rir" in perceived ? number(perceived.rir) +
          (perceived.answer === "at_least" ? " o más" : "") : perceived.answer === "unknown" ? "No lo sé" : "omitida")}
      </p>
    </> : <p>{state === "removed" ? "Quitada" : state === "skipped" ? "Omitida" : "Sin hacer"}</p>}
  </>;
}

type Editing = {read: Completed; row?: SessionPosition};
type Update = {id?: string; text: string};

function ChangeSession({bindBack, editing: {read, row}, close, changed, latest, failed, writing, setWriting}: Back & {
  editing: Editing; close: (reload: boolean) => void; changed: (update: Update) => void;
  latest?: SessionRead; failed: boolean; writing: boolean; setWriting: (active: boolean) => void;
}) {
  const {client, state} = useMethod();
  const seen = useObserved();
  const action = useAction();
  const [validation, setValidation] = useState<FigureError>();
  const {sessionId, rev} = read;
  const conflict = latest && (latest.state !== "completed" || latest.rev !== rev);
  const outdated = !action.busy && (writing || conflict || failed);
  const reread = useRef<HTMLButtonElement>(null);
  const fromSubmit = useRef(false);
  const captureSubmit = useCallback((button: HTMLButtonElement | null) => {
    if (button) return () => { fromSubmit.current = document.activeElement === button; };
  }, []);
  useLayoutEffect(() => {
    if (outdated && fromSubmit.current && client.current() && document.activeElement === document.body)
      reread.current?.focus();
    fromSubmit.current = false;
  }, [client, outdated]);
  const date = read.data.closure.start.habitDate;
  const other = useRead(useCallback(async ({records, valid, state, seen}: Scope) => {
    const page = await value(records.history({from:date, to:date}));
    if (!valid() || page.nextCursor) return false;
    const items = seen.effective(page.items, state).filter(r => r.state !== "voided");
    return items.length === 1 && items[0].state === "completed" &&
      items[0].sessionId === sessionId && items[0].rev === rev;
  }, [sessionId, date, rev]), !row && !writing && !conflict);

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
        for (const key of keys) if (next[key] !== row.done[key]) changes[key] = next[key];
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
      setWriting(true);
      const result = await (correction ? records.correct(correction, rev) : records.voidSession(sessionId, rev));
      if (!valid()) return;
      if (!result.ok && result.reason === "stale") {
        setWriting(false);
        return;
      }
      if (!result.ok && result.reason === "invalid") {
        setWriting(false);
        action.setError("Revisa los valores. Se conserva tu edición.");
        return;
      }
      if (!result.ok || result.value.resourceId !== sessionId || !confirmed(result.value)) {
        action.setError(result.ok && result.value.state === "rejected" ? "Se ha rechazado el cambio. Revisa la sesión." :
          result.ok && result.value.state === "conflict" ? "El cambio está en conflicto. Revisa la sesión." :
          "No se ha podido confirmar el cambio. Vuelve a leer la sesión antes de editar.");
        return;
      }
      seen.observe({sessionId, rev:rev+1, state:correction ? "incomplete" : "voided"});
      if (result.value.current) seen.observe(result.value.current);
      const snapshot = client.getSnapshot();
      const fresh = await value(records.session(sessionId));
      if (!valid() || snapshot.activityRevision !== client.getSnapshot().activityRevision || fresh.sessionId !== sessionId) return;
      const [now] = seen.effective([fresh], snapshot);
      if (now.state === "voided" && fresh.state === "voided" && fresh.rev > rev) {
        changed({text:"Sesión anulada"});
        return;
      }
      const updated = now.data?.closure.positions.find(p => p.positionId === row?.positionId);
      if (!correction || now.state !== "completed" || !updated?.done || updated.done.rev <= correction.baseSetRev)
        throw new Error();
      const totals = sessionTotals(now.data);
      const kg = totalText(totals);
      changed({id:correction.positionId, text:"Serie corregida. " + (kg ? "Total, " + kg : seriesText(totals))});
    }, "No se ha podido comprobar el registro. Vuelve a leer la sesión.");
  }

  const cancel = () => close(writing);
  if (latest?.state === "voided") return <Sheet title="Sesión anulada" bindBack={bindBack} onClose={cancel}>
    <button type="button" onClick={cancel}>Volver</button>
  </Sheet>;
  return <Sheet title={row ? "Corregir una serie" : "Anular sesión"} bindBack={bindBack} onClose={cancel}>
    {conflict && <p role="status">La sesión ha cambiado. Comprueba el registro antes de continuar.</p>}
    {failed && <p role="status">No se ha podido comprobar la revisión actual.</p>}
    {row ? <form className={css.stack} onInput={() => setValidation(undefined)}
      onSubmit={event => {event.preventDefault(); save(event.currentTarget);}}>
      {!conflict && !failed && <PositionText position={row} />}
      <FiguresFields unit={row.unit} initial={row.done ?? undefined} validation={validation}/>
      <button type="button" onClick={cancel}>Cancelar</button>
      {action.error && <p className={css.error} role="alert">{action.error}</p>}
      {state.writable && !outdated && <button ref={captureSubmit} className={css.primary} aria-disabled={action.busy || !latest} type="submit">
        {action.busy ? "Guardando…" : "Guardar corrección"}</button>}
    </form> : <>
      <p>Se quitará del historial.{other.data && " Es la única del " + dateLabel(date, false) + ", así que ese día dejará de contar"}</p>
      <button type="button" data-initial onClick={cancel}>Conservar sesión</button>
      {action.error && <p role="alert" className={css.error}>{action.error}</p>}
      {state.writable && !outdated && <button ref={captureSubmit} className={css.danger} type="button" aria-disabled={action.busy || !latest}
        onClick={() => save()}>{action.busy ? "Anulando…" : "Confirmar anulación"}</button>}
    </>}
    {outdated && <button ref={reread} type="button" onClick={cancel}>Volver a leer</button>}
  </Sheet>;
}

function Recovery({incomplete, failed, retry, capture, secondary}: {
  incomplete: boolean; failed: boolean; retry: () => void; secondary: boolean;
  capture: (node: HTMLButtonElement | null) => void | (() => void);
}) {
  const [requested, mark] = useState(false);
  if (!incomplete && !requested) return <Reading failed={failed} retry={retry}/>;
  const waiting = !incomplete && !failed;
  return <div className={css.stack}>
    <p role="status">{failed ? historyError : waiting ? "Cargando tu historial" : "Falta parte de este registro"}</p>
    <button type="button" className={secondary ? undefined : css.primary} ref={capture} aria-disabled={waiting}
      onClick={() => {if (!waiting) {mark(true); retry();}}}>Recuperar</button>
  </div>;
}

export function SessionDetails({sessionId, positionId, bindBack, back, lookup}: Back & {
  sessionId: string; positionId?: string; back: (notice?: string) => void; lookup: SessionCheck;
}) {
  const {state, client} = useMethod();
  const [edit, setEdit] = useState<Editing>();
  const [writing, setWriting] = useState(false);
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
    const detail = await value(records.session(sessionId));
    if (!valid() || detail.sessionId !== sessionId) throw new Error();
    return seen.effective([detail], state)[0];
  }, [sessionId]), !writing, "activity", checking);
  const read = query.data;
  const pending = state.pending.find(op => blocksEdit(op, sessionId));
  useLayoutEffect(() => {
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
  }, [client, edit, read, sessionId]);
  function close(result?: Update, reload = false) {
    if (result && !result.id) return back(result.text);
    fromEditor.current = reload && !!pending;
    focus.current = fromEditor.current ? undefined : result?.id ?? edit?.row?.positionId;
    setWriting(false);
    setEdit(undefined);
    setNotice(result ? {text:result.text, revision:client.getSnapshot().activityRevision} : undefined);
    if (result || query.failed || reload) query.retry();
  }
  return <div ref={detail} className={css.stack}>
    <Title>Detalle de la sesión</Title>
    <button type="button" onClick={() => back()}>Volver a la lista</button>
    {!edit && <SessionChanges lookup={lookup} rows={read && [read]} restore={() => detail.current?.querySelector("h2")?.focus()}
      retry={query.failed ? query.retry : undefined}/>}
    {pending?.state === "conflict" && <p>Hay un conflicto con el cambio. Puedes consultar la sesión guardada.</p>}
    {pending?.state === "queued" && <p>Enviando el cambio…</p>}
    <Status>{read?.state === "completed" && notice?.revision === state.activityRevision && notice.text}</Status>
    {read?.state === "voided" ? <p>Sesión anulada</p> : read?.state !== "completed" ?
      (read || (!edit && (query.failed || !notice))) &&
        <Recovery incomplete={read?.state === "incomplete"} failed={query.failed} retry={query.retry} capture={capture}
          secondary={lookup.changes.length > 0}/> :
      <section className={css.panel} ref={preserve}>
        <h3>{dateLabel(read.data.closure.start.habitDate)} · {read.data.provenance === "legacy" ? "Sesión anterior" :
          read.data.closure.start.origin.kind === "free" ? "Sesión libre" : "Rutina"}</h3>
        <Totals session={read.data}/>
        <ul className={css.list}>
          {read.data.closure.positions.map(row => <li key={row.positionId} className={css.stack}>
            <PositionText position={row}/>
            {row.done && state.writable && !pending && <button type="button" ref={node => {
              if (node) buttons.current.set(row.positionId,node); else buttons.current.delete(row.positionId);
            }} onClick={() => {setNotice(undefined); setEdit({read,row});}}
              aria-label={"Corregir serie " + row.ordinal + " de " + exerciseById(row.variant)?.name}>Corregir serie</button>}
          </li>)}
        </ul>
        {state.writable && !pending && <button type="button" className={css.danger}
          onClick={() => {setNotice(undefined); setEdit({read});}}>Anular sesión</button>}
      </section>}
    {edit && <ChangeSession editing={edit} bindBack={bindBack} close={reload => close(undefined, reload)}
      latest={read} failed={query.failed} writing={writing} setWriting={setWriting} changed={close}/>}
  </div>;
}
