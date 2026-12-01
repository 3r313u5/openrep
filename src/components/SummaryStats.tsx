import { MUSCLES, formatReading } from "@/lib/training-model";
import type { VolumeSummary } from "@/lib/training-model";

const LABELS = new Map(MUSCLES.map((muscle) => [muscle.id, muscle.label]));

function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="panel min-w-0 p-4">
      <dt className="label">{label}</dt>
      <dd className="num mt-2 text-3xl font-medium leading-none tracking-tight sm:text-4xl">
        {value}
      </dd>
      <dd className="mt-2 text-xs leading-snug text-fg-soft sm:text-sm">{note}</dd>
    </div>
  );
}

/** Totales de la semana. Sin registros se muestra «—»: no hay datos, que no es lo mismo que 0. */
export function SummaryStats({ summary }: { summary: VolumeSummary }) {
  const leaders = summary.leaders.map((id) => LABELS.get(id)).join(", ");
  const average =
    summary.average === null ? "—" : summary.average.toFixed(1).replace(".", ",");

  return (
    <dl aria-label="Resumen de volumen de la semana" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Stat
        label="Series totales"
        value={formatReading(summary.total, "—")}
        note={summary.total === null ? "Aún sin registros" : "Suma de todos los grupos"}
      />
      <Stat
        label="Máximo por grupo"
        value={formatReading(summary.max, "—")}
        note={leaders || (summary.max === 0 ? "Solo ceros explícitos" : "Aún sin registros")}
      />
      <Stat
        label="Grupos registrados"
        value={`${summary.known}/${MUSCLES.length}`}
        note={
          summary.known === MUSCLES.length
            ? "Semana completa"
            : `${MUSCLES.length - summary.known} sin dato`
        }
      />
      <Stat
        label="Media por grupo"
        value={average}
        note={summary.average === null ? "Aún sin registros" : "Entre los grupos registrados"}
      />
    </dl>
  );
}
