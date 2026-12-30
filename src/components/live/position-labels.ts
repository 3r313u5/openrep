import type { PlanSlot, SessionPosition, SessionStart } from "../../lib/method/contracts.ts";

type Position = PlanSlot | SessionPosition;

function category(row: Position, start?: SessionStart) {
  if (row.kind !== "warmup" && row.kind !== "work") return null;
  if ("positionId" in row) {
    // Dominio usa «extra» también para las posiciones ordinarias de una libre.
    if (row.origin === "extra") {
      if (!start || row.slotId !== null || row.plannedVariant !== null || (!row.target && !row.proposal)) return null;
      if (start.origin.kind === "routine") return row.kind === "warmup" ? "Aproximación extra" : "Extra";
    } else if (row.origin !== "planned" || !row.slotId || start?.origin.kind === "free") return null;
  }
  return row.kind === "warmup" ? "Aproximación" : "Serie";
}

// Recibir siempre el día completo. El ordinal original sobrevive a los cambios de orden y estado.
function label(rows: readonly Position[], id: string, start?: SessionStart): string | null {
  const key = (row: Position) => "positionId" in row ? row.positionId : row.slotId;
  const selected = rows.find(row => key(row) === id);
  if (!selected || !id.trim()) return null;
  const name = category(selected, start);
  if (!name) return null;
  const keys = new Set<string>();
  const ordinals = new Set<number>();
  let number = 1;
  for (const row of rows) {
    const rowId = key(row);
    if (!rowId?.trim() || keys.has(rowId) || ordinals.has(row.ordinal) ||
      !Number.isSafeInteger(row.ordinal) || row.ordinal < 1) return null;
    keys.add(rowId);
    ordinals.add(row.ordinal);
    if (row.ordinal < selected.ordinal) {
      const previous = category(row, start);
      if (!previous) return null;
      if (previous === name) number++;
    }
  }
  return `${name} ${number}`;
}

export function planPositionLabel(slots: readonly PlanSlot[], slotId: string): string | null {
  return label(slots, slotId);
}

export function sessionPositionLabel(
  positions: readonly SessionPosition[], positionId: string, start?: SessionStart,
): string | null {
  // El legado carece de reglas. Solo el inicio original distingue una libre de una ampliación del plan.
  if (start && !start.rulesVersion) return null;
  if (start?.origin.kind === "free" && start.plannedAtStart !== null) return null;
  if (start?.origin.kind === "routine" && !start.plannedAtStart) return null;
  return label(positions, positionId, start);
}
