"use client";

import { useLayoutEffect, useRef } from "react";
import type { MouseEventHandler, RefObject } from "react";
import { ArrowRight } from "lucide-react";

import { Brand } from "./Header";
import { ThemeToggle } from "./ThemeToggle";

const SEEN = "openrep.welcome.v1";

interface WelcomeProps {
  dialog: RefObject<HTMLDialogElement | null>;
  onEntry: MouseEventHandler<HTMLButtonElement>;
  ready: boolean;
  resume: boolean;
}

/** Solo decide la apertura automática una vez, después de leer el borrador de la cuenta actual. */
export function Welcome({ dialog, onEntry, ready, resume }: WelcomeProps) {
  const checked = useRef(false);

  useLayoutEffect(() => {
    if (!ready || checked.current) return;
    checked.current = true;
    try {
      if (location.hash || location.search || resume || localStorage.getItem(SEEN)) return;
      dialog.current?.showModal();
    } catch {
      // Si no se puede recordar la elección, la portada queda disponible desde la marca.
    }
  }, [dialog, ready, resume]);

  const dismiss = () => {
    try {
      localStorage.setItem(SEEN, "1");
    } catch {
      // El almacenamiento bloqueado nunca impide entrar.
    }
    dialog.current?.close();
  };

  return (
    <dialog
      ref={dialog}
      className="s2s-welcome"
      aria-label="Set2Sweat"
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
    >
      <div className="s2s-opening">
        <div className="s2s-theme"><ThemeToggle /></div>
        <div className="s2s-identity">
          <Brand stacked />
          <p lang="en">All set? Let’s sweat.</p>
        </div>
        <button
          type="button"
          className="s2s-enter"
          disabled={!ready}
          onClick={(event) => {
            onEntry(event);
            dismiss();
            const training = document.getElementById("entrenamiento");
            training?.focus({ preventScroll: true });
            training?.scrollIntoView();
          }}
        >
          Ver entrenamiento <ArrowRight aria-hidden />
        </button>
      </div>
    </dialog>
  );
}
