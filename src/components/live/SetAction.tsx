import type { MouseEventHandler } from "react";
import { Check, History } from "lucide-react";

import type { LiveDraft } from "@/lib/live-session";
import { restView } from "./rest-clock";
import { useClock } from "./use-clock";

interface SetActionProps {
  rest: LiveDraft["rest"];
  atLimit: boolean;
  invalid: boolean;
  extra: boolean;
  label: string;
  onUndo: MouseEventHandler<HTMLButtonElement>;
  onRecord: MouseEventHandler<HTMLButtonElement>;
}

export function SetAction({ rest, atLimit, invalid, extra, label, onUndo, onRecord }: SetActionProps) {
  const now = useClock(rest ? 1000 : null);
  const undo = atLimit || restView(rest, now)?.phase === "running";

  return (
    <button
      type="button"
      className="s2s-action"
      data-live-set-button
      aria-label={undo ? "Deshacer registro" : label}
      aria-disabled={!undo && invalid}
      onClick={undo ? onUndo : onRecord}
    >
      {undo ? (
        <><History aria-hidden /> Deshacer registro</>
      ) : (
        <><Check aria-hidden /> {extra ? "Registrar serie extra" : "Registrar serie"}</>
      )}
    </button>
  );
}
