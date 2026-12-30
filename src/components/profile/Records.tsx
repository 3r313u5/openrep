import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { useMethod } from "@/components/navigation/MethodContext";
import { LOAD_MODES, MEASURE_TYPES } from "@/lib/method/contracts";
import type { LoadMode, MeasureType, StrengthReference, VariantId } from "@/lib/method/contracts";
import { estimateReference } from "@/lib/method/metrics";
import { exerciseById } from "@/lib/training-exercises";
import { validateOperationData } from "@/lib/method/validation";
import { weekFromInput } from "@/lib/training-model";
import { decimal, FigureError, FiguresFields, invalid, readFigures, VariantField } from "./Fields";
import { confirmed, dateLabel, documentKey, entryId, figuresText, first, modes, number, pageAt, today, type Entry } from "./readings";
import { Pager, Reading, Sheet, Status, Title, useAction, useBack, useObserved, useRead, useReadingFocus, type Back, type Scope } from "./controls";
import { ConflictReview, importHelp } from "./ConflictReview";
import type { ConflictComparison } from "@/lib/method-client/types";
import css from "./profile.module.css";

const types: Record<MeasureType, string> = {body_weight:"Peso", waist:"Cintura", hip:"Cadera", arm:"Brazo"};
const units = (type: MeasureType) => type === "body_weight" ? "kg" : "cm";
const missing = "No se ha podido comprobar el registro. Esto no confirma que se haya borrado.";

function isEntry(c: ConflictComparison) {
  return c.kind === "PUT /measures/{id}" || c.kind === "DELETE /measures/{id}" ||
    c.kind === "PUT /references/{id}" || c.kind === "DELETE /references/{id}";
}

// La baja puede estar acreditada aunque falte conciliar su recibo. Una
// consulta sigue disponible en la lista aunque ya no haya fila que abrir.
function DeletionReceipt({measure, id, restore, removed}: {
  measure: boolean; id?: string; restore: () => void; removed?: () => void;
}) {
  const {client, state} = useMethod();
  const seen = useObserved();
  const action = useAction();
  const title = useId();
  const [chosen, choose] = useState<string>();
  const kind = measure ? "DELETE /measures/{id}" : "DELETE /references/{id}";
  const pending = state.pending.filter(op => op.kind === kind && (!id || op.resourceId === id) &&
    (op.state === "acknowledged" || op.state === "uncertain"));
  const operation = pending.find(op => op.opId === chosen) ?? pending[0];
  const transfer = useRef(false);
  const capture = useCallback((button: HTMLButtonElement | HTMLSelectElement | null) => {
    if (button) return () => { if (document.activeElement === button) transfer.current = true; };
  }, []);
  useLayoutEffect(() => {
    if (transfer.current && client.current() && document.activeElement === document.body) restore();
    transfer.current = false;
  });
  if (!operation || !client.operations) return null;
  const {resourceId, opId, rev} = operation;
  const error = "No se ha podido consultar el recibo del borrado.";
  function check() {
    const {records, operations} = client;
    const snapshot = client.getSnapshot();
    if (!operations || !records || action.busy || !snapshot.readable || snapshot.status !== "ready" ||
      !snapshot.pending.includes(operation)) return;
    void action.run(async valid => {
      const result = await operations.check({opId, rev});
      if (!valid() || (!result.ok && result.reason === "stale")) return;
      if (!result.ok || result.value.opId !== opId || result.value.kind !== kind ||
        result.value.resourceId !== resourceId || result.value.state !== "confirmed") {
        action.setError(error);
        return;
      }
      if (removed && (await seen.detail(records, measure, resourceId, valid)).deleted && valid()) removed();
    }, error);
  }
  return <section className={css.panel}>
    <h3 id={title}>Recibo de borrado de {measure ? "medida" : "referencia"}</h3>
    {pending.length > 1 && <label>Recibo
      <select value={pending.indexOf(operation)} ref={capture} onChange={event => {
        choose(pending[event.target.selectedIndex].opId);
        action.setError("");
      }}>
        {pending.map((op,i) => <option value={i} key={op.opId}>Borrado {i+1}</option>)}
      </select>
    </label>}
    {action.error && chosen === opId && <p role="alert" className={css.error}>{action.error}</p>}
    <button key={opId} type="button" ref={capture} aria-describedby={title} aria-disabled={action.busy}
      onClick={() => {choose(opId); check();}}>{action.busy ? "Comprobando…" : "Comprobar ahora"}</button>
  </section>;
}

function Row({row}: {row: Entry}) {
  if ("measureId" in row) return <div>
    <h3>{types[row.type]} · {number(row.value)} {row.unit}</h3>
    <p>{dateLabel(row.measuredOn)} · {row.origin === "manual" ? "Manual" : "Importada"}</p>
  </div>;
  const estimate = estimateReference(row);
  return <div>
    <h3>{exerciseById(row.variant)?.name}</h3>
    <p>{row.kind === "tested_max" ? "Máximo probado" : "Referencia"} · {dateLabel(row.date)}</p>
    <p>{figuresText(row.figures)} · {modes[row.loadMode]}
      {row.figures.rir !== null && " · RIR " + number(row.figures.rir)}</p>
    {estimate && <p className={css.muted}>1RM estimado · {number(estimate.valueKg)} kg.
      Fórmula de Epley con el peso, las repeticiones y el RIR de esta referencia.</p>}
  </div>;
}

function RecordFields({measure, initial, draft, validation}: {
  measure: boolean; initial?: Entry; draft: Record<string, string>; validation?: FigureError;
}) {
  const ref = initial && "referenceId" in initial ? initial : undefined;
  const item = initial && "measureId" in initial ? initial : undefined;
  const [type, setType] = useState<MeasureType>((draft.type as MeasureType) ?? item?.type ?? "body_weight");
  const [variant, setVariant] = useState<VariantId | "">((draft.variant as VariantId) ?? ref?.variant ?? "");
  const [kind, setKind] = useState(draft.kind ?? (ref?.kind === "tested_max" ? "max" : ref?.figures.seconds != null ? "seconds" : "reps"));
  return <>
    <label>Fecha<input name="date" defaultValue={draft.date ?? item?.measuredOn ?? ref?.date ?? today()} placeholder="AAAA-MM-DD" /></label>
    {measure ? <>
      <label>Medida<select name="type" value={type} onChange={event => setType(event.target.value as MeasureType)}>
        {MEASURE_TYPES.map(name => <option key={name} value={name}>{types[name]}</option>)}
      </select></label>
      <label>Valor ({units(type)})<input name="value" inputMode="decimal" defaultValue={draft.value ?? item?.value?.toString().replace(".",",") ?? ""} /></label>
    </> : <>
      <VariantField variant={variant} change={setVariant}/>
      <label>Referencia<select name="kind" value={kind} onChange={e => setKind(e.target.value)}>
        <option value="reps">Serie reciente</option><option value="seconds">Serie por tiempo</option><option value="max">Máximo probado</option>
      </select></label>
      <label>Modo de carga<select name="mode" defaultValue={draft.mode ?? ref?.loadMode ?? "unknown"}>
        {LOAD_MODES.map(mode => <option key={mode} value={mode}>{modes[mode]}</option>)}
      </select></label>
      <FiguresFields key={kind} unit={kind === "seconds" ? kind : "reps"} max={kind === "max"}
        initial={ref?.figures} draft={draft} validation={validation}/>
    </>}
  </>;
}

function readForm(form: HTMLFormElement, measure: boolean, id: string, initial?: Entry): Entry {
  const data = new FormData(form);
  const date = String(data.get("date"));
  if (!weekFromInput(date)) invalid(form, "date", "Indica una fecha válida con el formato AAAA-MM-DD.");
  if (measure) {
    const type = data.get("type") as MeasureType;
    const row = {measureId:id, type, measuredOn:date, unit:units(type), value:decimal(data.get("value")),
      origin:initial && "measureId" in initial ? initial.origin : "manual"};
    if (!validateOperationData("PUT /measures/{id}", row)) invalid(form, "value", "Indica una medida mayor que cero.");
    return row;
  }
  if (!data.get("variant")) invalid(form, "variant", "Elige un ejercicio.");
  const max = data.get("kind") === "max";
  const seconds = data.get("kind") === "seconds";
  const figures = readFigures(form, seconds ? "seconds" : "reps", max);
  if (initial && "referenceId" in initial) {
    if (seconds && initial.figures.seconds !== null) figures.weightKg = initial.figures.weightKg;
    if (max && initial.kind === "tested_max") {
      figures.reps = initial.figures.reps;
      figures.rir = initial.figures.rir;
    }
  }
  if (!max && !seconds && !figures.reps) throw new FigureError(form, "reps", "Indica las repeticiones de la serie.");
  const row: StrengthReference = {referenceId:id, variant:data.get("variant") as VariantId,
    kind:max ? "tested_max" : "recent_set", date, figures, loadMode:data.get("mode") as LoadMode};
  if (!validateOperationData("PUT /references/{id}", row)) invalid(form, "kind", "Revisa los datos de la referencia.");
  return row;
}

type Detail = Back & {measure: boolean; id: string; creating: boolean; close: (text?: string) => void};
function EntryDetail({measure, id, creating: adding, bindBack, close}: Detail) {
  const {client, state} = useMethod();
  const [stage, change] = useState<"detail" | "edit" | "delete" | "verify">(adding ? "edit" : "detail");
  const seen = useObserved();
  const action = useAction();
  const [validation, setValidation] = useState<FigureError>();
  const key = documentKey(measure, id);
  const deleted = seen.removed(key);
  const [base, observe] = useState(0);
  const creating = adding && !base;
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [attempt, remember] = useState<string>();
  const [review, setReview] = useState<Entry>();
  const conflictButton = useRef<HTMLButtonElement>(null);
  const after = useRef<"compare" | "detail" | "edit" | null>(null);
  const preserve = useReadingFocus();
  // La acción verifica su propio resultado. Otra lectura simultánea del mismo
  // detalle invalidaría esa verificación en el transporte de cuenta.
  const query = useRead(useCallback(({records, valid}: Scope) =>
    seen.detail(records, measure, id, valid), [measure, id, seen]), !deleted && !action.busy && (!creating || stage === "verify"), "document");
  const current = query.data;
  const initial = current?.data ?? undefined;
  const rev = current?.rev ?? 0;
  const pending = state.pending.find(op => op.resourceId === id && op.state !== "rejected" &&
    op.kind.endsWith(measure ? "/measures/{id}" : "/references/{id}"));
  const label = measure ? "medida" : "referencia";
  const returnTo = useRef<"edit" | "delete" | null>(null);
  const editor = useRef<HTMLButtonElement>(null);
  const remove = useRef<HTMLButtonElement>(null);
  const formTitle = useRef<HTMLHeadingElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const transfer = useRef(false);
  const captureConflict = useCallback((button: HTMLButtonElement | null) => {
    conflictButton.current = button;
    if (button) return () => {
      // Una baja puede retirar el intento y la propia hoja durante la consulta.
      const active = document.activeElement;
      if (active === button || (active?.closest("dialog[open]") && detail.current?.contains(active)))
        transfer.current = true;
    };
  }, []);
  const capture = useCallback((panel: HTMLElement | null) => {
    if (!panel) return;
    const cleanup = preserve(panel);
    return () => {
      if (panel.contains(document.activeElement)) transfer.current = true;
      cleanup?.();
    };
  }, [preserve]);
  function restore() {
    detail.current?.querySelector("h2")?.focus();
  }
  useLayoutEffect(() => {
    if (after.current && client.current() && !action.busy) {
      if (after.current === "compare" && conflictButton.current) {
        conflictButton.current.focus();
        after.current = null;
      } else if (after.current !== "compare" && (current || deleted || query.failed)) {
        if (after.current === "edit" && formTitle.current) formTitle.current.focus();
        else restore();
        after.current = null;
      }
      return;
    }
    if (!transfer.current || (!deleted && !current && !query.failed)) return;
    transfer.current = false;
    if (client.current() && document.activeElement === document.body) restore();
  });
  function cancel() {
    if (creating) return close();
    action.cancel();
    setValidation(undefined);
    setReview(undefined);
    setDraft({});
    if (action.busy) query.retry();
    returnTo.current = stage === "edit" ? "edit" : "delete";
    change("detail");
  }
  useLayoutEffect(() => {
    if (stage === "edit" && !after.current) formTitle.current?.focus();
    if (returnTo.current && stage === "detail") {
      (returnTo.current === "edit" ? editor : remove).current?.focus();
      returnTo.current = null;
    }
  }, [stage]);
  useBack(bindBack, () => {
    if (!creating && stage === "edit") return cancel();
    close();
  });

  function submit(form?: HTMLFormElement) {
    const records = client.records;
    if (!records || pending || action.busy || state !== client.getSnapshot() || !state.writable || (!creating && !initial) || base !== rev) return;
    let entry: Entry | undefined;
    if (form) {
      try {entry = readForm(form, measure, id, initial);}
      catch (reason) {
        if (reason instanceof FigureError) {
          action.setError("");
          setValidation(reason);
        } else action.setError((reason as Error).message);
        return;
      }
    } else if (stage !== "delete" || rev < 1) return;
    void action.run(async valid => {
      const result = await (entry ? "measureId" in entry ? records.saveMeasure(entry, rev) : records.saveReference(entry, rev)
        : measure ? records.deleteMeasure(id, rev) : records.deleteReference(id, rev));
      if (!valid() || (!result.ok && result.reason === "stale")) return;
      if (!result.ok && result.reason === "invalid") {
        action.setError("Revisa los datos antes de guardar.");
        return;
      }
      const accepted = result.ok && confirmed(result.value) && result.value.resourceId === id;
      if (accepted) seen.document(key, rev + 1, false);
      change("verify");
      if (result.ok && result.value.state === "conflict" && result.value.resourceId === id) {
        remember(result.value.opId);
        after.current = "compare";
        return;
      }
      if (!accepted) {
        action.setError("No se ha podido confirmar el cambio. Comprueba la revisión vigente.");
        query.retry();
        return;
      }
      const snapshot = client.getSnapshot();
      const current = () => valid() && snapshot === client.getSnapshot();
      const fresh = await seen.detail(records, measure, id, current);
      if (!current()) return;
      if (fresh.rev <= rev || (!fresh.deleted && (!fresh.data || entryId(fresh.data) !== id)) || (!entry && !fresh.deleted))
        throw new Error();
      if (!fresh.deleted || document.activeElement === document.body)
        close(fresh.deleted ? "Registro eliminado" : "Registro guardado");
    }, missing);
  }

  return <div className={css.stack} ref={detail}>
    <Title>{creating ? "Añadir " + label : "Detalle de la " + label}</Title>
    <button type="button" onClick={() => close()}>Volver a la lista</button>
    <Status>{deleted ? "Registro eliminado" : action.busy ? "Comprobando el cambio…" : ""}</Status>
    {!action.busy && <DeletionReceipt measure={measure} id={id} restore={restore}/>}
    <ConflictReview bindBack={bindBack} trigger={captureConflict} operation={action.busy ? undefined : pending}
      message={"Hay un cambio en conflicto en esta " + label + "."}
      observed={c => {
        if (!isEntry(c) || c.resourceId !== id) return;
        if (c.current.deleted) {
          seen.document(key, c.current.rev, true);
          setDraft({});
          setReview(undefined);
          remember(undefined);
          query.retry();
        }
      }}
      versions={c => {
        if (!isEntry(c) || c.resourceId !== id || c.current.rev < rev) return;
        if (deleted || c.current.deleted) return {
          account:"Registro eliminado", local:"El intento ya no se puede aplicar.",
        };
        if (!c.current.data) return;
        return {
          account:<Row row={c.current.data}/>,
          local:c.local ? <Row row={c.local}/> : "Solicitaste borrar el registro.",
          review:c.local ? "Revisa los campos sobre la versión actual. Después podrás guardar." :
            "Revisa la versión actual antes de volver a confirmar el borrado.",
        };
      }}
      resolved={(c, edit) => {
        if (!isEntry(c) || c.resourceId !== id) return;
        const row = c.current.data;
        const revise = edit && !c.imported && row && !deleted;
        const keepFields = revise && attempt === c.opId && c.local && (
          "measureId" in row ? "measureId" in c.local && (draft.type || row.type === c.local.type) :
          "referenceId" in c.local && (draft.variant || row.variant === c.local.variant) &&
            (draft.kind || (row.kind === c.local.kind && (row.figures.seconds == null) === (c.local.figures.seconds == null))));
        setDraft(keepFields ? draft : {});
        setReview(revise && c.local ? c.local : undefined);
        remember(undefined);
        setValidation(undefined);
        action.setError("");
        observe(c.current.rev);
        change(revise ? c.local ? "edit" : "delete" : "detail");
        after.current = revise ? c.local ? "edit" : null : "detail";
        query.retry();
      }}/>
    {!deleted && !action.busy && (current || creating) && action.error && stage !== "delete" && !query.failed &&
      <p className={css.error} role="alert">{action.error}</p>}
    {deleted || action.busy ? null :
      (!creating || stage === "verify") && !current ? <Reading {...query} message={missing} pending="Consultando el registro…"/> :
      (stage === "edit" || stage === "delete") && base !== rev ? <div className={css.stack}>
        <p>El registro ha cambiado. Revisa la versión actual antes de continuar.</p>
        <button type="button" onClick={cancel}>Ver revisión actual</button>
      </div> :
      <section className={css.panel} ref={capture}>
        {initial && <><p className={css.muted}>Revisión {rev}</p><Row row={initial}/></>}
        {pending && pending.state !== "conflict" && <p>Hay un cambio por confirmar.</p>}
        {state.writable && !pending && (stage === "detail" || stage === "delete") && <>
          <button type="button" ref={editor} onClick={() => {observe(rev); change("edit");}}>Editar {label}</button>
          <button type="button" ref={remove} className={css.danger} onClick={() => {observe(rev); change("delete");}}>Borrar {label}</button>
        </>}
        {state.writable && !pending && stage === "edit" && <form className={css.stack} key={rev}
          onMouseDown={event => {
            // Al salir de un campo la barra vuelve a ser fija. Evitar que el
            // botón se mueva entre pulsar y soltar al final del formulario.
            const field = document.activeElement;
            if (event.button === 0 && event.target instanceof HTMLButtonElement &&
              field?.matches("input, select") && event.currentTarget.contains(field)) event.preventDefault();
          }}
          onChange={event => {
            setValidation(undefined);
            const field = event.target;
            if (field instanceof HTMLInputElement || field instanceof HTMLSelectElement)
              setDraft({...draft, [field.name]:field.value});
          }}
          onSubmit={event => {event.preventDefault(); submit(event.currentTarget);}}>
          {!creating && <h3 ref={formTitle} tabIndex={-1}>Editar {label}</h3>}
          {review && <div><p>Tu propuesta anterior. Revisa qué conservar.</p><Row row={review}/></div>}
          <RecordFields measure={measure} initial={initial} draft={draft} validation={validation}/>
          <button type="button" onClick={cancel}>Cancelar</button>
          <button className={css.primary} type="submit">Guardar {label}</button>
        </form>}
        {!pending && stage === "delete" && <Sheet bindBack={bindBack} title={"Borrar " + label} onClose={cancel}>
          {initial && <Row row={initial}/>}
          <p>Se borrará el registro y sus resultados derivados.</p>
          <button type="button" data-initial onClick={cancel}>Conservar {label}</button>
          {state.writable && <button className={css.danger} type="button"
            onClick={() => submit()}>Confirmar borrado</button>}
        </Sheet>}
        {stage === "verify" && <button type="button" onClick={() => close()}>Volver</button>}
      </section>}
  </div>;
}

export function Records({measure, bindBack}: Back & {measure: boolean}) {
  const {state} = useMethod();
  const [at, move] = useState(first);
  const [selected, select] = useState<{id:string; creating:boolean}>();
  const [notice, setNotice] = useState("");
  const focus = useRef<number | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const intro = useRef<HTMLParagraphElement>(null);
  const restore = () => (add.current ?? intro.current)?.focus();
  const capture = useCallback((node: HTMLUListElement | null) => {
    list.current = node;
    if (node) return () => {
      list.current = null;
      if (focus.current !== null || !node.contains(document.activeElement)) return;
      focus.current = Array.from(node.querySelectorAll("button")).findIndex(button => button === document.activeElement);
    };
  }, []);
  const query = useRead(useCallback(async ({records, valid, seen}: Scope) => {
    const page = await pageAt<Entry>(cursor => measure ? records.measures(cursor) : records.references(cursor), at, valid);
    if (!valid()) throw new Error();
    return {...page, items:await seen.page(records, page.items, measure, valid)};
  }, [measure, at]), !selected, "document");
  const page = query.data;
  useLayoutEffect(() => {
    if (selected || focus.current === null || (!page && !query.failed)) return;
    const buttons = list.current?.querySelectorAll("button");
    if (document.activeElement === document.body)
      (buttons?.[Math.min(focus.current, buttons.length - 1)] ?? add.current ?? intro.current)?.focus();
    focus.current = null;
  }, [selected, page, query.failed]);
  const label = measure ? "medida" : "referencia";
  const disputed = state.pending.filter(op => op.state === "conflict" &&
    op.kind.endsWith(measure ? "/measures/{id}" : "/references/{id}"));
  const conflicts = disputed.filter(op => !op.imported);
  if (selected) return <EntryDetail measure={measure} bindBack={bindBack} {...selected}
    close={text => {select(undefined); setNotice(text ?? "");}}/>;
  return <section className={css.panel}>
    <p ref={intro} tabIndex={-1}>{measure ? "Las medidas son opcionales" : "Las referencias son opcionales. No suman series al historial."}</p>
    {state.writable && <button ref={add} type="button" onClick={() => {
      focus.current = -1; select({creating:true, id:crypto.randomUUID()});
    }}>Añadir {label}</button>}
    <Status>{notice}</Status>
    {disputed.some(op => op.imported) && <p role="status">{importHelp}</p>}
    {conflicts.map((op, index) => <button key={op.opId} type="button" onClick={() => {
      focus.current = -1;
      select({id:op.resourceId, creating:false});
    }}>Revisar conflicto de {label}{conflicts.length > 1 && " " + (index + 1)}</button>)}
    <DeletionReceipt measure={measure} restore={restore} removed={() => setNotice("Registro eliminado")}/>
    {!page ? <Reading {...query} message="No se ha podido cargar esta lista." pending="Consultando registros…"/> : <>
      <ul className={css.list} ref={capture}>{page.items.map((row,index) =>
        <li key={entryId(row)} className={css.stack}>
          <Row row={row}/>
          <button type="button" onClick={() => {focus.current = index; select({id:entryId(row),creating:false});}}>Ver {label}</button>
        </li>)}
      </ul>
      <Pager page={page} move={next => {focus.current = 0; move(next);}}/>
    </>}
  </section>;
}
