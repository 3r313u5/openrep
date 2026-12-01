"use client";

import { useId, useState } from "react";
import type { FormEvent } from "react";
import { LogIn, LogOut, UserPlus, Wrench } from "lucide-react";

import { TIER_LABELS } from "@/lib/quotas";
import type { LoadResult } from "@/lib/storage";

import { ApiError, api, signIn, signOut, signUp } from "./use-session";
import type { SessionUser } from "./use-session";

type Mode = "login" | "register";

/** Mensaje para la persona a partir de cualquier fallo de la API. */
export function errorText(reason: unknown): string {
  return reason instanceof ApiError || reason instanceof Error
    ? reason.message
    : "No se pudo completar la operación.";
}

interface AccountPanelProps {
  user: SessionUser | null;
  /** Lee lo guardado en este navegador, para llevarlo a una cuenta recién creada. */
  loadLocal: () => Promise<LoadResult>;
  devOpen: boolean;
  onToggleDev: () => void;
  onNotice: (message: string) => void;
  onClose: () => void;
}

/**
 * Acceso a la cuenta. Sin sesión, enseña el formulario de entrar o crear cuenta; con sesión,
 * quién eres, tu nivel y cómo salir. Solo se monta cuando el despliegue tiene servidor de datos.
 */
export function AccountPanel({ user, loadLocal, devOpen, onToggleDev, onNotice, onClose }: AccountPanelProps) {
  const [mode, setMode] = useState<Mode>("login");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const ids = useId();
  const register = mode === "register";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email") ?? "").trim();
    const password = String(form.get("password") ?? "");
    setBusy(true);
    setError("");
    try {
      if (!register) {
        await signIn(email, password);
        onNotice("Sesión iniciada. Ves los datos de tu cuenta.");
      } else {
        let copied = 0;
        const { importError } = await signUp(
          email,
          password,
          String(form.get("name") ?? "").trim(),
          String(form.get("ownerSecret") ?? "").trim(),
          async () => {
            // La cuenta nace vacía: se le copia lo que hubiera guardado en este navegador.
            const local = await loadLocal();
            const keys = Object.keys(local.weeks);
            if (local.corrupt || local.empty || keys.length === 0) return;
            for (let start = 0; start < keys.length; start += 50) {
              const weeks = Object.fromEntries(keys.slice(start, start + 50).map((key) => [key, local.weeks[key]]));
              await api("/api/weeks", { method: "PUT", body: { weeks } });
            }
            copied = keys.length;
          },
        );
        onNotice(
          importError
            ? "Cuenta creada, pero no se pudieron copiar los datos de este navegador. Siguen aquí al cerrar sesión."
            : copied > 0
              ? `Cuenta creada. Se ${copied === 1 ? "ha copiado 1 semana" : `han copiado ${copied} semanas`} de este navegador.`
              : "Cuenta creada. Empieza vacía.",
        );
      }
      onClose();
    } catch (reason) {
      setError(errorText(reason));
      setBusy(false);
    }
  }

  if (user) {
    return (
      <section aria-labelledby={`${ids}-title`} className="panel p-4 sm:p-6">
        <p className="label">Tu cuenta</p>
        <div className="mt-1 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 id={`${ids}-title`} className="truncate text-xl font-semibold">
              {user.displayName}
            </h2>
            <p className="truncate text-sm text-fg-soft">{user.email}</p>
          </div>
          <span className="tag" data-tone="accent">
            {user.role === "developer" ? "Propietario" : TIER_LABELS[user.aiQuotaTier]}
          </span>
        </div>
        <p className="mt-3 text-sm text-fg-soft">
          Tus semanas se guardan en tu cuenta y las ves desde cualquier dispositivo. Lo que había
          en este navegador sigue aquí y vuelve a verse al cerrar sesión.
        </p>
        {error && (
          <p role="alert" className="notice mt-3 p-3 text-sm">
            {error}
          </p>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          {user.role === "developer" && (
            <button type="button" className="btn" aria-pressed={devOpen} onClick={onToggleDev}>
              <Wrench aria-hidden className="h-4 w-4" />
              {devOpen ? "Ocultar Panel Dev" : "Abrir Panel Dev"}
            </button>
          )}
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await signOut();
                onNotice("Sesión cerrada. Ves los datos de este navegador.");
                onClose();
              } catch (reason) {
                setError(errorText(reason));
                setBusy(false);
              }
            }}
          >
            <LogOut aria-hidden className="h-4 w-4" />
            Cerrar sesión
          </button>
        </div>
      </section>
    );
  }

  return (
    <section aria-labelledby={`${ids}-title`} className="panel p-4 sm:p-6">
      <p className="label">Cuenta</p>
      <h2 id={`${ids}-title`} className="mt-1 text-xl font-semibold">
        {register ? "Crea tu cuenta" : "Entra en tu cuenta"}
      </h2>
      <p className="mt-2 text-sm text-fg-soft">
        Sin cuenta todo sigue funcionando en este navegador. Con cuenta, tu historial se guarda en
        el servidor y lo ves desde cualquier dispositivo.
      </p>

      <form className="mt-4 max-w-md space-y-3" onSubmit={submit} onChange={() => setError("")}>
        <div role="group" aria-label="Tipo de acceso" className="grid grid-cols-2 gap-2">
          <button type="button" className="chip justify-center" aria-pressed={!register} onClick={() => setMode("login")}>
            <LogIn aria-hidden className="h-4 w-4" />
            Tengo cuenta
          </button>
          <button type="button" className="chip justify-center" aria-pressed={register} onClick={() => setMode("register")}>
            <UserPlus aria-hidden className="h-4 w-4" />
            Cuenta nueva
          </button>
        </div>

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
            type="email"
            className="field mt-2"
            required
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
            type="password"
            className="field mt-2"
            required
            minLength={8}
            maxLength={200}
            autoComplete={register ? "new-password" : "current-password"}
            aria-describedby={`${ids}-help`}
          />
          <p id={`${ids}-help`} className="mt-1 text-xs text-fg-soft">
            {register
              ? "Mínimo 8 caracteres. Las semanas guardadas en este navegador se copian a la cuenta nueva."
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

        {error && (
          <p role="alert" className="notice p-3 text-sm">
            {error}
          </p>
        )}

        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {register ? <UserPlus aria-hidden className="h-4 w-4" /> : <LogIn aria-hidden className="h-4 w-4" />}
            {register ? "Crear cuenta" : "Entrar"}
          </button>
        </div>
      </form>
    </section>
  );
}
