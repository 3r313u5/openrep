import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { ActiveSession, Edit, Failure, MethodClient, Selection } from "@/lib/method-client/types";
import type { PositionAdjustment } from "@/lib/method/contracts";

export const memoryWarning = "Tus cambios solo están en esta pantalla. Si la cierras o recargas, se pierden";
export const conflictWarning = "La sesión ha cambiado en otra pantalla. Compara los valores antes de continuar.";

export function useVisit(client: MethodClient) {
  const sequence = useRef(0);
  useLayoutEffect(() => () => { sequence.current++; }, [client]);
  return useCallback(() => {
    const turn = ++sequence.current;
    return () => sequence.current === turn && client.current();
  }, [client]);
}

type Input = { adjustment: PositionAdjustment | null; selection: Selection };
type Task = (active: ActiveSession) => Promise<void> | void;

/**
 * Una única edición literal en vuelo. Cada pulsación sustituye el texto pendiente completo,
 * nunca la revisión. Los cambios de serie y el cierre esperan el último cursor escrito.
 */
export function useMethodDraft(client: MethodClient, initial: ActiveSession) {
  const [active, setActive] = useState(initial);
  const saved = useRef(initial);
  const [typing, setTyping] = useState<Input | null>(null);
  const wanted = useRef<Input | null>(null);
  const writing = useRef<Promise<boolean> | null>(null);
  const locked = useRef(false);
  const extensions = useRef<Edit[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [marking, setMarking] = useState(false);
  const [error, setError] = useState("");
  const [volatile, setVolatile] = useState(false);
  const visit = useVisit(client);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  function fail(failure: Failure, message: string) {
    if (!mounted.current || !client.current() || failure.reason === "stale") return;
    if (failure.reason === "conflict") {
      setError(conflictWarning);
      void client.refresh();
    } else setError(message);
  }

  async function drain() {
    while (wanted.current) {
      const current = wanted.current;
      const { selection, adjustment } = current;
      const id = selection.positionId;
      const before = saved.current;
      const row = before.draft.positions.find(p => p.positionId === id);
      if (!client.current() || !row) return false;
      const unchanged = JSON.stringify(row.adjustment) === JSON.stringify(adjustment);
      if (unchanged && JSON.stringify(selection) === JSON.stringify(before.selection)) {
        wanted.current = null;
        break;
      }
      const result = await client.session.edit(before, unchanged
        ? { type: "select", selection } : { type: "adjust", id, adjustment, selection });
      if (!result.ok) {
        fail(result, memoryWarning);
        if (mounted.current && client.current()) setVolatile(true);
        return false;
      }
      saved.current = result.value;
      if (wanted.current === current) wanted.current = null;
    }
    if (mounted.current && client.current()) {
      setActive(saved.current);
      setTyping(null);
      setVolatile(false);
      setError(previous => previous === memoryWarning ? "" : previous);
    }
    return true;
  }

  function flush() {
    if (!writing.current) writing.current = drain().finally(() => { writing.current = null; });
    return writing.current;
  }

  // Solo al presentar una pregunta tras un registro confirmado. Un toque inmediato espera
  // a que termine esta escritura antes de sustituir la marca por la respuesta explícita.
  function present(action: Extract<Edit, { type: "answer" }>) {
    if (writing.current || !client.current() || saved.current.rev !== client.getSnapshot().active?.rev) return;
    setMarking(true);
    writing.current = client.session.edit(saved.current, action).then(result => {
      if (result.ok) {
        saved.current = result.value;
        if (mounted.current && client.current()) setActive(result.value);
      } else {
        fail(result, "La serie está registrada. No se pudo guardar la pregunta de práctica.");
      }
      return true;
    }).finally(() => {
      writing.current = null;
      if (mounted.current && client.current()) setMarking(false);
    });
  }

  function type(input: Input) {
    if (locked.current || !client.current()) return;
    const selection = wanted.current?.selection ?? saved.current.selection;
    const adjustment = wanted.current?.adjustment ?? saved.current.draft.positions
      .find(p => p.positionId === input.selection.positionId)?.adjustment;
    if (JSON.stringify(input.selection) === JSON.stringify(selection) &&
      JSON.stringify(input.adjustment) === JSON.stringify(adjustment)) return;
    wanted.current = input;
    setTyping(input);
    setError("");
    void flush();
  }

  function perform(task: Task, failureMessage?: string) {
    if (locked.current || !client.current()) return;
    const valid = visit();
    locked.current = true;
    setBusy(true);
    setError("");
    void (async () => {
      try {
        if (!await flush()) {
          if (valid() && failureMessage) setError(failureMessage);
          return;
        }
        if (!valid()) return;
        if (client.getSnapshot().active?.rev !== saved.current.rev) {
          setError(conflictWarning);
          return;
        }
        await task(saved.current);
      } finally {
        extensions.current = null;
        if (valid()) {
          locked.current = false;
          setBusy(false);
        }
      }
    })();
  }

  function apply(actions: Edit[], after?: Task, failureMessage = "No se ha podido guardar el cambio. Vuelve a intentarlo.") {
    // Solo +15 s acepta varios toques deliberados durante la transacción anterior.
    if (actions.length === 1 && actions[0].type === "extendRest") {
      if (extensions.current) {
        extensions.current.push(actions[0]);
        return;
      }
      if (!locked.current) extensions.current = actions;
    }
    perform(async before => {
      let next = before;
      for (const action of actions) {
        if (!mounted.current || !client.current()) return;
        const result = await client.session.edit(next, action);
        if (!mounted.current || !client.current()) return;
        if (!result.ok) {
          fail(result, failureMessage);
          return;
        }
        next = result.value;
        saved.current = next;
        setActive(next);
        if (client.getSnapshot().active?.rev !== next.rev) {
          setError(conflictWarning);
          return;
        }
      }
      await after?.(next);
    }, failureMessage);
  }

  function adopt(current: ActiveSession) {
    if (locked.current || client.getSnapshot().active?.rev !== current.rev) return;
    saved.current = current;
    wanted.current = null;
    setTyping(null);
    setActive(current);
    setVolatile(false);
    setError("");
  }

  return { active, typing, apply, type, present, busy, marking, perform, error, setError, volatile, adopt };
}
