import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useMethod } from "@/components/navigation/MethodContext";
import { dateLabel } from "@/components/profile/readings";
import type { SessionClosure, SessionStart } from "@/lib/method/contracts";
import { workPositions } from "@/lib/method/history";
import type { ConflictComparison, Operation } from "@/lib/method-client/types";
import { approximations, exerciseName, pendingClosure, positionLabel, recordedText, series, type Back } from "./method-session";
import { Sheet } from "./MethodFields";
import { same } from "./session-edit";
import { useVisit } from "./use-method-draft";

type Comparison = Extract<ConflictComparison, { kind: "POST /closures" }>;
type Choice = "account" | "free";
const unavailable = "No se ha podido consultar la versión de tu cuenta. Tu copia sigue aquí";
const changed = "La versión de tu cuenta ha cambiado. Revísala antes de elegir de nuevo.";

export function ImportedClosure() {
  const { go } = useMethod();
  const title = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { title.current?.focus(); }, []);
  return (
    <section className="ms-stack">
      <h2 ref={title} tabIndex={-1}>Importación pendiente</h2>
      <p>Para revisar la importación, abre Perfil, Ajustes y Tu cuenta.</p>
      <button type="button" data-navigate onClick={() => go("Perfil")}>Ir a Perfil</button>
    </section>
  );
}

export function closureTime(start: SessionStart) {
  const time = new Date(start.startedAt).toLocaleTimeString("es-ES", {
    timeZone: start.startZone, hour: "2-digit", minute: "2-digit", timeZoneName: "short",
  });
  return `${dateLabel(start.habitDate)} a las ${time}`;
}

export function ClosureFacts({ data }: { data: SessionClosure }) {
  const done = data.positions.filter(p => p.done);
  const work = workPositions(data).length;
  const warmups = done.length - work;
  return <>
    <time dateTime={data.start.startedAt}>{closureTime(data.start)}</time>
    <p>{series(work)} de trabajo{warmups > 0 && ` · ${approximations(warmups)}`}</p>
    {done.map(p => <p key={p.positionId}>
      {exerciseName(p)} · {positionLabel(data, p)} · {recordedText(p)}
    </p>)}
    {data.endReason && <p>Motivo · {data.endReason}</p>}
  </>;
}

function matches(value: ConflictComparison, op?: Operation): value is Comparison {
  return value.kind === "POST /closures" && op?.state === "conflict" && !op.imported && op.opId === value.opId &&
    op.rev === value.rev && op.resourceId === value.resourceId && same(op.frozen, value.local) &&
    (value.current.state === "voided" || (value.current.state === "completed" &&
      value.current.data.closure.start.sessionId === value.current.sessionId));
}

export function MethodConflict({ opId, sessionId, bindBack }: {
  opId: string; sessionId: string; bindBack?: Back;
}) {
  const { client, state, go } = useMethod();
  const visit = useVisit(client);
  const title = useRef<HTMLHeadingElement>(null);
  const account = useRef<HTMLHeadingElement>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const interruption = useRef<HTMLParagraphElement>(null);
  const choosing = useRef(false);
  const focusVersion = useRef(false);
  const locked = useRef(false);
  const needsProof = useRef(false);
  const leaving = useRef(false);
  const [query, setQuery] = useState<"opening" | "retry" | "idle">("opening");
  const reading = query !== "idle";
  const [resolving, setResolving] = useState(false);
  const [comparison, setComparison] = useState<Comparison>();
  const [choice, setChoice] = useState<Choice | null>(null);
  const [notice, setNotice] = useState("");
  const pending = pendingClosure(state, opId);
  const op = pending?.resourceId === sessionId && pending.state === "conflict" ? pending : undefined;
  const current = comparison && matches(comparison, op) ? comparison : undefined;
  const canChoose = (action: Choice) => state.writable && !current?.imported && current?.choices.includes(action) &&
    (action !== "free" || !state.active);
  // Si el hueco o el permiso se recuperan más tarde, la decisión sigue cancelada.
  if (choice && !canChoose(choice)) setChoice(null);

  const home = useCallback(() => {
    if (leaving.current || !client.current()) return;
    leaving.current = true;
    go("Hoy");
  }, [client, go]);

  useLayoutEffect(() => { title.current?.focus(); }, []);
  useLayoutEffect(() => {
    if (!op && !resolving) home();
    if (focusVersion.current) {
      focusVersion.current = false;
      account.current?.focus();
    } else if (choosing.current && !choice && notice) {
      // El aviso se inserta en la misma pintura en que la hoja devuelve el foco.
      const target = document.activeElement;
      if (target?.matches("button[data-intent]") && title.current?.parentElement?.contains(target)) {
        target.scrollIntoView({ block: "center", behavior: "instant" });
      }
    } else if (choosing.current && !choice && document.activeElement === document.body) {
      interruption.current?.focus();
    }
    choosing.current = !!choice;
  }, [op, resolving, home, comparison, reading, choice, notice]);

  const read = useCallback(async (again?: { prior: Comparison; action: Choice }) => {
    const displayed = pendingClosure(client.getSnapshot(), opId);
    if (!client.current() || locked.current || leaving.current || displayed?.state !== "conflict" || displayed.imported ||
      displayed.resourceId !== sessionId) return;
    const valid = visit();
    const authorized = () => valid() && !leaving.current;
    locked.current = true;
    setQuery(previous => previous === "opening" ? previous : "retry");
    setNotice("");
    try {
      const result = await client.operations?.compare({ opId, rev: displayed.rev }, authorized);
      if (!authorized()) return;
      const latest = pendingClosure(client.getSnapshot(), opId);
      const value = result?.ok && matches(result.value, latest) ? result.value : undefined;
      needsProof.current = false;
      focusVersion.current = !!value && document.activeElement === retry.current;
      setComparison(value);
      if (again) {
        if (value && same(value, again.prior)) setChoice(again.action);
        else {
          if (value) setNotice(changed);
          focusVersion.current = true;
        }
      }
    } finally {
      locked.current = false;
      if (authorized()) setQuery("idle");
    }
  }, [client, opId, sessionId, visit]);

  useEffect(() => {
    let mounted = true;
    queueMicrotask(() => { if (mounted) void read(); });
    return () => { mounted = false; };
  }, [read]);

  function choose(action: Choice) {
    if (!current || locked.current || !canChoose(action)) return;
    if (needsProof.current) void read({ prior: current, action });
    else setChoice(action);
  }

  async function resolve(value: Comparison, action: Choice) {
    const snapshot = client.getSnapshot();
    const api = client.operations;
    if (!api || !client.current() || locked.current || leaving.current || !snapshot.writable || value.imported ||
      !matches(value, pendingClosure(snapshot, opId)) || !value.choices.includes(action) ||
      (action === "free" && snapshot.active)) return;
    const valid = visit();
    const authorized = () => valid() && !leaving.current;
    locked.current = true;
    setResolving(true);
    setNotice("");
    try {
      // P4 vuelve a leer antes de aplicar la decisión. Conservamos la instancia que leyó.
      const result = await api.resolve(value, action, authorized);
      if (!authorized()) return;
      const latest = client.getSnapshot();
      const attempt = pendingClosure(latest, opId);
      if (result.ok && result.value.status === "resolved") {
        const { active } = result.value;
        if (!attempt && latest.status === "ready" && latest.readable && !latest.failure &&
          (action === "account" ? !active : active && active.draft.start.origin.kind === "free" &&
            !active.draft.start.occurrenceId && active.draft.start.sessionId !== sessionId && same(active, latest.active))) {
          leaving.current = true;
          if (action === "account") go("Hoy", "copia-retirada");
          else go("Sesión");
          return;
        }
      } else if (result.ok && result.value.status === "changed" && matches(result.value.comparison, attempt)) {
        setComparison(result.value.comparison);
        setNotice(changed);
        focusVersion.current = true;
        return;
      } else if (!result.ok && result.reason === "blocked" && action === "free" && latest.active) {
        // Otra pestaña ocupó el hueco. P4 exige una nueva comparación para la alternativa.
        needsProof.current = true;
        return;
      } else if (!result.ok && result.reason === "unavailable") {
        // P4 conserva la comparación al abortar la transacción. Confirmar de nuevo releerá ambas versiones.
        setNotice("No se pudo guardar el cambio en este dispositivo. Tu copia sigue aquí.");
        return;
      }
      setComparison(undefined);
      focusVersion.current = true;
    } finally {
      locked.current = false;
      if (authorized()) {
        setResolving(false);
        setChoice(null);
      }
    }
  }

  if (!op?.frozen || !client.current()) return null;
  if (current?.imported) return <ImportedClosure />;
  const voided = current?.current.state === "voided";
  const count = series(op.frozen.positions.filter(p => p.done).length);
  const appointment = op.failure?.code === "occurrence_conflict";
  const explanation = choice === "account" ? <p>Se quitará la copia de este dispositivo con {count}. {voided ?
    "La sesión de tu cuenta seguirá anulada." : "Se conservará la versión de tu cuenta."}</p> : <>
    <p>Abriremos tu copia con {count} para revisarla, sin cita. No se enviará todavía.</p>
    {!voided && <p>Si es el mismo entrenamiento, guardar esta sesión podría contar dos veces sus series.</p>}
  </>;
  return (
    <section className="ms-stack ms-conflict" data-appointment={appointment || undefined}>
      <h2 id="comparar-cierre" ref={title} tabIndex={-1}>Comparar versiones</h2>
      <section className="ms-stack">
        <h3 ref={account} tabIndex={-1} aria-describedby={notice === changed ? "ms-resolution" : undefined}>En tu cuenta</h3>
        {notice === changed && <p id="ms-resolution">{notice}</p>}
        {current?.current.state === "completed" ? <ClosureFacts data={current.current.data.closure} /> :
          voided ? <p>La sesión de tu cuenta fue anulada. La cita no se volverá a abrir.</p> :
          <p role="status">{reading ? "Consultando la versión de tu cuenta…" : unavailable}</p>}
        {(!current || (state.writable && !current.choices.length)) && query !== "opening" && <button type="button" ref={retry} aria-disabled={reading}
          onClick={() => void read()}>Volver a consultar</button>}
      </section>
      <section className="ms-stack">
        <h3>En este dispositivo</h3>
        <ClosureFacts data={op.frozen} />
      </section>
      <button type="button" data-navigate onClick={home}>Volver a Hoy</button>
      {notice && notice !== changed && <p role="status">{notice}</p>}
      {(!state.writable || state.active) && <p ref={interruption} tabIndex={-1}>
        {!state.writable ? "Ahora no se pueden guardar cambios. Tu copia sigue aquí." :
          "Termina o descarta tu sesión en curso antes de recuperar esta copia."}
      </p>}
      {current && <>
        {canChoose("account") && <button type="button" data-requires-write data-intent="account"
          aria-disabled={reading || resolving} onClick={() => choose("account")}>Conservar la de mi cuenta</button>}
        {canChoose("free") && <button type="button" data-requires-write data-intent="free"
          aria-disabled={reading || resolving} onClick={() => choose("free")}>Recuperar la mía en una sesión libre</button>}
        {choice && canChoose(choice) && <Sheet bindBack={bindBack} focusCancel cancelLabel="Seguir comparando"
          title={choice === "account" ? "¿Quitar mi copia de este dispositivo?" : "¿Recuperar en una sesión libre?"}
          description={appointment ? explanation : undefined}
          onClose={() => setChoice(null)} busy={resolving}>
          {!appointment && explanation}
          <button type="button" data-requires-write data-intent="resolve" aria-disabled={resolving}
            onClick={() => resolve(current, choice)}>
            {resolving ? "Comprobando…" : choice === "account" ? "Quitar mi copia" : "Recuperar mis series"}
          </button>
        </Sheet>}
      </>}
    </section>
  );
}
