import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, Ref } from "react";
import { useMethod } from "@/components/navigation/MethodContext";
import type { MethodRecords, MethodState } from "@/lib/method-client/types";
import { Observed, type Position } from "./readings";
import css from "./profile.module.css";

export type Back = { bindBack?: (close: () => void) => () => void };
const RecordsContext = createContext<Observed | null>(null);

export function Visit({ children }: { children: ReactNode }) {
  // Workspace desmonta la visita al cambiar de titular o generación.
  const [observed] = useState(() => new Observed());
  return <RecordsContext.Provider value={observed}>{children}</RecordsContext.Provider>;
}

export function useObserved() {
  const records = useContext(RecordsContext);
  if (!records) throw new Error("Falta la visita de Perfil.");
  return records;
}

export function useBack(bind: Back["bindBack"], close: () => void) {
  const latest = useRef(close);
  useLayoutEffect(() => { latest.current = close; });
  useLayoutEffect(() => bind?.(() => latest.current()), [bind]);
}

// Conservar el lugar de un control mientras su lectura cambia. Si la persona ya se ha
// desplazado a otro control, la respuesta no puede recuperar el foco.
export function useReadingFocus() {
  const place = useRef<{index: number; top: number; label: string} | null>(null);
  return useCallback((region: HTMLElement | null) => {
    if (!region) return;
    const controls = () => Array.from(region.querySelectorAll<HTMLElement>("button,input,select"));
    const label = (field: HTMLElement) => field.getAttribute("aria-label") ?? field.getAttribute("name") ??
      field.textContent?.split(" · ")[0] ?? "";
    const prior = place.current;
    place.current = null;
    if (prior && document.activeElement === document.body) {
      const field = controls()[prior.index];
      if (field && label(field) === prior.label) {
        field.focus({preventScroll:true});
        const box = field.getBoundingClientRect();
        const top = Math.max(8, Math.min(prior.top, window.innerHeight - box.height - 8));
        window.scrollBy({top:box.top - top, behavior:"instant"});
      }
    }
    return () => {
      const field = document.activeElement;
      if (field instanceof HTMLElement && region.contains(field)) {
        const index = controls().indexOf(field);
        if (index >= 0) place.current = {index, top:field.getBoundingClientRect().top, label:label(field)};
      }
    };
  }, []);
}

export type Scope = {
  records: MethodRecords;
  state: MethodState;
  seen: Observed;
  valid: () => boolean;
};

type Load<T> = (scope: Scope) => Promise<T>;
type Source = "activity" | "agenda" | "calendar" | "visit" | "document";
export function useRead<T>(load: Load<T>, enabled = true, source: Source = "activity", defer = false) {
  const {client, state, view, target} = useMethod();
  const seen = useObserved();
  const [attempt, retry] = useState(0);
  // Las medidas y referencias se verifican en el detalle. Sus páginas no traen revisiones.
  const activity = source === "activity" || source === "agenda";
  const revision = source === "document" ? state : activity ? state.activityRevision : undefined;
  const agenda = source === "agenda" || source === "calendar" ? state.agendaRevision : undefined;
  const scope = useMemo(() => ({client, revision, agenda, view, target, attempt, load, enabled}),
    [client, revision, agenda, view, target, attempt, load, enabled]);
  const [result, set] = useState<{scope: typeof scope; data?: T}>();
  const current = result?.scope === scope ? result : undefined;
  const settled = !!current;
  useEffect(() => {
    // Historial y la portada comparten el lector paginado de P4. Al volver,
    // una lectura vigente no se repite y una revisión nueva sí se consulta.
    if (defer || settled) return;
    const records = client.records;
    const state = client.getSnapshot();
    if (!enabled || !records || !state.readable || state.status !== "ready") return;
    let active = true;
    const valid = () => {
      if (!active || !client.current()) return false;
      const current = client.getSnapshot();
      return current.status === "ready" && current.readable &&
        (source !== "document" || current === revision) &&
        (!activity || current.activityRevision === revision) &&
        (agenda === undefined || current.agendaRevision === agenda);
    };
    if (valid()) load({records, state, seen, valid}).then(data => {
      if (valid()) set({scope, data});
    }, () => {
      if (valid()) set({scope});
    });
    return () => { active = false; };
  }, [scope, load, client, revision, activity, agenda, seen, enabled, source, defer, settled]);
  return { data: current?.data, failed: !!current && current.data === undefined,
    retry: useCallback(() => retry(n => n + 1), []) };
}

/** Una acción por control. Las escrituras de P4 publican un snapshot antes de resolver. */
export function useAction() {
  const {client, view, target} = useMethod();
  const sequence = useRef(0);
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useLayoutEffect(() => () => { sequence.current++; lock.current = false; }, [client, view, target]);

  async function run(action: (valid: () => boolean) => Promise<void>, fallback: string) {
    if (lock.current || !client.current()) return;
    const turn = ++sequence.current;
    const valid = () => turn === sequence.current && client.current() && client.getSnapshot().status === "ready";
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await action(valid);
    } catch (reason) {
      if (valid() && (reason as {reason?: string})?.reason !== "stale") setError(fallback);
    } finally {
      if (turn === sequence.current && client.current()) {
        lock.current = false;
        setBusy(false);
      }
    }
  }
  function cancel() {
    sequence.current++;
    lock.current = false;
    setBusy(false);
    setError("");
  }
  return { busy, run, error, setError, cancel };
}

export function Title({children}: {children: ReactNode}) {
  const ref = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { ref.current?.focus(); }, []);
  return <h2 tabIndex={-1} ref={ref}>{children}</h2>;
}

export function Sheet({title, onClose, bindBack, children}: Back & {
  title: string; onClose: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useBack(bindBack, onClose);
  useLayoutEffect(() => {
    const node = ref.current!;
    node.showModal();
    (node.querySelector<HTMLElement>("[data-initial]") ?? node.querySelector("h2"))?.focus();
    return () => node.close();
  }, []);
  return <dialog ref={ref} className={css.sheet} aria-labelledby={id}
    onCancel={event => {event.preventDefault(); onClose();}}>
    <div className={css.stack}>
      <h2 id={id} tabIndex={-1}>{title}</h2>
      {children}
    </div>
  </dialog>;
}

export const historyError = "No se ha podido cargar tu historial. No significa que esté vacío";

export function Reading({failed, retry, message = historyError, pending = "Cargando tu historial", retryRef}: {
  failed: boolean; retry: () => void; message?: string; pending?: string;
  retryRef?: Ref<HTMLButtonElement>;
}) {
  const [requested, mark] = useState(false);
  return <div className={css.stack}>
    <p role="status">{failed ? message : pending}</p>
    {(failed || requested) && <button type="button" ref={retryRef} className={css.primary} aria-disabled={!failed}
      onClick={() => {if (failed) { mark(true); retry(); }}}>{failed ? "Reintentar" : "Consultando…"}</button>}
  </div>;
}

export function Pager({page, move}: {page: Position; move: (next: Position) => void}) {
  const {cursors, index} = page;
  if (cursors.length < 2) return null;
  return <nav className={css.row} aria-label="Páginas">
    {index > 0 && <button type="button" onClick={() => move({cursors, index:index-1})}>Anterior</button>}
    <span>Página {index + 1}</span>
    {cursors[index+1] && <button type="button" onClick={() => move({cursors, index:index+1})}>Siguiente</button>}
  </nav>;
}

export function Status({children}: {children: ReactNode}) {
  return <p className={css.status} role="status" aria-atomic="true">{children}</p>;
}
