import type { MethodClient } from "../../lib/method-client/types.ts";
import { hasPendingPlanEdit, observePendingPlanEdit } from "../method/plan-edit.ts";

/** Una por cliente. Cuenta solo necesita distinguir si sigue en riesgo la misma edición. */
export function createPlanExit(client: MethodClient) {
  let revision = 0;

  function observe(target: Window) {
    let listening = false;
    function warn(event: BeforeUnloadEvent) {
      if (!hasPendingPlanEdit(client)) return;
      event.preventDefault();
      event.returnValue = true;
    }
    function sync() {
      const pending = hasPendingPlanEdit(client);
      if (listening === pending) return;
      listening = pending;
      if (pending) target.addEventListener("beforeunload", warn);
      else target.removeEventListener("beforeunload", warn);
    }

    const unsubscribe = observePendingPlanEdit(client, () => {
      revision++;
      sync();
    });
    sync();
    return () => {
      unsubscribe();
      if (listening) target.removeEventListener("beforeunload", warn);
    };
  }

  return { observe, revision: () => hasPendingPlanEdit(client) ? revision : null };
}
