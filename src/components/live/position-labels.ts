import type { PlanSlot, SessionPosition } from "../../lib/method/contracts.ts";

type Position = PlanSlot | SessionPosition;

function category(row: Position) {
  if (row.kind !== "warmup" && row.kind !== "work") return null;
  if ("positionId" in row) {
    // Las filas v1 reconstruidas como extras no acreditan el origen de la serie.
    if (row.origin === "extra") {
      if (row.slotId !== null || (!row.target && !row.proposal)) return null;
      return row.kind === "warmup" ? "Aproximación extra" : "Extra";
    }
    if (row.origin !== "planned" || !row.slotId) return null;
  }
  return row.kind === "warmup" ? "Aproximación" : "Serie";
}

// Recibir siempre el día completo. El ordinal original sobrevive a los cambios de orden y estado.
function label(rows: readonly Position[], id: string): string | null {
  const key = (row: Position) => "positionId" in row ? row.positionId : row.slotId;
  const selected = rows.find(row => key(row) === id);
  if (!selected || !id.trim()) return null;
  const name = category(selected);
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
      const previous = category(row);
      if (!previous) return null;
      if (previous === name) number++;
    }
  }
  return `${name} ${number}`;
}

export function planPositionLabel(slots: readonly PlanSlot[], slotId: string): string | null {
  return label(slots, slotId);
}

export function sessionPositionLabel(positions: readonly SessionPosition[], positionId: string): string | null {
  return label(positions, positionId);
}
