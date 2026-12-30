import type { CurrentPlan, MethodClient } from "@/lib/method-client/types";
import type { Occurrence } from "@/lib/method/contracts";
import { agenda, sameOccurrence, validAgenda } from "./model";
import { Problem, type Visit } from "./ui";

// Una pulsación elige exactamente una cita o una libre. Una cita fallida nunca pasa a la ruta libre.
export async function begin(v: Visit, client: MethodClient, shown: CurrentPlan, occurrence: Occurrence | null) {
  const plan = await v.readPlan();
  v.check(true);
  const state = client.getSnapshot();
  if (!validAgenda(plan) || plan.rev !== shown.rev || state.active) {
    throw new Problem("Ha cambiado tu agenda. Vuelve a leerla.");
  }
  if (state.pending.some(op => op.kind === "POST /closures" && (!op.frozen ||
    op.resourceId !== op.frozen.start.sessionId))) {
    throw new Problem("Recupera primero el cierre anterior.");
  }
  if (!occurrence) return v.read(client.session.start());
  const selected = agenda(plan).find(row => !row.status && sameOccurrence(occurrence, row.occurrence))?.occurrence;
  if (!selected || !plan.data || state.pending.some(op => op.frozen?.start.occurrenceId === occurrence.occurrenceId)) {
    throw new Problem("Esta cita ya no está disponible. Vuelve a leer la agenda.");
  }
  return v.read(client.session.start({ plan: plan.data, occurrence: selected }));
}
