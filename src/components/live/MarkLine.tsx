import type { Mark } from "@/lib/live-session";

import { describeMark, shortDate } from "./format";

interface MarkLineProps {
  mark: Mark | null;
  /** `false` mientras se leen las marcas (cuenta) o si no se pudieron leer. */
  ready: boolean;
  className?: string;
}

/**
 * Última marca de un ejercicio: «Última vez (25 nov): 8 × 70 kg · RIR 2 (×3) · e1RM estimado 87 kg».
 * El e1RM es un dato estimado, sin semáforos ni sugerencias (I11). Sin marca previa lo dice.
 */
export function MarkLine({ mark, ready, className = "" }: MarkLineProps) {
  return (
    <p className={`text-sm leading-snug text-fg-soft ${className}`}>
      {mark ? (
        <>
          <span className="font-semibold text-fg">Última vez ({shortDate(mark.completedAt)}):</span>{" "}
          {describeMark(mark)}
        </>
      ) : ready ? (
        "Sin marcas anteriores"
      ) : (
        "Cargando marcas…"
      )}
    </p>
  );
}
