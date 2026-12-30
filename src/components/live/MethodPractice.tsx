import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RirPerception, SessionPosition, VariantId } from "@/lib/method/contracts";
import type { ActiveSession, Edit } from "@/lib/method-client/types";
import { useMethod } from "@/components/navigation/MethodContext";
import { endsPracticeExercise, exerciseName, practiceVariant } from "./method-session";

type Choice = number | "unknown" | "skipped";

export function answer(id: string, value: Choice): Extract<Edit, { type: "answer" }> {
  const answeredAt = new Date().toISOString();
  const perceived: RirPerception = typeof value === "number"
    ? { answer: value === 4 ? "at_least" : "value", rir: value, answeredAt }
    : { answer: value, answeredAt };
  return { type: "answer", id, perceived };
}

/** Una lectura al entrar. Una conciliación ajena no cambia el ejercicio elegido a mitad de sesión. */
export function usePractice(active: ActiveSession) {
  const { client, state } = useMethod();
  const [initial] = useState(active);
  const enabled = state.preferences.practice && state.preferences.challenges;
  const chosen = useRef<VariantId | undefined>(undefined);
  const asked = useRef(initial.draft.positions.some(p => p.perceived));
  const { sessionId } = initial.draft.start;
  useEffect(() => {
    if (!enabled || asked.current || chosen.current) return;
    let valid = true;
    async function read() {
      let cursor: string | undefined;
      do {
        const page = await client.records?.history({ cursor });
        if (!valid || !page?.ok || !client.current() || client.getSnapshot().active?.draft.start.sessionId !== sessionId) return;
        for (const entry of page.value.items) {
          if (entry.state !== "completed") continue;
          const previous = entry.data.closure.positions.filter(p => p.kind === "work" && p.done?.source === "tap" && p.perceived)
            .sort((a, b) => b.perceived!.answeredAt.localeCompare(a.perceived!.answeredAt))[0];
          if (previous) {
            chosen.current = practiceVariant(initial.draft.positions, previous.variant);
            return;
          }
        }
        cursor = page.value.nextCursor ?? undefined;
      } while (cursor);
      chosen.current = practiceVariant(initial.draft.positions);
    }
    void read();
    return () => { valid = false; };
  }, [client, enabled, initial.draft.positions, sessionId]);

  return (updated: ActiveSession, id: string) => {
    const { preferences } = client.getSnapshot();
    if (asked.current || !preferences.practice || !preferences.challenges) return;
    if (!initial.draft.positions.length) chosen.current ??= practiceVariant(updated.draft.positions);
    if (!chosen.current || !endsPracticeExercise(updated.draft, id, chosen.current)) return;
    asked.current = true;
    return updated.draft.positions.find(p => p.positionId === id);
  };
}

export function PracticePrompt({ row, label, onShow, onAnswer }: {
  row: SessionPosition; label: string; onShow: () => void; onAnswer: (choice: Choice) => void;
}) {
  const presented = useRef(false);
  useLayoutEffect(() => {
    if (!presented.current) {
      presented.current = true;
      onShow();
    }
  }, [onShow]);
  return <PracticeLayout row={row} label={label} onAnswer={onAnswer} />;
}

// Sin onAnswer solo reserva el tamaño que necesita la pregunta con esta letra y este ancho.
export function PracticeLayout({ row, label, onAnswer }: {
  row: SessionPosition; label: string; onAnswer?: (choice: Choice) => void;
}) {
  return (
    <div className="ms-practice" inert={!onAnswer}>
      <p>{exerciseName(row)} · {label} · ¿Cuántas repeticiones más podrías haber hecho?</p>
      {([0, 1, 2, 3, 4, "unknown", "skipped"] as const).map(value =>
        <button type="button" key={value} disabled={!onAnswer} onClick={() => onAnswer?.(value)}>
          {value === "unknown" ? "No lo sé" : value === "skipped" ? "Omitir" : value === 4 ? "4 o más" : value}
        </button>)}
    </div>
  );
}
