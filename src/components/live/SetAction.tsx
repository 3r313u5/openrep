import { useRef } from "react";
import { Check, History } from "lucide-react";

import type { LiveDraft } from "@/lib/live-session";
import { restView } from "./rest-clock";
import { useClock } from "./use-clock";

/** Mismo botón y misma protección al pasar de registrar a deshacer y viceversa. */
const BOUNCE_MS = 600;

interface SetActionProps {
  rest: LiveDraft["rest"];
  atLimit: boolean;
  invalid: boolean;
  extra: boolean;
  label: string;
  onUndo: () => void;
  onRecord: () => void;
}

export function SetAction({ rest, atLimit, invalid, extra, label, onUndo, onRecord }: SetActionProps) {
  const lastTap = useRef(0);
  const now = useClock(rest ? 1000 : null);
  const undo = atLimit || restView(rest, now)?.phase === "running";

  return (
    <button
      type="button"
      className="s2s-action"
      data-live-set-button
      aria-label={undo ? "Deshacer registro" : label}
      aria-disabled={!undo && invalid}
      onClick={() => {
        const moment = Date.now();
        if (moment - lastTap.current < BOUNCE_MS) return;
        lastTap.current = moment;
        if (undo) onUndo();
        else onRecord();
      }}
    >
      {undo ? (
        <><History aria-hidden /> Deshacer registro</>
      ) : (
        <><Check aria-hidden /> {extra ? "Registrar serie extra" : "Registrar serie"}</>
      )}
    </button>
  );
}
