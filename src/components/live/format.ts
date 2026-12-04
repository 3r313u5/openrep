import { formatSetValues } from "@/lib/live-session";
import type { Mark, SessionTarget, SetValues } from "@/lib/live-session";
import { formatReading } from "@/lib/training-model";

import { formatClock } from "./rest-clock";

/** Textos de la sesión en vivo. Todo respeta I1: `null` es «sin dato» y `0` es un cero explícito. */

const DATE = new Intl.DateTimeFormat("es-ES", {
  weekday: "short",
  day: "numeric",
  month: "short",
  timeZone: "Europe/Madrid",
});
const TIME = new Intl.DateTimeFormat("es-ES", {
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Europe/Madrid",
});

/** «25 nov». */
export function shortDate(iso: string): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return "fecha desconocida";
  return DATE.format(new Date(time)).replace(/^[^\s]+\s/, "").replace(/\.$/, "");
}

/** «vie, 4 dic · 10:30». */
export function sessionStamp(iso: string): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return "fecha desconocida";
  const date = new Date(time);
  return `${DATE.format(date).replace(/\./g, "")} · ${TIME.format(date)}`;
}

/** «8 repeticiones, 70 kg, RIR 2», para lectores de pantalla (sin símbolos ni guiones). */
export function spokenValues(values: SetValues): string {
  const reps = values.reps === null ? "repeticiones sin dato" : `${values.reps} ${values.reps === 1 ? "repetición" : "repeticiones"}`;
  const weight =
    values.weightKg === null ? "peso sin dato" : values.weightKg === 0 ? "sin carga" : `${formatReading(values.weightKg)} kg`;
  const rir = values.rir === null ? "RIR sin dato" : `RIR ${formatReading(values.rir)}`;
  return `${reps}, ${weight}, ${rir}`;
}

/** «descanso 1:30», «sin descanso» (0) o «sin temporizador» (null). */
export function restText(restSec: number | null): string {
  if (restSec === null) return "sin temporizador";
  if (restSec === 0) return "sin descanso";
  return `descanso ${formatClock(restSec * 1000)}`;
}

/** «3 series · 8 × 70 kg · RIR 2 · descanso 1:30». */
export function targetSummary(target: SessionTarget): string {
  const sets = `${target.sets} ${target.sets === 1 ? "serie" : "series"}`;
  const values = formatSetValues({ reps: target.reps, weightKg: target.weightKg, rir: target.rir });
  return `${sets} · ${values} · ${restText(target.restSec)}`;
}

const MARK_GROUPS_MAX = 3;

/**
 * Lo que se hizo la última vez: «8 × 70 kg · RIR 2 (×3); 6 × 70 kg · RIR 1», con el e1RM como
 * dato estimado. Sin semáforos ni sugerencias (I11).
 */
export function describeMark(mark: Mark): string {
  const groups: Array<{ text: string; count: number }> = [];
  for (const set of mark.sets) {
    const text = formatSetValues(set);
    const last = groups.at(-1);
    if (last && last.text === text) last.count += 1;
    else groups.push({ text, count: 1 });
  }
  const shown = groups.slice(0, MARK_GROUPS_MAX).map((group) => (group.count > 1 ? `${group.text} (×${group.count})` : group.text));
  if (groups.length > MARK_GROUPS_MAX) shown.push("…");
  const e1rm = mark.bestE1rmKg === null ? "" : ` · e1RM estimado ${formatReading(Math.round(mark.bestE1rmKg * 10) / 10)} kg`;
  return `${shown.join("; ")}${e1rm}`;
}
