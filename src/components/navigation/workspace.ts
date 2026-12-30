import { createApiRepository } from "@/lib/api-repository";
import { createLiveController } from "@/lib/live-controller";
import { browserLiveStorage, draftKey, readDraft } from "@/lib/live-draft";
import { canonicalSession, type DraftScope } from "@/lib/live-session";
import { createMethodClient } from "@/lib/method-client/client";
import { createApiSessionRepository } from "@/lib/session-api-repository";
import { createLocalSessionRepository, failure, SESSIONS_KEY } from "@/lib/session-repository";
import { browserStorage, createLocalStorageRepository } from "@/lib/storage";
import { createTrainingStore, exclusive } from "@/lib/training-store";
import { accountRequest, invalidateAccess, isCurrent, localCopy, requireCurrent, type Session } from "../use-session";
import { hasPendingEdit } from "../live/session-edit";
import { hasPendingPlanEdit } from "../method/plan-edit";
import { createPlanExit } from "./plan-exit";
import { sessionSource } from "./destination";

/** Se crea solo tras elegir invitado o verificar la cuenta. Las vistas comparten este único par. */
export function workspace(access: Session) {
  const scope: DraftScope = access.user ? `u:${access.user.id}` : "local";
  const request = accountRequest(access);
  const local = scope === "local";
  const current = () => isCurrent(access);
  const legacy = () => current() && sessionSource(method.getSnapshot()) === "legacy";
  const verifyLegacy = async () => legacy() && (await method.refresh()).ok && legacy();
  const weeks = local ? createLocalStorageRepository(browserStorage) : createApiRepository((path, init) => {
    if (init?.method === "PUT" && !legacy()) throw new Error("Las anotaciones anteriores son de solo lectura.");
    return request(path, init);
  });
  const store = createTrainingStore(weeks, undefined, local, {
    scope, current, ...(!local && { editable: legacy, verifyEdit: verifyLegacy }),
  });
  const repository = local ? createLocalSessionRepository(browserStorage) : createApiSessionRepository(accountRequest(access, legacy));
  const storage = browserLiveStorage();
  let unreadable = false;
  const scopedStorage = storage && {
    getItem(key: string) {
      requireCurrent(access);
      try {
        const raw = storage.getItem(key);
        unreadable = false;
        return raw;
      } catch {
        unreadable = true;
        return ""; // El lector v1 confunde las excepciones con ausencia.
      }
    },
    setItem(key: string, value: string) {
      requireCurrent(access);
      if (unreadable) throw new Error("No se pudo leer la sesión.");
      storage.setItem(key, value);
      if (access.user && key === draftKey(scope)) localCopy(access, () => {
        try { return storage.getItem(key) === value; } catch { return false; }
      });
    },
    removeItem(key: string) {
      requireCurrent(access);
      if (unreadable) throw new Error("No se pudo leer la sesión.");
      storage.removeItem(key);
    },
  };

  // Solo una acción sobre un borrador activo puede autorizar su primer envío.
  let intent: string | undefined;
  const uncertain = () => failure("unavailable", "Falta confirmar si se ha guardado.");
  const controller = createLiveController({
    scope, storage: scopedStorage, current,
    verifyHistory: local ? undefined : verifyLegacy,
    // Una baja puede invalidar incluso un 401 de una comprobación anterior.
    inspectWeek: (monday, valid) =>
      (local ? repository : createApiSessionRepository(accountRequest(access, () => legacy() && valid()))).loadWeek(monday),
    repository: {
      ...repository,
      async complete(frozen) {
        if (!current() || (!local && (!legacy() || intent !== frozen.id))) return uncertain();
        intent = undefined;
        const result = await repository.complete(frozen);
        if (!current()) return uncertain();
        if (!result.ok || result.outcome === "created") return result;
        const week = await repository.loadWeek(frozen.weekMonday);
        if (current() && week.ok && !week.blocked &&
            week.sessions.some(s => s.id === frozen.id && canonicalSession(s) === canonicalSession(frozen))) return result;
        return uncertain();
      },
    },
  });
  // El gesto se refiere al borrador que se veía antes de esperar el turno. La cuenta
  // solo necesita la exclusión hasta congelarlo, nunca mientras espera a la red.
  const submit = async (action: typeof controller.finish, kind: "finish" | "retry" | "replace" | "void") => {
    const changed = { ok: false as const, error: "No se pudo comprobar la copia guardada. Revisa la sesión." };
    if (!current()) return changed;
    if (kind === "void" && !local) return legacy() ? action() : changed;
    const draft = controller.getSnapshot().draft;
    if (kind === "finish" ? draft?.status !== "active" : !local) return changed;
    try {
      const history = kind === "replace" ? storage?.getItem(SESSIONS_KEY) : null;
      const { result } = await exclusive("live-v1", async () => {
        if (!current() || !scopedStorage) return { result: changed };
        const saved = readDraft(scopedStorage, scope);
        if (saved.unreadable || JSON.stringify(saved.draft) !== JSON.stringify(draft) ||
            JSON.stringify(controller.getSnapshot().draft) !== JSON.stringify(draft) ||
            (kind === "replace" && storage?.getItem(SESSIONS_KEY) !== history)) return { result: changed };
        intent = kind === "finish" ? draft?.id : undefined;
        try { return { result: local ? await action() : action() }; }
        finally { intent = undefined; }
      });
      return result;
    } catch { return changed; }
  };
  const actions = {
    ...controller,
    finish: () => submit(controller.finish, "finish"),
    completeAsPlanned: () => submit(controller.completeAsPlanned, "finish"),
    retry: () => submit(controller.retry, "retry"),
    confirmReplaceHistory: () => submit(controller.confirmReplaceHistory, "replace"),
    voidSession: (id: string) => submit(() => controller.voidSession(id), "void"),
  };
  const method = createMethodClient({
    owner: scope, generation: access.generation, current, zone: access.user?.defaultZone,
    invalidate: (reason, sameOwner) => invalidateAccess(access, reason, sameOwner),
    localCopy: saved => localCopy(access, saved ? () => !hasPendingEdit(method) && !hasPendingPlanEdit(method) : undefined),
    previous: () => current() ? browserStorage() : null,
    legacyBlocked: () => !scopedStorage || scopedStorage.getItem(draftKey(scope)) !== null,
  });
  return { store, controller, actions, method, planExit: createPlanExit(method), scope, volatile: !storage };
}
