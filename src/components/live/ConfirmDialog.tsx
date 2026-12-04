"use client";

import type { ReactNode } from "react";

import { Modal } from "../Modal";

interface ConfirmDialogProps {
  title: string;
  confirmLabel: string;
  cancelLabel?: string;
  /** Acción que no se puede deshacer: el botón de confirmar se avisa con el texto, no solo con el color. */
  onConfirm: () => void;
  onCancel: () => void;
  children: ReactNode;
}

/**
 * Confirmación sobre el `<dialog>` nativo de `Modal`: atrapa el foco, cierra con Escape y devuelve
 * el foco al botón que la abrió. El foco inicial va a «Cancelar» (la opción segura).
 */
export function ConfirmDialog({
  title,
  confirmLabel,
  cancelLabel = "Cancelar",
  onConfirm,
  onCancel,
  children,
}: ConfirmDialogProps) {
  return (
    <Modal title={title} onClose={onCancel}>
      <div className="mt-3 text-sm leading-relaxed text-fg-soft">{children}</div>
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <button type="button" className="btn live-touch" data-autofocus onClick={onCancel}>
          {cancelLabel}
        </button>
        <button type="button" className="btn btn-primary live-touch" onClick={onConfirm}>
          {confirmLabel}
        </button>
      </div>
    </Modal>
  );
}
