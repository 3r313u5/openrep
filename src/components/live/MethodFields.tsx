import { useId, useLayoutEffect, useRef } from "react";
import type { ReactNode } from "react";
import type { PositionAdjustment, SessionPosition } from "@/lib/method/contracts";
import { LIVE_LIMITS } from "@/lib/live-session";
import type { Selection } from "@/lib/method-client/types";
import { RULES } from "@/lib/method/rules";
import { fieldText, loadLabels, numberText, type Back, type Field } from "./method-session";

type Props = {
  row: SessionPosition;
  rir: boolean;
  busy: boolean;
  selection?: Selection | null;
  error?: { field: Field; message: string } | null;
  onChange: (adjustment: PositionAdjustment | null, selection: Selection, clearedRir?: boolean) => void;
};

const steps = {
  weightKg: LIVE_LIMITS.weightStepKg,
  reps: 1, seconds: RULES["limits.secondsPerSet"].value.step, rir: LIVE_LIMITS.rirStep,
};

export function MethodFields({ row, rir, busy, onChange, error, selection }: Props) {
  const id = useId();
  const fields = useRef<HTMLDivElement>(null);
  const tabbing = useRef(false);
  useLayoutEffect(() => {
    // El navegador puede seleccionar la cifra entera al entrar con Tab o Mayús+Tab.
    const gesture = (event: Event) => { tabbing.current = event instanceof KeyboardEvent && event.key === "Tab"; };
    document.addEventListener("keydown", gesture, true);
    document.addEventListener("pointerdown", gesture, true);
    return () => {
      document.removeEventListener("keydown", gesture, true);
      document.removeEventListener("pointerdown", gesture, true);
    };
  }, []);
  useLayoutEffect(() => {
    if (!selection?.field || selection.positionId !== row.positionId ||
      selection.start === undefined || selection.end === undefined) return;
    const field = fields.current?.querySelector<HTMLInputElement>(`[data-field="${selection.field}"]`);
    // Al volver de un bloqueo, el título ya puede tener el foco. Restaurar solo el rango.
    if (field && field !== document.activeElement) field.setSelectionRange(selection.start, selection.end);
  }, [selection, row.positionId]);
  useLayoutEffect(() => {
    const root = fields.current!;
    const cursor = (event: Event) => {
      const input = event.target;
      if (!(input instanceof HTMLInputElement) || document.activeElement !== input || busy || tabbing.current) return;
      const field = input.dataset.field as Field;
      if (field && fieldText(row, field) === input.value) {
        onChange(row.adjustment, { positionId: row.positionId, field,
          start: input.selectionStart ?? 0, end: input.selectionEnd ?? 0 });
      }
    };
    // Incluye el cursor táctil y la selección sin evento de teclado.
    root.addEventListener("selectionchange", cursor, true);
    return () => root.removeEventListener("selectionchange", cursor, true);
  }, [busy, onChange, row]);
  function field(key: Field, label: string) {
    const value = fieldText(row, key);
    const invalid = key === error?.field;
    const change = (text: string, start = text.length, end = start) => {
      onChange({ ...row.adjustment, [key]: text }, { positionId: row.positionId, field: key, start, end });
    };
    function step(direction: number) {
      if (!/^\d+([.,]\d+)?$/.test(value) && value !== "") {
        document.getElementById(id + key)?.focus();
        return;
      }
      const next = Number(value.replace(",", ".")) + direction * steps[key];
      const min = key === "reps" || key === "seconds" ? 1 : 0;
      const max = { weightKg: LIVE_LIMITS.weightMaxKg, rir: LIVE_LIMITS.rirMax,
        reps: LIVE_LIMITS.repsMax, seconds: RULES["limits.secondsPerSet"].value.max }[key];
      if (next >= min && next <= max) change(numberText(next));
    }
    return (
      <div className="ms-field" key={key}>
        <div className="ms-field-title">
          <label htmlFor={id + key}>{label}</label>
          {key === "rir" && <span id={id + "target"}>
            {row.target?.rir == null ? "Sin objetivo" : `Objetivo ${numberText(row.target.rir)}`}
          </span>}
        </div>
        <div className="ms-control">
          <button type="button" aria-label={`Restar ${numberText(steps[key])} a ${label}`} onClick={() => step(-1)}>−</button>
          <input id={id + key} data-field={key} type="text" inputMode={key === "reps" || key === "seconds" ? "numeric" : "decimal"}
            enterKeyHint="done" autoComplete="off" value={value} placeholder="Sin dato" readOnly={busy}
            aria-invalid={invalid || undefined}
            aria-describedby={[key === "rir" && id + "target", invalid && id + "error"].filter(Boolean).join(" ") || undefined}
            onChange={({ currentTarget: input }) => change(input.value, input.selectionStart ?? 0, input.selectionEnd ?? 0)}
            onKeyDown={event => {
              if (event.key === "Enter") {
                event.preventDefault();
                event.currentTarget.blur();
              }
            }} />
          <button type="button" aria-label={`Sumar ${numberText(steps[key])} a ${label}`} onClick={() => step(1)}>+</button>
          {key === "rir" && <button type="button" data-clear-rir aria-disabled={busy || !value}
            onClick={event => {
              if (!value || busy) return;
              event.currentTarget.focus({ preventScroll: true });
              onChange({ ...row.adjustment, rir: "" }, { positionId: row.positionId }, true);
            }}>Borrar RIR</button>}
        </div>
        {invalid && <p className="ms-error" id={id + "error"}>{error.message}</p>}
      </div>
    );
  }

  return (
    <div className="ms-fields" ref={fields}>
      {(row.unit !== "seconds" || row.proposal?.weightKg != null || row.adjustment?.weightKg) &&
        field("weightKg", loadLabels[row.loadMode] + " (kg)")}
      {field(row.unit, row.unit === "seconds" ? "Segundos" : "Repeticiones")}
      {rir && field("rir", "RIR percibido")}
    </div>
  );
}

export function useBack(bind: Back | undefined, close: () => void, enabled = true) {
  const latest = useRef(close);
  useLayoutEffect(() => { latest.current = close; });
  useLayoutEffect(() => {
    if (enabled) return bind?.(() => latest.current());
  }, [bind, enabled]);
}

export function Sheet({ title, description, children, bindBack, onClose, focusCancel, cancelLabel, busy, error, notice }: {
  title: string; description?: ReactNode; children: ReactNode; bindBack?: Back; onClose: () => void;
  focusCancel?: boolean; cancelLabel?: string; busy?: boolean; error?: string; notice?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const descriptionRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const close = () => { if (!busy) onClose(); };
  useBack(bindBack, close);
  useLayoutEffect(() => {
    const sheet = ref.current!;
    const original = document.activeElement;
    const initial = sheet.querySelector<HTMLElement>(focusCancel ? "[data-conserve]" : "h2");
    if (initial) initial.autofocus = true;
    sheet.showModal();
    if (document.activeElement !== initial) initial?.focus();
    // El texto ampliado puede redistribuirse después del foco nativo de showModal.
    // Solo corregimos el desplazamiento al cambiar el tamaño, nunca al leer la hoja.
    let layout: ResizeObserver | undefined;
    if (initial && descriptionRef.current) {
      const reveal = () => {
        if (document.activeElement === initial) initial.scrollIntoView({ block: "nearest", behavior: "instant" });
      };
      reveal();
      layout = new ResizeObserver(reveal);
      layout.observe(descriptionRef.current);
      layout.observe(initial);
    }
    return () => {
      layout?.disconnect();
      sheet.close();
      if (original instanceof HTMLElement && original.isConnected) original.focus();
    };
  }, [focusCancel]);

  return (
    <dialog ref={ref} className="ms-sheet" aria-labelledby={titleId}
      aria-describedby={description ? `${titleId}-description` : undefined}
      onCancel={event => { event.preventDefault(); close(); }}>
      <h2 id={titleId} tabIndex={-1}>{title}</h2>
      {description && <div ref={descriptionRef} id={`${titleId}-description`} className="ms-stack">{description}</div>}
      <button type="button" data-conserve onClick={close}>{cancelLabel ?? (focusCancel ? "Conservar sesión" : "Volver")}</button>
      {children}
      <p className={error ? "ms-error" : "ms-note"} role="status">{error || notice}</p>
    </dialog>
  );
}
