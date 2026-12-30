import { useLayoutEffect, useRef, useState } from "react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { useMethod } from "@/components/navigation/MethodContext";
import type { CurrentPlan, Failure, MethodRecords, Operation, Task } from "@/lib/method-client/types";
import s from "./Method.module.css";

export type BindBack = (close: () => void) => () => void;

export function useBack(bind: BindBack | undefined, close?: () => void) {
  const latest = useRef(close);
  useLayoutEffect(() => { latest.current = close; });
  const enabled = !!close;
  useLayoutEffect(() => {
    if (enabled) return bind?.(() => latest.current?.());
  }, [enabled, bind]);
}

export function Action({ primary, waiting, children, className = "", onClick, ...rest }:
  ButtonHTMLAttributes<HTMLButtonElement> & { primary?: boolean; waiting?: string | false }) {
  const locked = !!waiting || !!rest.disabled || rest["aria-disabled"] === true;
  return <button type="button" {...rest} className={`btn ${primary ? "btn-primary " + s.primary : ""} ${className}`}
    aria-disabled={locked || undefined} aria-busy={!!waiting || undefined}
    onKeyDown={event => { if (event.repeat && ["Enter", " "].includes(event.key)) event.preventDefault(); }}
    onClick={event => {
      if (locked) event.preventDefault();
      else onClick?.(event);
    }}>{waiting || children}</button>;
}

export function Sheet({ title, children, close, bindBack }: {
  title: string; children: ReactNode; close: () => void; bindBack?: BindBack;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useBack(bindBack, close);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    (node.querySelector<HTMLElement>("[data-first]") ?? node.querySelector("h3"))?.focus();
    return () => node.close();
  }, []);
  return <dialog ref={dialog} className={`modal ${s.sheet}`} aria-labelledby="plan-sheet-title"
    onCancel={e => { e.preventDefault(); close(); }}>
    <div className={s.stack}>
      <h3 tabIndex={-1} id="plan-sheet-title">{title}</h3>
      {children}
    </div>
  </dialog>;
}

export function focusField(form: HTMLFormElement, name: string) {
  const input = form.querySelector<HTMLElement>(`[name="${name}"]`);
  if (input) {
    input.closest("details")?.setAttribute("open", "");
    input.setAttribute("aria-invalid", "true");
    input.focus();
  }
}

export function numberOf(raw: string) {
  const value = raw.trim();
  return !value ? null : /^\d+(?:[.,]\d+)?$/.test(value) ? Number(value.replace(",", ".")) : NaN;
}

export const decimal = (n: number | null | undefined) => n == null ? "" : String(n).replace(".", ",");

export class Problem extends Error {
  constructor(message: string, readonly failure?: Failure) { super(message); }
}

export class PendingVersion extends Problem {}

export class PendingDraft extends Problem {
  constructor(readonly operation: Operation) {
    super("Falta confirmar el guardado. Comprueba su estado en Plan.", operation.failure);
  }
}

export class PendingConflict extends Problem {
  constructor(readonly operation: Operation) {
    super("La cuenta ha cambiado. El intento sigue en este dispositivo.", operation.failure);
  }
}

export class AgendaProblem extends Problem {
  constructor(failure?: Failure) { super("No se ha podido cargar tu agenda", failure); }
}

export const changed = () => new Problem("Tu rutina ha cambiado desde esta propuesta",
  { ok: false, reason: "conflict", code: "revision_conflict" });

const stale = Symbol("stale");
export type Visit = {
  records: MethodRecords;
  account: boolean;
  revision: () => number;
  readPlan: () => Promise<CurrentPlan>;
  read: <T>(task: Task<T>) => Promise<T>;
  save: (task: () => Task<Operation>) => Promise<void>;
  check: (write?: boolean) => void;
  current: () => boolean;
};

// La visita caduca aun si se vuelve a la misma vista con el mismo titular.
export function useTask(view: "Plan" | "Hoy") {
  const { client, state, view: current, target } = useMethod();
  const turn = useRef(0);
  const lock = useRef<number | null>(null);
  const [busy, setBusy] = useState("");
  const enabled = current === view && client.current() && state.readable && state.status === "ready" && !!client.records;
  useLayoutEffect(() => {
    const sequence = turn;
    return () => { sequence.current++; lock.current = null; };
  }, [client, enabled, target]);
  function cancel() {
    turn.current++;
    lock.current = null;
    setBusy("");
  }
  async function run(label: string, work: (visit: Visit) => Promise<void>, fail: (problem: Problem) => void) {
    const records = client.records;
    if (!enabled || !records || lock.current !== null || !client.current()) return;
    const seq = ++turn.current;
    lock.current = seq;
    setBusy(label);
    function current() {
      const now = client.getSnapshot();
      return seq === turn.current && client.current() && now.readable && now.status === "ready";
    }
    function check(write = false) {
      if (!current()) throw stale;
      if (write && !client.getSnapshot().writable) throw new Problem("Ahora solo puedes consultar. Tus cambios siguen aquí.");
    }
    async function read<T>(task: Task<T>) {
      const result = await task;
      check();
      if (!result.ok) {
        if (result.reason === "stale") throw new Problem("Ha cambiado la información. Vuelve a leerla.", result);
        if (result.code === "revision_conflict") throw changed();
        throw new Problem(result.code === "occurrence_conflict" ? "Esta cita ya está reservada. Vuelve a leer la agenda." :
          result.reason === "invalid" ? "Revisa los valores antes de continuar." :
            "No se ha podido completar la operación. Tus cambios siguen aquí.", result);
      }
      return result.value;
    }
    const revision = () => client.getSnapshot().agendaRevision;
    async function readPlan() {
      const expected = revision();
      const plan = await records!.currentPlan();
      check();
      if (expected !== revision()) throw new AgendaProblem({ ok: false, reason: "stale" });
      if (!plan.ok) throw new AgendaProblem(plan);
      return plan.value;
    }
    async function save(task: () => Task<Operation>) {
      check(true);
      const op = await read(task());
      if (op.state === "conflict") throw new PendingConflict(op);
      if (op.kind === "PUT /plans/{planId}/draft" &&
        (op.state === "acknowledged" || op.state === "uncertain" || op.state === "queued")) {
        throw new PendingDraft(op);
      }
      if (op.kind === "POST /plans/{planId}/versions" &&
        (op.state === "acknowledged" || op.state === "uncertain" || op.state === "queued")) {
        throw new PendingVersion("Comprueba el estado de la versión en Plan.");
      }
      if (op.state !== "local" && op.state !== "confirmed") {
        throw new Problem("Falta confirmar el cambio. Vuelve a leer antes de continuar.", op.failure);
      }
    }
    try {
      check();
      await work({ check, current, records, read, save, revision, readPlan, account: !state.guest });
    } catch (error) {
      if (seq === turn.current && client.current() && client.getSnapshot().readable && error !== stale) {
        fail(error instanceof Problem ? error : new Problem(error instanceof RangeError ? error.message :
          "No se ha podido completar la operación. Vuelve a leer."));
      }
    } finally {
      if (lock.current === seq) {
        lock.current = null;
        setBusy("");
      }
    }
  }
  return { enabled, busy, run, cancel };
}

export function ImportNotice() {
  const { go } = useMethod();
  return <div className={s.panel}>
    <p>Hay una importación en conflicto. Para revisarla, abre Ajustes y luego Tu cuenta en Perfil.</p>
    <Action onClick={() => go("Perfil")}>Ir a Perfil</Action>
  </div>;
}

export function AccessNotice() {
  const { client, state } = useMethod();
  const [retrying, setRetrying] = useState(false);
  if (!client.current() || state.status !== "blocked") return null;
  return <div className={s.surface}>
    <p>No se han podido leer los datos. Vuelve a comprobarlos antes de continuar.</p>
    <Action waiting={retrying && "Comprobando…"} onClick={async () => {
      setRetrying(true);
      await client.refresh();
      if (client.current()) setRetrying(false);
    }}>Reintentar</Action>
  </div>;
}
