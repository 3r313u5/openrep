"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { AccountPanel, type AuthMode } from "./AccountPanel";
import { Brand } from "./Header";
import { ThemeToggle } from "./ThemeToggle";
import { enterGuest, reidentify, type Session } from "./use-session";

const titles = {
  loading: "Comprobando tu acceso",
  access: "Entrena con un plan que puedes cambiar",
  error: "No hemos podido comprobar tu cuenta",
  expired: "Vuelve a entrar para continuar",
  outdated: "Hay una versión nueva. Actualiza para continuar",
} as const;

export function Welcome({ access }: { access: Session }) {
  const [dialog, open] = useState<AuthMode | null>(null);
  const [email, setEmail] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const { status } = access;
  useLayoutEffect(() => { heading.current?.focus(); }, [status]);
  if (status === "account" || status === "guest") return null;
  return (
    <main id="inicio" className="access-page">
      <div className="justify-self-end"><ThemeToggle /></div>
      <div className="access-intro">
        <Brand stacked />
        <h1 ref={heading} data-view-title tabIndex={-1}>{titles[status]}</h1>
        {access.localCopy && (status === "expired" || status === "outdated") &&
          <p>Lo guardado sigue en este dispositivo</p>}
      </div>
      <div className="grid gap-3">
        {status === "outdated" ? (
          <button type="button" className="btn btn-primary" onClick={() => location.reload()}>Actualizar la página</button>
        ) : <>
          {status === "access" && <button type="button" className="btn" onClick={() => open("register")}>Crear cuenta</button>}
          <button type="button" className="btn" aria-describedby="guest-info" onClick={enterGuest}>Entrar como invitado</button>
          <p id="guest-info" className="text-center text-sm text-fg-soft">Tus datos se quedan en este navegador</p>
          {status === "error" && <button type="button" className="btn btn-primary" onClick={reidentify}>Reintentar</button>}
          {(status === "access" || status === "expired") &&
            <button type="button" className="btn btn-primary" onClick={() => open("login")}>
              {status === "expired" ? "Volver a entrar" : "Iniciar sesión"}
            </button>}
        </>}
      </div>
      {dialog && <AccountPanel access={access} initialMode={dialog} email={email} onEmail={setEmail}
        onClose={() => open(null)} />}
    </main>
  );
}
