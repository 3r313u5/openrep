"use client";

import { useContext, useId, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { LogIn, LogOut, UserPlus } from "lucide-react";

import { confirmImport, previewImport, type Preview } from "@/lib/api-repository";
import { TIER_LABELS } from "@/lib/quotas";
import { Modal } from "./Modal";
import { MethodContext } from "./navigation/MethodContext";
import { hasPendingEdit } from "./live/session-edit";
import { inspectLegacy } from "./navigation/account-history";
import { sessionSource } from "./navigation/destination";
import type { CompletedSession } from "@/lib/live-session";
import type { ConflictComparison, ImportCategory, MethodPreview, Operation } from "@/lib/method-client/types";
import { exerciseById } from "@/lib/training-exercises";
import { dateLabel, figuresText, number } from "./profile/readings";
import { ApiError, accountRequest, cancelAuthentication, isCurrent, requireCurrent, signIn, signOut, signUp, type Session } from "./use-session";

export type AuthMode = "login" | "register";
export function errorText(reason: unknown): string {
  return reason instanceof Error ? reason.message : "No se pudo completar la operación.";
}

interface AccountPanelProps {
  access: Session;
  initialMode?: AuthMode;
  email: string;
  onEmail: (text: string) => void;
  guestDraft?: boolean;
  volatile?: boolean;
  planRevision?: () => number | null;
  onResume?: () => void;
  onImported?: () => void;
  onClose: () => void;
}

const categories: [ImportCategory, string][] = [
  ["plans", "Plan como borrador independiente"], ["closures", "Sesiones del método"],
  ["references", "Referencias"], ["measures", "Medidas personales"],
];

function importVersion(comparison: ConflictComparison, account: boolean) {
  switch (comparison.kind) {
    case "PUT /measures/{id}": {
      const row = account ? comparison.current.data : comparison.local;
      return row && dateLabel(row.measuredOn) + " · " + number(row.value) + " " + row.unit;
    }
    case "PUT /references/{id}": {
      const row = account ? comparison.current.data : comparison.local;
      return row && dateLabel(row.date) + " · " + exerciseById(row.variant)?.name + " · " + figuresText(row.figures);
    }
    case "PUT /plans/{planId}/draft": {
      const draft = account ? comparison.current.data : comparison.local;
      return draft?.days.map(day => <p key={day.dayId}>{day.name} · {day.slots.map(slot =>
        exerciseById(slot.variant)?.name).join(", ")}</p>);
    }
    case "POST /closures": {
      const closure = account ? comparison.current.data?.closure : comparison.local;
      return closure ? <>
        <p>{dateLabel(closure.start.habitDate)} · {new Date(closure.start.startedAt).toLocaleTimeString("es-ES",
          { timeZone: closure.start.startZone })}</p>
        {closure.positions.map(row => row.done && <p key={row.positionId}>
          {exerciseById(row.variant)?.name} · {figuresText(row.done)}
        </p>)}
        {!closure.positions.some(row => row.done) && <p>Sin series registradas</p>}
      </> : "Sesión anulada";
    }
  }
}

function ImportPanel({ access, onClose, onImported }: Pick<AccountPanelProps, "access" | "onClose" | "onImported">) {
  const context = useContext(MethodContext);
  const client = context?.client;
  const [method, setMethod] = useState<MethodPreview | null>(null);
  const [chosen, setChosen] = useState<ImportCategory[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [weeks, setWeeks] = useState(false);
  const [sessions, setSessions] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(false);
  const title = useRef<HTMLHeadingElement>(null);
  const review = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [comparison, setComparison] = useState<ConflictComparison>();
  const conflicts = context?.state.pending.filter(op => op.imported && op.state === "conflict") ?? [];
  const visible = comparison && conflicts.some(op => op.opId === comparison.opId && op.rev === comparison.rev)
    ? comparison : undefined;
  const resolving = useRef(false);
  useLayoutEffect(() => { if (visible) review.current?.focus(); }, [visible]);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useLayoutEffect(() => { if (preview) title.current?.focus(); }, [preview]);
  const user = access.user!;
  const selected = [
    weeks && preview ? preview.weeks.length + (preview.weeks.length === 1 ? " semana" : " semanas") : "",
    sessions && preview ? preview.sessions.length + (preview.sessions.length === 1 ? " sesión" : " sesiones") : "",
    ...categories.filter(([key]) => chosen.includes(key)).map(([key, label]) => label + " (" + method?.counts[key] + ")"),
  ].filter(Boolean).join(" y ");
  const available = !!preview && (preview.weeks.length + preview.sessions.length > 0 ||
    !!method && Object.values(method.counts).some(count => count > 0));

  if (!context || sessionSource(context.state) === "blocked" || (context.state.readable && !context.state.writable))
    return <p>La importación necesita acceso de escritura. Los originales siguen en este navegador.</p>;

  async function compareImport(op: Operation | ConflictComparison) {
    const api = client?.operations;
    if (busy || resolving.current || !api || !client) return;
    const valid = () => mounted.current && client.current() && isCurrent(access);
    resolving.current = true;
    setPreview(null);
    setMethod(null);
    setChosen([]);
    setBusy(true);
    setError("");
    setMessage("");
    try {
      if ("choices" in op) {
        const result = await api.resolve(op, "account", valid);
        if (!valid()) return;
        if (!result.ok) throw new Error();
        if (result.value.status === "changed") {
          setComparison(result.value.comparison);
          setMessage("Los datos de tu cuenta han cambiado. Compáralos de nuevo.");
        } else {
          setComparison(undefined);
          setMessage("Se mantiene la versión de tu cuenta. El original sigue en este navegador.");
          trigger.current?.focus();
        }
      } else {
        const result = await api.compare(op, valid);
        if (!valid()) return;
        if (!result.ok || !result.value.imported) throw new Error();
        setComparison(result.value);
      }
    } catch {
      if (!valid()) return;
      setComparison(undefined);
      setError("No se ha podido comprobar el destino. Se conserva el original. Vuelve a consultar.");
      trigger.current?.focus();
    } finally {
      resolving.current = false;
      if (valid()) setBusy(false);
    }
  }

  async function run() {
    if (busy || resolving.current) return;
    if (preview && !selected) {
      setError("Marca lo que quieres traer.");
      title.current?.parentElement?.querySelector("input")?.focus();
      return;
    }
    const check = () => {
      requireCurrent(access);
      const state = client?.getSnapshot();
      if (!state || sessionSource(state) === "blocked" || state.readable !== context?.state.readable ||
        (state.readable && !state.writable))
        throw new Error("Falta comprobar el acceso de escritura.");
      if (preview && preview.to !== user.id) throw new Error("Ha cambiado la cuenta.");
      if (!mounted.current) throw new Error("Se ha cerrado la copia.");
    };
    setBusy(true);
    setError("");
    setMessage("");
    try {
      check();
      const eligible = client?.imports || method ? async (ids: readonly string[]) => {
        const result = await client?.imports?.eligibleLegacy(ids);
        if (!result?.ok) throw new Error("No se pudo contrastar el historial local.");
        return result.value;
      } : undefined;
      if (!preview) {
        const next = await previewImport(localStorage, user.id, eligible);
        const extra = await client?.imports?.preview();
        if (extra && !extra.ok) throw new Error("No se pudieron comprobar los originales de este navegador.");
        check();
        setMethod(extra?.value ?? null);
        setChosen([]);
        setWeeks(false);
        setSessions(false);
        setPreview(next);
      } else {
        const records = client?.records;
        const detail = records ? async (session: CompletedSession) => {
          const result = await inspectLegacy(records, session);
          check();
          if (result === "unknown") throw new Error("Falta comprobar una sesión.");
          return result === "found";
        } : undefined;
        const result = weeks || sessions
          ? await confirmImport(localStorage, accountRequest(access), check, preview, { weeks, sessions }, detail, eligible)
          : { created: 0, existing: 0, inactive: 0 };
        check();
        let pending = 0;
        if (chosen.length && method) {
          const extra = await client?.imports?.confirm(method, chosen, () => isCurrent(access) && mounted.current);
          check();
          if (!extra?.ok) throw new Error("La copia se ha detenido. Vuelve a comprobar la selección y sus pendientes.");
          result.created += extra.value.confirmed;
          result.existing += extra.value.existing;
          result.inactive += extra.value.inactive;
          pending = extra.value.pending;
        }
        setMessage((chosen.length ? `Confirmados en esta copia ${result.created}. Ya existentes ${result.existing}.` :
          `Nuevos registros: ${result.created}. Ya existentes: ${result.existing}.`) +
          (result.inactive ? ` Sin vigencia confirmada ${result.inactive}. Se respetan las bajas.` : "") +
          (pending ? ` Por comprobar ${pending}. Revisa los pendientes antes de continuar.` : ""));
        setPreview(null);
        onImported?.();
      }
    } catch (reason) {
      if (!isCurrent(access) || !mounted.current) return;
      setPreview(null);
      setError(reason instanceof DOMException || reason instanceof SyntaxError
        ? "No se pudo verificar el almacenamiento. Los originales siguen aquí."
        : errorText(reason));
    } finally {
      if (isCurrent(access) && mounted.current) setBusy(false);
    }
  }

  return (
    <section className="mt-4 space-y-3">
      {visible ? <div className="space-y-3">
        <h3 ref={review} tabIndex={-1} className="font-bold">Comparar la importación</h3>
        <h4 className="font-bold">En tu cuenta</h4>
        <div>{importVersion(visible, true)}</div>
        <h4 className="font-bold">En este dispositivo</h4>
        <div>{importVersion(visible, false)}</div>
        <p>Se quitará este intento de importación. El original y los datos de tu cuenta se conservarán.</p>
        <button type="button" className="btn" aria-disabled={busy} onClick={() => {
          if (!busy) { setComparison(undefined); trigger.current?.focus(); }
        }}>Ahora no</button>
        {visible.choices.includes("account") && <button type="button" className="btn" aria-disabled={busy}
          onClick={() => compareImport(visible)}>Conservar lo de mi cuenta</button>}
      </div> : conflicts.map((op, index) => <button key={op.opId} type="button"
        className="btn w-full" aria-disabled={busy} onClick={() => compareImport(op)}>
        {error ? "Volver a consultar" : "Comparar importación"} {index + 1} · {
          op.kind === "POST /closures" ? "Sesión" : op.kind === "PUT /plans/{planId}/draft" ? "Plan" :
            op.kind === "PUT /measures/{id}" ? "Medida" : "Referencia"}
      </button>)}
      {preview && !visible && <>
        <h3 ref={title} tabIndex={-1} className="text-xl font-semibold">Elige qué quieres traer</h3>
        <p>De este navegador a {user.email}. Los originales se conservan.</p>
        <p>Se excluyen los ejemplos, los borradores y las sesiones por confirmar.</p>
        {!!preview.pending && <p>Por comprobar de una selección anterior: {preview.pending}.</p>}
        {!!method?.excluded && <p>Se mantienen aquí {method.excluded} registros sin los vínculos necesarios para copiarlos.</p>}
        {!available && <p>{method ? "No hay registros disponibles para traer." :
          "No hay semanas ni sesiones disponibles para traer."}</p>}
        <fieldset disabled={busy}>
          <label><input type="checkbox" checked={weeks} disabled={!preview.weeks.length}
            onChange={event => setWeeks(event.target.checked)} /> Semanas ({preview.weeks.length})</label>
          <label><input type="checkbox" checked={sessions} disabled={!preview.sessions.length}
            onChange={event => setSessions(event.target.checked)} /> Sesiones ({preview.sessions.length})</label>
          {method && categories.map(([key, label]) => <label key={key} className="block">
            <input type="checkbox" disabled={!method.counts[key]} checked={chosen.includes(key)}
              onChange={event => setChosen(event.target.checked ? [...chosen, key] : chosen.filter(k => k !== key))} />
            {" "}{label} ({method.counts[key]})
          </label>)}
        </fieldset>
        <button type="button" className="btn" onClick={onClose}>Ahora no</button>
      </>}
      <p role="status">{message}</p>
      <p role="alert" className={error ? "notice p-3" : ""}>{error}</p>
      {(!preview || available) &&
        <button type="button" ref={trigger} className={preview ? "btn btn-primary w-full" : "btn w-full"}
          aria-disabled={busy || !!visible} onClick={() => { if (!visible) void run(); }}>
          {busy ? "Comprobando…" : preview ? "Traer " + (selected || "selección") : "Traer datos de este navegador"}
        </button>}
    </section>
  );
}

type ExitRisk = { plan: number | null; session: boolean; legacy: boolean };

export function AccountPanel({
  access, initialMode = "login", email, onEmail, guestDraft, volatile, planRevision, onResume, onImported, onClose,
}: AccountPanelProps) {
  const { user } = access;
  const client = useContext(MethodContext)?.client;
  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const [leaving, setLeaving] = useState<ExitRisk | "guest" | null>(!user && volatile ? "guest" : null);
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => {
    if (!user) return () => cancelAuthentication(access);
  }, [user, access]);
  const ids = useId();
  const errorNotice = useRef<HTMLParagraphElement>(null);
  const leaveButton = useRef<HTMLButtonElement>(null);
  const stayButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!error) return;
    if (user && stayButton.current) {
      // Al fallar la salida, no dejes la acción destructiva lista para otro Intro.
      if (document.activeElement === leaveButton.current) stayButton.current.focus();
      if (document.activeElement === stayButton.current) stayButton.current.scrollIntoView({ block: "nearest", behavior: "instant" });
      return;
    }
    errorNotice.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [error, user]);
  const passwordInput = useRef<HTMLInputElement>(null);
  const register = mode === "register";
  const [warnDraft, setWarnDraft] = useState(guestDraft);
  const signingOut = useRef(false);
  const [returning, setReturning] = useState(false);

  function stay() {
    if (signingOut.current) return;
    if (!user) return onClose();
    setError("");
    setReturning(true);
    setLeaving(null);
  }

  async function logout() {
    if (signingOut.current || !isCurrent(access)) return;
    const plan = planRevision?.() ?? null;
    const session = !!client && hasPendingEdit(client);
    const legacy = !!volatile;
    if (leaving) {
      // La decisión solo cubre las ediciones por las que se preguntó.
      if (leaving === "guest" || leaving.plan !== plan || leaving.session !== session || leaving.legacy !== legacy) return stay();
    } else if (plan !== null || session || legacy) {
      setLeaving({ plan, session, legacy });
      return;
    }
    signingOut.current = true;
    setBusy(true);
    setError("");
    try {
      await signOut(leaving ? access : undefined);
    } catch (reason) {
      if (isCurrent(access)) setError(errorText(reason));
    } finally {
      signingOut.current = false;
      if (isCurrent(access)) setBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !isCurrent(access)) return;
    if (uncertain) {
      setMode("login");
      setUncertain(false);
      setError("");
      passwordInput.current?.focus();
      return;
    }
    const form = new FormData(event.currentTarget);
    const password = String(form.get("password") ?? "");
    setBusy(true);
    setError("");
    try {
      if (register) await signUp(email.trim(), password, String(form.get("name") ?? "").trim(), String(form.get("ownerSecret") ?? "").trim());
      else await signIn(email.trim(), password);
    } catch (reason) {
      if (!isCurrent(access)) return;
      if (register && reason instanceof ApiError && (!reason.status || reason.status >= 500)) {
        setUncertain(true);
        setError("No sabemos si la cuenta se ha creado. Prueba a iniciar sesión con este correo");
      } else if (!register && reason instanceof ApiError && reason.status === 401) {
        setError("El correo o la contraseña no coinciden");
        passwordInput.current?.focus();
      } else {
        setError(errorText(reason));
      }
      setBusy(false);
    }
  }

  if (leaving) return (
    <Modal title="Hay cambios que solo están en esta pantalla. Si sales, se pierden" onClose={stay} accountExit={!!user}>
      <div className={user ? "access-form mt-4 grid gap-2" : "mt-4 grid gap-2"}>
        {error && <p role="alert" ref={errorNotice} className="notice p-3">{error}</p>}
        <button ref={leaveButton} type="button" aria-disabled={busy} className="btn" onClick={() => user ? void logout() : setLeaving(null)}>
          {user ? "Salir y perder los cambios" : "Continuar igualmente"}
        </button>
        <button ref={stayButton} type="button" aria-disabled={busy} data-autofocus onClick={stay}
          className={user ? "btn btn-primary focus:outline-2 focus:outline-[var(--focus-ring)] focus:outline-offset-[3px]" : "btn btn-primary"}>
          Seguir aquí
        </button>
      </div>
    </Modal>
  );

  if (user) return (
    <Modal title={user.displayName} eyebrow="Tu cuenta" onClose={onClose}>
      <div className="access-form space-y-3">
        <p className="text-fg-soft">{user.email}</p>
        <span className="tag" data-tone="accent">
          {user.role === "developer" ? "Propietario" : TIER_LABELS[user.aiQuotaTier]}
        </span>
        <p>Las semanas de tu cuenta se guardan por separado de las de invitado.</p>
        <button type="button" className="btn" data-autofocus={returning || undefined} onClick={logout}>
          <LogOut aria-hidden className="h-4 w-4" /> Cerrar sesión
        </button>
        <ImportPanel access={access} onClose={onClose} onImported={onImported} />
      </div>
    </Modal>
  );

  if (register && warnDraft) return (
    <Modal title="Tu sesión a medias se quedará en el modo invitado" onClose={onClose}>
      <div className="mt-4 grid gap-2">
        <button type="button" className="btn" onClick={() => setWarnDraft(false)}>Crear cuenta igualmente</button>
        <button type="button" data-autofocus className="btn btn-primary" onClick={onResume}>Volver a la sesión</button>
      </div>
    </Modal>
  );

  return (
    <Modal title={register ? "Crear cuenta" : "Iniciar sesión"} eyebrow="Cuenta" onClose={onClose}>
      <p className="mt-2 text-sm text-fg-soft">
        {register ? "Crear la cuenta no copia lo que hay en este navegador. Después podrás elegir qué traer"
          : guestDraft ? "Tu sesión a medias se quedará en el modo invitado" : "Tus datos de invitado seguirán en este navegador."}
      </p>
      {register && access.status !== "guest" && <p className="mt-2 text-sm">Si dejaste una sesión a medias como invitado, se quedará en ese modo.</p>}
      <form className="access-form mt-4 space-y-3" onSubmit={submit}
        onKeyDown={event => { if (event.key === "Enter" && event.repeat) event.preventDefault(); }}
        onChange={() => { if (!uncertain) setError(""); }}>
        {register && (
          <div>
            <label htmlFor={`${ids}-name`} className="label block">
              Nombre (opcional)
            </label>
            <input id={`${ids}-name`} name="name" className="field mt-2" maxLength={60} autoComplete="name" />
          </div>
        )}
        <div>
          <label htmlFor={`${ids}-email`} className="label block">
            Correo electrónico
          </label>
          <input
            id={`${ids}-email`}
            name="email"
            value={email}
            onChange={event => onEmail(event.target.value)}
            type="email"
            className="field mt-2"
            required
            data-autofocus
            maxLength={254}
            autoComplete="email"
          />
        </div>
        <div>
          <label htmlFor={`${ids}-password`} className="label block">
            Contraseña
          </label>
          <input
            id={`${ids}-password`}
            name="password"
            ref={passwordInput}
            type="password"
            className="field mt-2"
            required
            minLength={8}
            maxLength={200}
            autoComplete={register ? "new-password" : "current-password"}
            aria-describedby={error ? `${ids}-error` : `${ids}-help`}
            aria-invalid={!!error && !register}
          />
          <p ref={errorNotice} id={`${ids}-error`} role="alert" className={error ? "notice mt-2 p-3 text-sm" : ""}>{error}</p>
          <p hidden={!!error} id={`${ids}-help`} className="mt-1 text-xs text-fg-soft">
            {register
              ? "Mínimo 8 caracteres."
              : "Al entrar verás los datos de tu cuenta, no los de este navegador."}
          </p>
        </div>

        {register && (
          <details className="rounded-2xl border border-[color:var(--panel-border)] p-3">
            <summary className="cursor-pointer text-sm font-semibold">Activación de propietario (opcional)</summary>
            <label htmlFor={`${ids}-owner`} className="label mt-3 block">
              Código de activación
            </label>
            <input
              id={`${ids}-owner`}
              name="ownerSecret"
              type="password"
              className="field mt-2"
              maxLength={200}
              autoComplete="off"
              aria-describedby={`${ids}-owner-help`}
            />
            <p id={`${ids}-owner-help`} className="mt-1 text-xs text-fg-soft">
              Solo para la cuenta que administra este despliegue. Déjalo vacío en cualquier otro caso.
            </p>
          </details>
        )}

        <button type="button" className="btn w-full" onClick={onClose}>Atrás</button>
        <button type="submit" className="btn btn-primary w-full" aria-disabled={busy}>
          {register && !uncertain ? <UserPlus aria-hidden className="h-4 w-4" /> : <LogIn aria-hidden className="h-4 w-4" />}
          {busy ? "Comprobando…" : uncertain ? "Iniciar sesión" : register ? "Crear cuenta" : "Entrar"}
        </button>
      </form>
    </Modal>
  );
}
