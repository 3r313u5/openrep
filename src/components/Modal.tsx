"use client";

import { useContext, useEffectEvent, useLayoutEffect, useId, useRef } from "react";
import type { ReactNode } from "react";
import { X } from "lucide-react";
import { MethodContext } from "./navigation/MethodContext";

interface ModalProps {
  title: string;
  /** Línea pequeña sobre el título. */
  eyebrow?: string;
  /** Ancho amplio, para contenido con tablas o listas largas. */
  wide?: boolean;
  /** Controles a la derecha del título, antes del botón de cerrar. */
  actions?: ReactNode;
  onClose: () => void;
  children: ReactNode;
}

/**
 * Ventana sobre la página, con el `<dialog>` nativo: el navegador atrapa el foco, cierra con
 * Escape y deja inerte lo de detrás. Al cerrarse devuelve el foco al botón que la abrió.
 */
export function Modal({ title, eyebrow, wide, actions, onClose, children }: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  const cancel = useEffectEvent(onClose);
  const bindBack = useContext(MethodContext)?.bindBack;
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const trigger = document.activeElement;
    const detach = bindBack?.(() => cancel());
    const modal = crypto.randomUUID();
    // El efecto puede repetirse en modo estricto. Solo registra la apertura que siga montada.
    queueMicrotask(() => {
      if (!bindBack && dialog.open && dialog.dataset.layer === modal) history.pushState({ modal }, "");
    });
    dialog.dataset.layer = modal;
    const back = (event: PopStateEvent) => {
      if (event.state?.modal !== modal && dialog.open) cancel();
    };
    if (!bindBack) window.addEventListener("popstate", back);
    dialog.showModal();

    return () => {
      window.removeEventListener("popstate", back);
      detach?.();
      dialog.close();
      queueMicrotask(() => {
        if (history.state?.modal === modal && !document.querySelector("dialog[open]")) history.back();
      });
      const fallback = document.querySelector<HTMLElement>("[data-view-title], #perfil-titulo, #perfil-historial, main h2");
      if (trigger instanceof HTMLElement && trigger.isConnected && trigger !== document.body) trigger.focus();
      else fallback?.focus();
    };
  }, [bindBack]);

  useLayoutEffect(() => {
    const dialog = ref.current;
    const target = dialog?.querySelector<HTMLElement>("[data-autofocus]") ?? dialog?.querySelector("h2");
    target?.focus();
  }, [title]);

  return (
    <dialog
      ref={ref}
      className="modal"
      data-wide={wide ? "" : undefined}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        // Clic en el fondo oscuro (el propio <dialog>), no en su contenido.
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="p-4 sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            {eyebrow && <p className="label">{eyebrow}</p>}
            <h2 tabIndex={-1} id={titleId} className={`text-xl font-semibold${eyebrow ? " mt-1" : ""}`}>
              {title}
            </h2>
          </div>
          <div className="flex flex-none items-center gap-2">
            {actions}
            <button type="button" className="btn btn-sm btn-icon" aria-label="Cerrar" onClick={onClose}>
              <X aria-hidden className="h-4 w-4" />
            </button>
          </div>
        </div>
        {children}
      </div>
    </dialog>
  );
}
