import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { useMethod } from "@/components/navigation/MethodContext";
import type { DetailLevel, MethodLevel, MethodProfile, ResourceRead } from "@/lib/method/contracts";
import { Reading, useAction, type Back } from "./controls";
import { ConflictReview } from "./ConflictReview";
import { confirmed } from "./readings";
import css from "./profile.module.css";

type Choice = {rev: number; level?: MethodLevel; detail?: DetailLevel; submitted?: boolean};
type Props = Back & {data?: ResourceRead<MethodProfile>; failed: boolean; retry: () => void};
type Fields = Partial<Pick<MethodProfile, "level" | "detail">>;

function description(profile: MethodProfile) {
  return <div>
    <p><strong>Nivel</strong> {profile.level === "advanced" ? "Avanzado" : "Principiante"}</p>
    <p><strong>Detalle</strong> {profile.detail === "detailed" ? "Detallada" : "Sencilla"}</p>
  </div>;
}

const notSaved = "No se han podido guardar los ajustes. Puedes intentarlo otra vez";
const uncertain = "Falta comprobar el guardado de los ajustes.";

function visibleBottom() {
  const bar = document.querySelector(".primary-nav");
  return bar && getComputedStyle(bar).position === "fixed" ? bar.getBoundingClientRect().top : window.innerHeight;
}

// Solo la barra fija resta espacio a la ventana. Incluir el contorno de teclado.
function bottomOverflow(node: Element) {
  const box = node.getBoundingClientRect();
  const style = getComputedStyle(node);
  const ring = Math.max(0, parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth));
  if (!box.height || box.top < ring || box.left < ring || box.right + ring > window.innerWidth) return null;
  // Al recuperar Entrenamiento tras tocar Practicar el RIR, la casilla,
  // la etiqueta y el resultado de ese gesto deben quedar juntos sobre la barra.
  const label = node.matches('input[type="checkbox"]') ? node.closest("label") : null;
  const status = label?.nextElementSibling;
  const bottom = label && status?.matches('[role="status"]') && status.textContent
    ? Math.max(box.bottom + ring, status.getBoundingClientRect().bottom) : box.bottom + ring;
  return Math.max(0, Math.ceil(bottom - visibleBottom()));
}

export function ProfileSettings({data: read, failed, retry, bindBack}: Props) {
  const {client, state} = useMethod();
  const action = useAction();
  const help = useId();
  const levelInfo = useId();
  const detailInfo = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const [retried, setRetried] = useState(false);
  const beforeRetryEnds = useRef<"retry" | {node: Element; touchTop?: number} | null>(null);
  const captureRetry = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    let scrollAtFocus: number | null = window.scrollY;
    let tapped: Element | null = null;
    const main = button.closest("main");
    // Al deslizar, el navegador puede cancelar el puntero antes de actualizar scrollY.
    const moving = () => { scrollAtFocus = null; };
    const rememberTap = (event: MouseEvent) => {
      tapped = event.isTrusted && "pointerType" in event && event.pointerType === "touch" && event.target instanceof Element
        ? event.target.closest("button") : null;
      if (tapped) scrollAtFocus = window.scrollY;
    };
    const rememberScroll = () => {
      tapped = null;
      scrollAtFocus = window.scrollY;
      if (button.closest("[hidden]") || document.querySelector("dialog[open]")) setRetried(false);
    };
    main?.addEventListener("touchmove", moving, {passive:true});
    main?.addEventListener("click", rememberTap, true);
    document.addEventListener("focusin", rememberScroll);
    return () => {
      main?.removeEventListener("touchmove", moving);
      main?.removeEventListener("click", rememberTap, true);
      document.removeEventListener("focusin", rememberScroll);
      const active = document.activeElement;
      if (!document.hasFocus() || document.querySelector("dialog[open]")) return;
      if (active === button) beforeRetryEnds.current = "retry";
      else if (active && main?.contains(active) && window.scrollY === scrollAtFocus && bottomOverflow(active) === 0)
        beforeRetryEnds.current = {node:active, touchTop:active === tapped ? active.getBoundingClientRect().top : undefined};
    };
  }, []);
  const submitButton = useRef<HTMLButtonElement>(null);
  const transfer = useRef(false);
  const capture = useCallback((button: HTMLButtonElement | null) => {
    submitButton.current = button;
    if (button) return () => {transfer.current = document.activeElement === button;};
  }, []);
  const focus = useRef<"level" | "detail" | "title" | null>(null);
  const [draft, setDraft] = useState<Choice>();
  const [attempt, remember] = useState<{id: string; fields: Fields}>();
  const [notice, setNotice] = useState("");
  const [unverified, setUnverified] = useState(false);
  const saved = read?.data;
  const level = draft?.level ?? saved?.level;
  const detail = draft?.detail ?? saved?.detail;
  const verified = draft?.submitted && read?.rev === draft.rev + 1 &&
    saved?.level === draft.level && saved?.detail === draft.detail;
  const changed = draft && read && draft.rev !== read.rev && !verified;
  const pending = state.pending.find(op => op.kind === "PUT /profile" && op.state !== "rejected");
  const dispute = pending?.state === "conflict" ? pending : undefined;
  const checkable = pending ? pending.state === "uncertain" || pending.state === "acknowledged" : unverified;
  const blocked = !read || action.busy || !state.writable || !!pending || !!changed || unverified;
  const dirty = level !== saved?.level || detail !== saved?.detail;
  const first = !failed && read?.rev === 0 && read.data === null && !read.deleted &&
    state.status === "ready" && state.readable && state.writable && !pending && !changed && !unverified;
  const needLevel = first && !level && !!detail;
  const needDetail = first && !detail && !!level;
  const describe = (info: string) => first ? info + " " + help : info;
  const conflict = "Tu perfil ha cambiado. Revisa los ajustes actuales antes de guardar.";
  const message = pending?.state === "queued" ? "Guardando ajustes…" : checkable ? uncertain :
    failed ? "No se han podido consultar tus ajustes." : !read ? "Consultando tus ajustes" :
    changed ? conflict :
    action.error || notice || (verified ? "Ajustes guardados" :
      !state.writable ? "Perfil de solo lectura" : "");

  useLayoutEffect(() => {
    const active = beforeRetryEnds.current;
    beforeRetryEnds.current = null;
    if (active && read && client.current()) {
      if (active === "retry" && document.activeElement === document.body) title.current?.focus();
      else if (active !== "retry" && active.node === document.activeElement) {
        // Tras un toque, otro en el mismo sitio debe alcanzar el mismo botón.
        // Con teclado basta con recuperar la parte del contorno que se ocultó.
        const distance = active.touchTop === undefined ? bottomOverflow(active.node) :
          Math.round(active.node.getBoundingClientRect().top - active.touchTop);
        if (distance && distance > 0) window.scrollBy({top:distance, behavior:"instant"});
      }
    }
    const button = submitButton.current;
    if (focus.current && (read || failed) && client.current()) {
      const field = title.current?.closest("section")?.querySelector<HTMLSelectElement>(`select[name="${focus.current}"]`);
      (field && !field.disabled ? field : title.current)?.focus();
      focus.current = null;
    } else if (transfer.current && document.activeElement === document.body && client.current()) button?.focus();
    transfer.current = false;
    if ((message || dispute) && button && document.activeElement === button && client.current()) {
      button.scrollIntoView({block:"nearest", behavior:"instant"});
      const top = button.previousElementSibling?.getBoundingClientRect().top;
      if (top !== undefined && top < 0 && button.getBoundingClientRect().bottom - top + 12 < visibleBottom())
        window.scrollBy({top:Math.floor(top) - 6, behavior:"instant"});
    }
  }, [message, client, read, failed, dispute]);

  function choose(choice: Partial<Pick<Choice, "level" | "detail">>) {
    if (!read || blocked) return;
    action.setError("");
    setNotice("");
    setDraft({rev:read.rev, level, detail, ...choice});
  }

  function submit() {
    const {records, operations} = client;
    if (!records || !read || action.busy || client.getSnapshot() !== state || !state.readable) return;
    if (pending && checkable && operations) {
      const {opId, rev} = pending;
      if (!draft) setDraft({rev:read.rev, level, detail});
      void action.run(async valid => {
        const result = await operations.check({opId, rev});
        if (!valid() || (!result.ok && result.reason === "stale")) return;
        if (!result.ok || result.value.opId !== opId || result.value.kind !== pending.kind) {
          action.setError(uncertain);
          return;
        }
        if (result.value.state === "conflict") {
          retry();
          return;
        }
        if (!confirmed(result.value)) return;
        setUnverified(false);
        if (draft) setDraft({...draft, submitted:true});
        retry();
      }, uncertain);
      return;
    }
    if (unverified && !pending) {
      // Sin recibo identificable solo podemos consultar la revisión vigente.
      void action.run(async valid => {
        const current = await records.profile();
        if (!valid() || !current.ok) return;
        setUnverified(false);
        if (current.value.rev !== read.rev) retry();
        else action.setError("Aún no consta el guardado. Se conserva tu selección.");
      }, uncertain);
      return;
    }
    if (changed) {
      setDraft(undefined);
      action.setError("");
      return;
    }
    if (blocked || !dirty || !level || !detail) return;
    const {rev} = read;
    setNotice("");
    void action.run(async valid => {
      // La selección pertenece a la revisión mostrada, incluso tras volver de otra pestaña.
      const current = await records.profile();
      if (!valid()) return;
      if (!current.ok) {
        if (current.reason !== "stale") action.setError(notSaved);
        return;
      }
      if (current.value.rev !== rev) {
        action.setError(conflict);
        retry();
        return;
      }
      if (!client.getSnapshot().writable) return;
      const next = {...(saved ?? {timeBudget:null, equipment:null}), level, detail};
      // Un fallo de almacenamiento también puede ocurrir después del envío.
      const result = await records.saveProfile(next, rev);
      if (!valid() || (!result.ok && result.reason === "stale")) return;
      // Solo conocemos el cambio de esta orden si vimos su base y la emitimos aquí.
      if (result.ok) remember({id:result.value.opId, fields:{
        ...(level !== saved?.level && {level}), ...(detail !== saved?.detail && {detail}),
      }});
      if (result.ok ? result.value.state === "conflict" : result.reason === "conflict") {
        action.setError(conflict);
        retry();
      } else if (!result.ok) setUnverified(true);
      else if (result.value.state === "rejected") action.setError(notSaved);
      else if (result.value.kind === "PUT /profile" && confirmed(result.value)) {
        setDraft({rev, level, detail, submitted:true});
        retry();
      }
    }, uncertain);
  }

  const loading = !read && !draft;
  const heading = <div>
    {loading ? <Reading failed={failed} retry={() => {setRetried(true); retry();}} retryRef={captureRetry}
      pending="Consultando tus ajustes" message="No se han podido consultar tus ajustes."/> :
      <h3 ref={title} tabIndex={-1}>Entrenamiento</h3>}
    <p role="status" aria-atomic="true" className={retried && !loading ? css.status : undefined}>
      {retried && !loading && "Ajustes recuperados"}
    </p>
  </div>;
  if (loading) return <section>{heading}</section>;
  return <section className={css.panel + " " + css.training}>
    {heading}
    <label>Nivel
      <select name="level" value={level ?? ""} disabled={blocked} required={first} aria-describedby={describe(levelInfo)}
        onChange={event => choose({level:event.target.value as MethodLevel})}>
        {!level && <option value="" disabled>Elige tu nivel</option>}
        <option value="beginner">Principiante</option>
        <option value="advanced">Avanzado</option>
      </select>
    </label>
    {needLevel && <p>El nivel es necesario la primera vez.</p>}
    <p id={levelInfo} className={css.muted}>En avanzado puedes indicar las repeticiones en reserva (RIR) al registrar una serie.
      Cambiar de nivel conserva tu rutina y la sesión iniciada.</p>
    <label>Detalle
      <select name="detail" value={detail ?? ""} disabled={blocked} required={first} aria-describedby={describe(detailInfo)}
        onChange={event => choose({detail:event.target.value as DetailLevel})}>
        {!detail && <option value="" disabled>Elige la vista</option>}
        <option value="simple">Sencilla</option>
        <option value="detailed">Detallada</option>
      </select>
    </label>
    {needDetail && <p>El detalle es necesario la primera vez.</p>}
    <p id={detailInfo} className={css.muted}>La vista detallada muestra qué ejercicios aportan series al músculo elegido.</p>
    {first && <p id={help}>
      {needLevel ? "Falta elegir el nivel." : needDetail ? "Falta elegir el detalle." :
        "La primera vez, elige nivel y detalle. Después podrás cambiarlos por separado."}
    </p>}
    <ConflictReview operation={dispute} bindBack={bindBack} trigger={capture}
      message={dispute?.failure?.code === "revision_conflict" ? "Tus ajustes tienen otra versión en la cuenta." :
        "Hay un conflicto con el guardado de tus ajustes."} versions={c => {
        if (c.kind !== "PUT /profile") return;
        const saved = c.current.data;
        return {
          account:saved ? description(saved) : <p>Sin ajustes guardados</p>,
          local:description(c.local),
          review:attempt?.id === c.opId ? "Se abrirán los ajustes actuales con los campos que cambiaste." : {
            label:"Elegir de nuevo",
            description:"Se retirará tu cambio y verás los ajustes de tu cuenta. No se enviará nada",
          },
        };
      }} resolved={(c, edit) => {
        if (c.kind !== "PUT /profile") return;
        const fields = edit && attempt && c.opId === attempt.id ? attempt.fields : undefined;
        setDraft({rev:c.current.rev, level:c.current.data?.level, detail:c.current.data?.detail, ...fields});
        setUnverified(false);
        action.setError("");
        remember(undefined);
        setNotice(edit ? "Revisa los ajustes antes de guardar." : "Se han conservado los ajustes de tu cuenta.");
        focus.current = edit ? fields?.detail && !fields.level ? "detail" : "level" : "title";
        retry();
      }}/>
    {!dispute && <>
    <p role="status" className={failed || changed || action.error ? css.error :
      pending || unverified ? css.muted : css.status}>
      {message}
    </p>
    <button type="button" ref={capture} onClick={failed ? retry : submit}
      aria-describedby={first ? help : undefined}
      aria-disabled={action.busy || (!failed && !checkable && !changed && (blocked || !level || !detail || !dirty))}>
      {action.busy ? "Comprobando…" : failed ? "Volver a leer" : checkable ? "Comprobar ahora" :
        changed ? "Ver ajustes actuales" : "Guardar ajustes"}
    </button>
    </>}
  </section>;
}
