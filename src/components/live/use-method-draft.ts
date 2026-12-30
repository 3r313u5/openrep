import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { ActiveSession, Edit, Failure, MethodClient, MethodState } from "@/lib/method-client/types";
import { editGeneration, forgetEdit, includesInput, matchesBase, pendingEdit, purgeEdit, readableCopy, rememberEdit,
  same, type Input } from "./session-edit";

/** P5 ya observa todas las publicaciones, incluso con el editor desmontado en Hoy. */
export function purgeSessionEdit(client: MethodClient, state: MethodState): void {
  purgeEdit(client, state);
}

export const conflictWarning = "La sesión ha cambiado en otra pantalla. Compara los valores antes de continuar.";

export function useVisit(client: MethodClient) {
  const sequence = useRef(0);
  useLayoutEffect(() => () => { sequence.current++; }, [client]);
  return useCallback(() => {
    const turn = ++sequence.current;
    return () => sequence.current === turn && client.current();
  }, [client]);
}

type Task = (active: ActiveSession) => Promise<void> | void;

/**
 * Una única edición literal en vuelo. Cada pulsación sustituye el texto pendiente completo,
 * nunca la revisión. Los cambios de serie y el cierre esperan el último cursor escrito.
 */
export function useMethodDraft(client: MethodClient, initial: ActiveSession) {
  const [active, setActive] = useState(initial);
  const saved = useRef(initial);
  const [generation] = useState(() => editGeneration(client));
  const [resumed, setResumed] = useState(() => pendingEdit(client, initial));
  const pending = useRef(resumed);
  const [typing, setTyping] = useState<Input | null>(resumed?.input ?? null);
  const wanted = useRef<Input | null>(typing);
  const writing = useRef<Promise<boolean> | null>(null);
  const locked = useRef(false);
  const extensions = useRef<Edit[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [marking, setMarking] = useState(false);
  const [error, setError] = useState("");
  const [volatile, setVolatile] = useState(!!resumed);
  const [failed, setFailed] = useState(!!resumed?.failed);
  const [conflicting, setConflicting] = useState(!!resumed && !matchesBase(resumed, initial));
  const [checking, setChecking] = useState(false);
  const [pausedCheck, setPausedCheck] = useState({ snapshot: client.getSnapshot(), count: 0 });
  const checkingNow = useRef(false);
  const checkVisit = useVisit(client);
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
      if (!checkingNow.current && client.getSnapshot().active?.rev === saved.current.rev) void client.refresh();
    } else setError(message);
  }

  function current() {
    return mounted.current && client.current() && generation === editGeneration(client);
  }

  function clearInput() {
    forgetEdit(client, pending.current);
    pending.current = undefined;
    setResumed(undefined);
    wanted.current = null;
    setTyping(null);
    setVolatile(false);
    setFailed(false);
    setConflicting(false);
  }

  function protect(failure?: Failure) {
    if (!current()) return false;
    const edit = pending.current;
    setActive(saved.current);
    if (!edit) {
      // Un cursor sin cambio de valores no convierte lo guardado en texto en riesgo.
      clearInput();
    } else {
      setVolatile(true);
      if (failure?.reason === "conflict") fail(failure, conflictWarning);
      else if (failure && failure.reason !== "stale" && failure.reason !== "blocked") {
        edit.failed = true;
        setFailed(true);
      }
    }
    return false;
  }

  async function drain() {
    while (wanted.current) {
      const input = wanted.current;
      const { selection, adjustment } = input;
      const id = selection.positionId;
      const before = saved.current;
      const row = before.draft.positions.find(p => p.positionId === id);
      const state = client.getSnapshot();
      if (!current() || !row || !state.writable || !same(readableCopy(state), before)) return protect();
      const unchanged = same(row.adjustment, adjustment);
      if (unchanged && same(selection, before.selection)) break;
      const result = await client.session.edit(before, unchanged
        ? { type: "select", selection } : { type: "adjust", id, adjustment, selection });
      if (!result.ok) return protect(result);
      const next = result.value;
      if (next.draft.start.sessionId !== before.draft.start.sessionId || next.rev <= before.rev ||
        !includesInput(next, input) || !client.current() || !same(readableCopy(client.getSnapshot()), next)) return protect();
      if (!current()) {
        if (pending.current?.input === input) forgetEdit(client, pending.current);
        return false;
      }
      saved.current = next;
      if (wanted.current === input) break;
      // Una tecla posterior conserva su texto pero parte del resultado recién acreditado.
      if (pending.current) {
        pending.current.rev = next.rev;
        pending.current.selection = next.selection;
        pending.current.origin.adjustment = adjustment;
      }
    }
    if (!current()) return false;
    setActive(saved.current);
    clearInput();
    return true;
  }

  function flush() {
    if (!writing.current) writing.current = drain().finally(() => { writing.current = null; });
    return writing.current;
  }

  async function recover() {
    if (checkingNow.current || locked.current || !current() || conflicting) return;
    const valid = checkVisit();
    const requested = wanted.current;
    checkingNow.current = true;
    setChecking(true);
    try {
      if (!client.getSnapshot().writable) {
        const result = await client.refresh();
        if (!result.ok || !valid() || !current()) return;
      }
      const state = client.getSnapshot();
      const copy = readableCopy(state);
      if (!copy || !same(copy, saved.current)) return;
      if (!state.writable) {
        setPausedCheck(last => ({ snapshot: state, count: last.count + 1 }));
        return;
      }
      const edit = pending.current;
      if (!edit || requested !== edit.input || pendingEdit(client, copy) !== edit || !matchesBase(edit, copy)) return;
      await flush();
    } finally {
      checkingNow.current = false;
      if (valid() && current()) setChecking(false);
    }
  }

  // Solo al presentar una pregunta tras un registro confirmado. Un toque inmediato espera
  // a que termine esta escritura antes de sustituir la marca por la respuesta explícita.
  function present(action: Extract<Edit, { type: "answer" }>) {
    if (writing.current || !current() || !client.getSnapshot().writable || !same(saved.current, readableCopy(client.getSnapshot()))) return;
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

  function type(input: Input, cursorOnly = false) {
    const state = client.getSnapshot();
    if (locked.current || !current() || !readableCopy(state) || conflicting) return;
    const before = saved.current;
    const selection = wanted.current?.selection ?? before.selection;
    const adjustment = wanted.current ? wanted.current.adjustment : before.draft.positions
      .find(p => p.positionId === input.selection.positionId)?.adjustment;
    if (same(input.selection, selection) && same(input.adjustment, adjustment)) return;
    const edit = pending.current;
    if (cursorOnly) {
      // Tab a otro campo no edita. Se conserva el rango del campo realmente escrito.
      if (input.selection.field !== selection?.field || !same(input.adjustment, adjustment) ||
        (!edit && !state.writable)) return;
    } else {
      if (!writing.current && same(readableCopy(state), before) && before.draft.positions.some(p =>
        p.positionId === input.selection.positionId && same(p.adjustment, input.adjustment))) {
        clearInput();
        return;
      }
      if (!edit) pending.current = rememberEdit(client, before, input);
      setError("");
    }
    if (edit) edit.input = input;
    wanted.current = input;
    setTyping(input);
    if (!state.writable || volatile || edit?.failed) {
      setVolatile(true);
      return;
    }
    void flush();
  }

  function perform(task: Task, failureMessage?: string) {
    if (locked.current || !current() || volatile || !client.getSnapshot().writable) return;
    const valid = visit();
    locked.current = true;
    setBusy(true);
    setError("");
    void (async () => {
      try {
        if (!await flush()) {
          if (valid() && failureMessage && !pending.current) setError(failureMessage);
          return;
        }
        if (!valid()) return;
        if (!current() || !client.getSnapshot().writable) return;
        if (!same(readableCopy(client.getSnapshot()), saved.current)) {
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
    if (volatile || !client.getSnapshot().writable) return;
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
        if (!current() || !client.getSnapshot().writable) return;
        const result = await client.session.edit(next, action);
        if (!current()) return;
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

  function adopt(current: ActiveSession, keep?: Input) {
    if (locked.current || !same(readableCopy(client.getSnapshot()), current)) return;
    saved.current = current;
    clearInput();
    setActive(current);
    setError("");
    if (keep && !includesInput(current, keep)) {
      pending.current = rememberEdit(client, current, keep);
      wanted.current = keep;
      setTyping(keep);
      if (client.getSnapshot().writable) void flush();
      else setVolatile(true);
    }
  }

  const stillPaused = pausedCheck.snapshot === client.getSnapshot() ? pausedCheck.count : 0;
  return { active, typing, apply, type, present, busy, marking, perform, error, setError, volatile, adopt,
    failed, recover, checking, stillPaused, conflicting, resumed };
}
