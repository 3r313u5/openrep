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
  /** El aviso largo de salida de Cuenta necesita el ancho completo al ampliar el texto. */
  accountExit?: boolean;
  /** Controles a la derecha del título, antes del botón de cerrar. */
  actions?: ReactNode;
  onClose: () => void;
  children: ReactNode;
}

/**
 * Ventana sobre la página, con el `<dialog>` nativo: el navegador atrapa el foco, cierra con
 * Escape y deja inerte lo de detrás. Al cerrarse devuelve el foco al botón que la abrió.
 */
export function Modal({ title, eyebrow, wide, accountExit, actions, onClose, children }: ModalProps) {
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
    if (accountExit) target?.scrollIntoView({ block: "center", behavior: "instant" });
  }, [title, accountExit]);

  return (
    <dialog
      ref={ref}
      className={accountExit ? "modal max-w-none" : "modal"}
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
        <div className={accountExit ? "flex flex-wrap items-start justify-end gap-2" : "flex items-start justify-between gap-3"}>
          <div className={accountExit ? "min-w-0 grow basis-[11rem]" : "min-w-0"}>
            {eyebrow && <p className="label">{eyebrow}</p>}
            <h2 tabIndex={-1} id={titleId} className={`text-xl font-semibold${eyebrow ? " mt-1" : ""}`}>
              {title}
            </h2>
          </div>
          <div className="flex flex-none items-center gap-2">
            {actions}
            <button type="button" className={accountExit ? "btn btn-sm btn-icon min-w-[44px]" : "btn btn-sm btn-icon"} aria-label="Cerrar" onClick={onClose}>
              <X aria-hidden className="h-4 w-4" />
            </button>
          </div>
        </div>
        {children}
      </div>
    </dialog>
  );
}
