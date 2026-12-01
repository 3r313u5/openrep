import { Minus, Plus, X } from "lucide-react";

import { adjustReading, formatReading } from "@/lib/training-model";
import type { Reading } from "@/lib/training-model";

interface StepperProps {
  /** Nombre del dato, usado en las etiquetas accesibles: «actual de Descanso». */
  name: string;
  value: Reading;
  max: number;
  step: number;
  disabled?: boolean;
  onChange: (value: Reading) => void;
  /** Si se indica, añade un botón para volver a «sin dato». */
  clearable?: boolean;
}

/**
 * Control − valor + que respeta `null`: restar sobre «sin dato» no hace nada (no inventa un 0)
 * y el botón × devuelve el dato a «sin dato».
 */
export function Stepper({ name, value, max, step, disabled, onChange, clearable }: StepperProps) {
  const stepText = formatReading(step);
  return (
    <div className="stepper" role="group" aria-label={name}>
      <button
        type="button"
        className="stepper-btn"
        aria-label={`Restar ${stepText} a ${name}`}
        disabled={disabled || value === null || value <= 0}
        onClick={() => onChange(adjustReading(value, -step, max, step))}
      >
        <Minus aria-hidden className="h-4 w-4" />
      </button>
      <output className="stepper-value num" aria-label={`${name}: ${formatReading(value)}`}>
        {formatReading(value, "—")}
      </output>
      <button
        type="button"
        className="stepper-btn"
        aria-label={`Sumar ${stepText} a ${name}`}
        disabled={disabled || (value !== null && value >= max)}
        onClick={() => onChange(adjustReading(value, step, max, step))}
      >
        <Plus aria-hidden className="h-4 w-4" />
      </button>
      {clearable && (
        <button
          type="button"
          className="stepper-btn"
          aria-label={`Dejar ${name} sin dato`}
          disabled={disabled || value === null}
          onClick={() => onChange(null)}
        >
          <X aria-hidden className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}
