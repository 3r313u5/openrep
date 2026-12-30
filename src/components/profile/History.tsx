import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useMethod } from "@/components/navigation/MethodContext";
import type { Task } from "@/lib/method-client/types";
import type { SessionRead, StrengthReference, VariantId } from "@/lib/method/contracts";
import { estimateReference, exerciseHistory, sessionTotals, type ExerciseHistory } from "@/lib/method/metrics";
import { exerciseById } from "@/lib/training-exercises";
import { weekFromInput } from "@/lib/training-model";
import { breakdown, collect, dateLabel, figuresText, first, modes, number, pageAt, positionName, removalNotice, sessionWhen, totalText, type Position } from "./readings";
import { Pager, Reading, Status, useRead, useReadingFocus, type Back, type Scope } from "./controls";
import { VariantField, invalid } from "./Fields";
import { Series, SessionDetails } from "./SessionDetails";
import { isChange, SessionChanges, useSessionCheck } from "./SessionChanges";
import css from "./profile.module.css";

type Location = { sessionId: string; positionId?: string };
type Open = (row: Location, button: HTMLButtonElement, recover?: true) => void;

function Trend({group, sessions, open, offset, set}: {
  group: ExerciseHistory; sessions: readonly SessionRead[]; open: Open; offset: number; set: (offset: number) => void;
}) {
  const {lastMark, bestEstimate, testedMax, references, series} = group;
  const from = bestEstimate?.from;
  const origin = from?.kind === "reference" ? references.find(r => r.referenceId === from.referenceId) :
    series.find(s => s.sessionId === from?.sessionId && s.positionId === from.positionId);
  const timeline = [
    ...series.map(row => ({date:row.date, key:row.sessionId + "/" + row.positionId, row, ref:null})),
    ...references.map(ref => ({date:ref.date, key:ref.referenceId, row:null, ref})),
  ].sort((a,b) => b.date.localeCompare(a.date));
  const start = Math.min(offset, Math.floor((timeline.length - 1) / 10) * 10);
  return <section className={css.panel}>
    <h3>{exerciseById(group.variant)?.name} · {group.unit === "seconds" ? "Tiempo" : "Repeticiones"} · {modes[group.loadMode]}</h3>
    {lastMark && <p>Última marca · {figuresText(lastMark.done)} · {dateLabel(lastMark.date)}</p>}
    {testedMax && <p>Máximo probado · {figuresText(testedMax.figures)} · {dateLabel(testedMax.date)}</p>}
    {bestEstimate && origin && <div>
      <p className={css.value}>1RM estimado · {number(bestEstimate.valueKg)} kg</p>
      <p className={css.muted}>Mejor estimación · {dateLabel(origin.date)} · {"done" in origin ? "Serie" : "Referencia"}
        {" · "}{figuresText("done" in origin ? origin.done : origin.figures)}</p>
      <p className={css.muted}>Fórmula de Epley con el peso, las repeticiones y el RIR indicado.</p>
    </div>}
    <ol className={css.list}>
      {timeline.slice(start, start + 10).map(({date,key,row,ref}) => {
        const data = row ? row.done : ref.figures;
        const estimate = row ? row.estimate : estimateReference(ref);
        const session = row && sessions.find(s => s.sessionId === row.sessionId)?.data;
        const position = session?.closure.positions.find(p => p.positionId === row?.positionId);
        const label = session && position ? positionName(session, position) : "Serie";
        const action = "Ver " + label.toLowerCase() + " del " + dateLabel(date, false);
        return <li key={key} className={css.stack}>
          <div>
            <p>{dateLabel(date)} · {row ? label + (row.done.rev > 1 ? " · Corregida" : "") :
              ref.kind === "recent_set" ? "Referencia" : "Máximo probado"}</p>
            <p>{figuresText(data)}{data.rir !== null && (row?.done.rirSource === "bulk_target"
              ? " · Objetivo RIR " + number(data.rir) + " · confirmado en bloque"
              : " · RIR " + number(data.rir) + (row?.done.rirSource === "legacy" ? " sin verificar" : ""))}</p>
            {estimate && <p className={css.muted}>1RM estimado · {number(estimate.valueKg)} kg</p>}
          </div>
          {row && <button type="button" onClick={e => open(row,e.currentTarget)}
            aria-label={action + " de " + exerciseById(group.variant)?.name}>
            {action}
          </button>}
        </li>;
      })}
    </ol>
    <div className={css.row}>
      {start > 0 && <button type="button" onClick={() => set(start-10)}>Más recientes</button>}
      {start + 10 < timeline.length && <button type="button" onClick={() => set(start+10)}>Más antiguas</button>}
    </div>
  </section>;
}

function ListRow({id, read, open, firstMissing, removed}: {
  id: string; read?: SessionRead; open: Open; firstMissing: boolean; removed: (id: string) => void;
}) {
  const capture = useCallback((button: HTMLButtonElement | null) => {
    if (button) return () => { if (document.activeElement === button) removed(id); };
  }, [id, removed]);
  // Entre dos lecturas conservar el control, nunca las cifras del corte anterior.
  if (!read) return <li className={css.stack}>
    <div/>
    <button ref={capture} type="button" aria-disabled="true" tabIndex={-1}>Consultando…</button>
  </li>;
  if (read.state === "voided") return null;
  if (read.state !== "completed") return <li className={css.stack}>
    <p>Falta parte de este registro</p>
    <button ref={capture} className={firstMissing ? css.primary : undefined} type="button" onClick={e => open(read,e.currentTarget,true)}>Recuperar</button>
  </li>;
  const t = sessionTotals(read.data);
  const {start, positions} = read.data.closure;
  const kind = read.data.provenance === "legacy" ? "Sesión anterior" : start.origin.kind === "free" ? "Sesión libre" : "Rutina";
  return <li className={css.stack}>
    <div>
      <h3>{kind} · {sessionWhen(read)}</h3>
      <p><Series lines={breakdown(read.data, t).lines}/></p>
      {!t.workSets && <p>Cuenta como día de entreno</p>}
      {totalText(t) && <p>{totalText(t)}</p>}
      {!t.compliance && <p>Sin plan previsto</p>}
      {positions.some(p => p.done && p.done.rev > 1) && <p className={css.muted}>Con correcciones</p>}
    </div>
    <button ref={capture} type="button" onClick={e => open(read, e.currentTarget)}
      aria-label={"Ver sesión del " + sessionWhen(read)}>
      Ver sesión
    </button>
  </li>;
}

type Filter = {from?: string; to?: string; variantId?: VariantId};
type ReturnPoint = {index: number; order: string[]; top?: number};
type Missing = {id: string; when?: string};

function returnPoint(ids: string[], index: number, top?: number): ReturnPoint {
  return {index, order:[...ids.slice(index), ...ids.slice(0, index).reverse()], top};
}

export function History({bindBack, timeline = false, advanced}: Back & {timeline?: boolean; advanced?: boolean}) {
  const {client, go, state} = useMethod();
  const [filter, setFilter] = useState<Filter>({});
  const [expanded, expand] = useState(false);
  const [filterFocus, keepFilter] = useState(false);
  const filterId = useId();
  const filtered = !!(filter.from || filter.to || filter.variantId);
  const [variant, setVariant] = useState<VariantId | "">("");
  const [error, setError] = useState("");
  const [at, move] = useState<Position>(first);
  const [offsets, setOffsets] = useState<Record<string, number>>({});
  const [selected, select] = useState<Location>();
  const recovery = useRef<Task<SessionRead> | undefined>(undefined);
  const lookup = useSessionCheck(selected);
  const [notice, setNotice] = useState<{id: string; text: string}>();
  const announceRemoval = useCallback((id: string, when?: string) => {
    // La consulta de un recibo puede devolver una baja que ya anunció la lista.
    setNotice(prior => prior?.id === id ? prior : {id, text:removalNotice(when)});
  }, [setNotice]);
  const list = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const preserve = useReadingFocus();
  const restore = useRef<ReturnPoint | null>(null);
  const previous = useRef<{at: Position; filter: Filter; times: Map<string, string | undefined>; missing?: Missing}>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const captureRetry = useCallback((button: HTMLButtonElement | null) => {
    retry.current = button;
    if (button) return () => {
      retry.current = null;
      if (document.activeElement === button) restore.current = returnPoint([], 0);
    };
  }, []);
  const enabled = !timeline || !!filter.variantId;
  const history = useRead(useCallback(async ({records, valid, state, seen}: Scope) => {
    const page = await pageAt(async cursor => {
      const read = await records.history({...filter,cursor});
      // Si se cruzó la publicación de otra pestaña, consultar una vez el corte nuevo.
      // Un fallo de transporte conserva el reintento manual.
      return !read.ok && read.reason === "stale" && valid() ? records.history({...filter,cursor}) : read;
    }, at, valid);
    if (!valid()) throw new Error();
    const rows = seen.effective(page.items, state).filter(row => row.state !== "voided");
    const prior = previous.current;
    let unresolved: Missing | undefined;
    if (prior?.at === at && prior.filter === filter) {
      const candidates = [...prior.times.keys()];
      if (prior.missing) candidates.push(prior.missing.id);
      const missing = candidates.filter(id => !rows.some(row => row.sessionId === id));
      // Una página puede omitir las bajas o desplazar una fila a otra página.
      // Solo un estado efectivo de la misma sesión permite anunciar la baja.
      const id = missing.find(id => seen.voided(id)) ?? missing[0];
      const when = id === prior.missing?.id ? prior.missing?.when : prior.times.get(id);
      if (id && !seen.voided(id)) {
        const detail = await records.session(id);
        if (!valid()) throw new Error();
        if (detail.ok && detail.value.sessionId === id) seen.effective([detail.value], state);
        // Otra pestaña pudo cambiar el corte antes de que llegue la señal de actividad.
        // Conservar la identidad para esa señal, sin reintentar en bucle ni asumir una baja.
        if (!detail.ok && detail.reason === "stale") unresolved = {id, when};
      }
      if (id && seen.voided(id)) announceRemoval(id, when);
    }
    return {page, rows, unresolved};
  }, [at, filter, announceRemoval]), enabled && !selected, "activity", !!lookup.busy);
  const refs = useRead(useCallback(async ({records, valid, seen}: Scope) => {
    const items = await collect(cursor => records.references(cursor), valid);
    if (!valid()) throw new Error();
    return (await seen.page(records, items, false, valid) as StrengthReference[]).filter(r => r.variant === filter.variantId &&
      (!filter.from || r.date >= filter.from) && (!filter.to || r.date <= filter.to));
  }, [filter]), timeline && enabled && !selected, "document");
  const data = useMemo(() => {
    if (!history.data || (timeline && !refs.data)) return;
    const groups = timeline ? exerciseHistory(history.data.rows, refs.data).filter(group => group.variant === filter.variantId) : [];
    return {...history.data, groups};
  }, [history.data, refs.data, filter.variantId, timeline]);
  const query = history.failed || !timeline ? history : refs;
  const [pageKeys, setPageKeys] = useState<{at: Position; filter: Filter; ids: string[]}>();
  const ids = !timeline && data ? data.rows.map(row => row.sessionId) : undefined;
  if (ids && (pageKeys?.at !== at || pageKeys.filter !== filter || pageKeys.ids.length !== ids.length ||
    ids.some((id,i) => pageKeys.ids[i] !== id))) setPageKeys({at, filter, ids});
  const updating = !data && !query.failed && !timeline && pageKeys?.at === at && pageKeys.filter === filter &&
    pageKeys.ids.length > 0;
  const rowIds = ids ?? (updating ? pageKeys.ids : data?.rows.filter(row => row.state === "incomplete").map(row => row.sessionId) ?? []);

  // Conservar solo el orden y la fecha conocida de la página, sin poner ID en el DOM.
  const capture = useCallback((region: HTMLDivElement | null) => {
    if (!region || !data) return;
    if (timeline) return preserve(region);
    const times = new Map(data.rows.map(row => [row.sessionId, sessionWhen(row)]));
    previous.current = {at, filter, times, missing:data.unresolved};
  }, [at, data, filter, preserve, timeline]);

  const removed = useCallback((id: string) => {
    if (restore.current || !previous.current) return;
    const ids = [...previous.current.times.keys()];
    const index = ids.indexOf(id);
    if (index >= 0) restore.current = returnPoint(ids, index);
  }, []);

  useLayoutEffect(() => {
    if (selected || !client.current() || (!data && !query.failed)) return;
    if (!restore.current) {
      const current = document.activeElement;
      if (current && list.current?.contains(current)) current.scrollIntoView({block:"nearest", behavior:"instant"});
      return;
    }
    const {index, order, top} = restore.current;
    restore.current = null;
    if (document.activeElement !== document.body) return;
    const buttons = list.current?.querySelectorAll<HTMLButtonElement>("li button");
    // Si cambió toda la página, conservar la posición entre las filas nuevas.
    // El título solo recibe el foco cuando no queda ninguna acción de fila.
    const id = order.find(id => data?.rows.some(row => row.sessionId === id));
    const match = id && data ? data.rows.findIndex(row => row.sessionId === id) : index;
    const target = query.failed ? retry.current : buttons?.[Math.min(match, buttons.length - 1)] ?? title.current;
    target?.focus({preventScroll:true});
    if (target && top !== undefined && (timeline || id === order[0]))
      window.scrollBy({top:target.getBoundingClientRect().top - top, behavior:"instant"});
    target?.scrollIntoView({block:"nearest", behavior:"instant"});
  }, [client, data, selected, query.failed, timeline]);

  function open(row: Location, button: HTMLButtonElement, recover?: true) {
    if (!client.current() || !client.records || !client.getSnapshot().readable || recovery.current) return;
    if (recover) recovery.current = client.records.session(row.sessionId, {recover:true});
    const index = timeline ? Array.from(list.current?.querySelectorAll("li button") ?? []).indexOf(button) :
      rowIds.indexOf(row.sessionId);
    restore.current = returnPoint(timeline ? [] : [...(previous.current?.times.keys() ?? [])], Math.max(index, 0), button.getBoundingClientRect().top);
    previous.current = null;
    setNotice(undefined);
    select({sessionId:row.sessionId, positionId:row.positionId});
  }

  function update(next: Filter) {
    setError("");
    setNotice(undefined);
    setOffsets({});
    setFilter(next);
    move(first);
    expand(false);
    title.current?.focus();
  }

  function apply(form: HTMLFormElement) {
    const fields = new FormData(form);
    const from = String(fields.get("from") || "") || undefined;
    const to = String(fields.get("to") || "") || undefined;
    try {
      if (timeline && !variant) invalid(form, "variant", "Elige la variante que quieres consultar.");
      if (from && !weekFromInput(from)) invalid(form, "from", "Revisa la fecha de inicio. Usa AAAA-MM-DD.");
      if (to && (!weekFromInput(to) || (from && from > to))) invalid(form,"to","Revisa la fecha final. Usa AAAA-MM-DD.");
    } catch (reason) {setError((reason as Error).message); return;}
    update({from,to,variantId:variant || undefined});
  }

  const conflicts = state.pending.filter(op => op.state === "conflict" && isChange(op));
  return <>
    <div className={css.stack} hidden={!!selected}>
      <h3 ref={title} tabIndex={-1}>{timeline ? "Cronología" : "Sesiones guardadas"}</h3>
      <Status>{notice?.text || (data?.page.restarted ? "Se ha actualizado la lista" : "")}</Status>
      {!timeline && !selected && conflicts.map((op, index) => {
        const row = data?.rows.find(r => r.sessionId === op.resourceId);
        const when = row && sessionWhen(row);
        return <button type="button" key={op.opId} onClick={e => open({sessionId:op.resourceId}, e.currentTarget)}>
          Revisar conflicto de {op.kind === "POST /sessions/{sessionId}/void" ? "anulación" : "corrección"}
          {conflicts.length > 1 && " " + (index + 1)}{when && " · " + when}
        </button>;
      })}
      {!timeline && (filtered || expanded || filterFocus || updating || !!data?.rows.length || (data && data.page.cursors.length > 1)) &&
        <div className={css.row}>
          <button type="button" aria-controls={filterId} aria-expanded={expanded}
            onFocus={() => keepFilter(true)} onBlur={() => keepFilter(false)}
            onClick={() => {setError(""); setVariant(filter.variantId ?? ""); expand(!expanded);}}>Filtrar</button>
          {filtered && <button type="button" onClick={() => {setVariant(""); update({});}}>Quitar filtros</button>}
        </div>}
      {!timeline && filtered && !expanded && <p className={css.muted}>
        {[filter.variantId && exerciseById(filter.variantId)?.name, filter.from && "Desde " + dateLabel(filter.from),
          filter.to && "Hasta " + dateLabel(filter.to)].filter(Boolean).join(" · ")}
      </p>}
      <form id={filterId} className={css.panel} hidden={!timeline && !expanded}
        onSubmit={event => {event.preventDefault(); apply(event.currentTarget);}}>
        {(timeline || expanded) && <>
          <VariantField all={!timeline} variant={variant} change={setVariant}/>
          <div className={css.row}>
            <label>Desde<input name="from" type="date" defaultValue={filter.from}/></label>
            <label>Hasta<input name="to" type="date" defaultValue={filter.to}/></label>
          </div>
          {error && <p role="alert" className={css.error}>{error}</p>}
          <button type="submit">{timeline ? "Ver evolución" : "Filtrar historial"}</button>
        </>}
      </form>
      {enabled && !selected && (!data && !updating ? <Reading {...query} retryRef={captureRetry} pending={notice ? "" : undefined}/> :
        <div className={css.stack} ref={capture} aria-busy={updating}>
        {timeline && filter.variantId && <p>{exerciseById(filter.variantId)?.name}</p>}
        <div ref={list} className={css.stack}>
          {timeline && data && data.groups.length > 0 && <>
            <p className={css.muted}>Marcas de las sesiones de esta página y referencias del periodo, por unidad y modo de carga.</p>
            {data.groups.map(group => {
              const key = group.unit + group.loadMode;
              return <Trend key={key} group={group} sessions={data.rows} open={open} offset={offsets[key] ?? 0}
                set={index => setOffsets({...offsets, [key]:index})}/>;
            })}
          </>}
          <ul className={css.list}>{rowIds.map(id =>
            <ListRow key={id} id={id} read={data?.rows.find(row => row.sessionId === id)} open={open} removed={removed}
              firstMissing={id === data?.rows.find(item => item.state === "incomplete")?.sessionId}/>)}</ul>
          {timeline && data && !data.groups.length && data.rows.length > 0 && data.rows.every(r => r.state === "completed") &&
            <p>Sin series de trabajo de esta variante en la página.</p>}
          {data && !data.rows.length && !data.groups.length && (filter.variantId || filter.from || filter.to || data.page.cursors.length > 1
            ? <p>Sin registros en esta página con estos filtros.</p>
            : <><p>{notice ? "No quedan sesiones guardadas" : "Aún no hay sesiones guardadas"}</p>
              <button className={css.primary} type="button" onClick={() => go("Hoy")}>Ir a Hoy</button></>)}
        </div>
        {data && <Pager page={data.page} move={next => {setNotice(undefined); setOffsets({}); move(next); title.current?.focus();}}/>}
      </div>)}
      {!timeline && !selected && <SessionChanges lookup={lookup} rows={data?.rows} restore={() => title.current?.focus()}
        onVoided={id => announceRemoval(id, previous.current?.times.get(id))} retry={history.failed ? history.retry : undefined}/>}
    </div>
    {selected && <SessionDetails {...selected} lookup={lookup} recoveryRef={recovery} bindBack={bindBack} advanced={advanced}
      back={text => {recovery.current = undefined; setNotice(text ? {id:selected.sessionId, text} : undefined); select(undefined);}}/>}
  </>;
}
