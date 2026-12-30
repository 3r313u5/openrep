import { useLayoutEffect, useRef, useState } from "react";
import { useMethod } from "@/components/navigation/MethodContext";
import type { DetailLevel, MethodLevel, MethodProfile, ResourceRead } from "@/lib/method/contracts";
import { Reading, useAction } from "./controls";
import { confirmed } from "./readings";
import css from "./profile.module.css";

type Choice = {rev: number; level?: MethodLevel; detail?: DetailLevel; submitted?: boolean};
type Props = {data?: ResourceRead<MethodProfile>; failed: boolean; retry: () => void};

export function ProfileSettings({data: read, failed, retry}: Props) {
  const {client, state} = useMethod();
  const action = useAction();
  const submitButton = useRef<HTMLButtonElement>(null);
  const [draft, setDraft] = useState<Choice>();
  const saved = read?.data;
  const level = draft?.level ?? saved?.level;
  const detail = draft?.detail ?? saved?.detail;
  const verified = draft?.submitted && read?.rev === draft.rev + 1 &&
    saved?.level === draft.level && saved?.detail === draft.detail;
  const changed = draft && read && draft.rev !== read.rev && !verified;
  const pending = state.pending.find(op => op.kind === "PUT /profile" && op.state !== "rejected");
  const checkable = pending && (pending.state === "uncertain" || pending.state === "acknowledged");
  const blocked = !read || action.busy || !state.writable || !!pending || !!changed;
  const dirty = level !== saved?.level || detail !== saved?.detail;
  const conflict = "Tu perfil ha cambiado. Revisa los ajustes actuales antes de guardar.";
  const failure = "No se han podido comprobar los ajustes.";
  const message = failed ? failure : !read ? "Consultando tus ajustes" : changed ? conflict :
    pending?.state === "conflict" ? "Hay un cambio en conflicto. Se muestran los ajustes vigentes." :
    action.error || (pending ? "Hay un cambio de perfil por confirmar." : verified ? "Ajustes guardados" :
      !state.writable ? "Perfil de solo lectura" : "");

  useLayoutEffect(() => {
    const button = submitButton.current;
    if (message && button && document.activeElement === button && client.current())
      button.scrollIntoView({block:"nearest", behavior:"instant"});
  }, [message, client]);

  function choose(choice: Partial<Pick<Choice, "level" | "detail">>) {
    if (!read || blocked) return;
    action.setError("");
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
        if (client.current()) retry();
        if (!valid() || (!result.ok && result.reason === "stale")) return;
        if (!result.ok || result.value.opId !== opId || result.value.kind !== pending.kind || !confirmed(result.value))
          action.setError(failure);
        else if (draft) setDraft({...draft, submitted:true});
      }, failure);
      return;
    }
    if (changed) {
      setDraft(undefined);
      action.setError("");
      return;
    }
    if (blocked || !dirty || !level || !detail) return;
    const {rev} = read;
    void action.run(async valid => {
      // La selección pertenece a la revisión mostrada, incluso tras volver de otra pestaña.
      const current = await records.profile();
      if (!valid()) return;
      if (!current.ok || current.value.rev !== rev) {
        action.setError(current.ok ? conflict : failure);
        retry();
        return;
      }
      if (!client.getSnapshot().writable) return;
      const next = {...(saved ?? {timeBudget:null, equipment:null}), level, detail};
      const result = await records.saveProfile(next, rev);
      if (client.current()) retry();
      if (!valid()) return;
      if (result.ok && result.value.kind === "PUT /profile" && confirmed(result.value))
        setDraft({rev, level, detail, submitted:true});
      else action.setError(!result.ok && result.reason === "conflict" ? conflict : failure);
    }, failure);
  }

  if (!read && !draft) return <Reading failed={failed} retry={retry}
    pending="Consultando tus ajustes" message="No se han podido consultar tus ajustes."/>;
  return <section className={css.panel}>
    <h3>Entrenamiento</h3>
    <label>Nivel
      <select value={level ?? ""} disabled={blocked}
        onChange={event => choose({level:event.target.value as MethodLevel})}>
        {!level && <option value="" disabled>Elige tu nivel</option>}
        <option value="beginner">Principiante</option>
        <option value="advanced">Avanzado</option>
      </select>
    </label>
    <p className={css.muted}>En avanzado puedes indicar las repeticiones en reserva (RIR) al registrar una serie.
      Cambiar de nivel conserva tu rutina y la sesión iniciada.</p>
    <label>Detalle
      <select value={detail ?? ""} disabled={blocked}
        onChange={event => choose({detail:event.target.value as DetailLevel})}>
        {!detail && <option value="" disabled>Elige la vista</option>}
        <option value="simple">Sencilla</option>
        <option value="detailed">Detallada</option>
      </select>
    </label>
    <p className={css.muted}>La vista detallada muestra qué ejercicios aportan series al músculo elegido.</p>
    <p role="status" className={failed || changed || action.error || pending?.state === "conflict" ? css.error : css.status}>
      {message}
    </p>
    <button type="button" ref={submitButton} onClick={failed ? retry : submit}
      aria-disabled={action.busy || (!failed && !checkable && !changed && (blocked || !level || !detail || !dirty))}>
      {action.busy ? "Comprobando…" : failed ? "Volver a leer" : checkable ? "Comprobar ahora" :
        changed ? "Ver ajustes actuales" : "Guardar ajustes"}
    </button>
  </section>;
}
