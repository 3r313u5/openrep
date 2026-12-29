import { createApiRepository } from "@/lib/api-repository";
import { createLiveController } from "@/lib/live-controller";
import { browserLiveStorage, draftKey, readDraft } from "@/lib/live-draft";
import { canonicalSession, type DraftScope } from "@/lib/live-session";
import { createMethodClient } from "@/lib/method-client/client";
import { createApiSessionRepository } from "@/lib/session-api-repository";
import { createLocalSessionRepository, failure } from "@/lib/session-repository";
import { browserStorage, createLocalStorageRepository } from "@/lib/storage";
import { createTrainingStore } from "@/lib/training-store";
import { accountRequest, invalidateAccess, isCurrent, requireCurrent, type Session } from "../use-session";

/** Se crea solo tras elegir invitado o verificar la cuenta. Las vistas comparten este único par. */
export function workspace(access: Session) {
  const scope: DraftScope = access.user ? `u:${access.user.id}` : "local";
  const request = accountRequest(access);
  const local = scope === "local";
  const weeks = local ? createLocalStorageRepository(browserStorage) : createApiRepository(request);
  const current = () => isCurrent(access);
  const store = createTrainingStore(weeks, undefined, local, { scope, current });
  const repository = local ? createLocalSessionRepository(browserStorage) : createApiSessionRepository(accountRequest(access));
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
    scope, storage: scopedStorage,
    repository: {
      ...repository,
      async complete(frozen) {
        if (!current() || intent !== frozen.id) return uncertain();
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
  const submit = (action: typeof controller.finish) => {
    const draft = controller.getSnapshot().draft;
    if (!current() || draft?.status !== "active" ||
        JSON.stringify(readDraft(scopedStorage, scope).draft) !== JSON.stringify(draft)) {
      return Promise.resolve({ ok: false as const, error: "No se pudo comprobar el borrador guardado. La sesión sigue abierta." });
    }
    intent = draft.id;
    try { return action(); } finally { intent = undefined; }
  };
  const actions = {
    ...controller,
    finish: () => submit(controller.finish),
    completeAsPlanned: () => submit(controller.completeAsPlanned),
  };
  // Una baja puede invalidar incluso un 401 de una comprobación anterior.
  const inspectWeek = (monday: string, valid: () => boolean) =>
    (local ? repository : createApiSessionRepository(accountRequest(access, valid))).loadWeek(monday);
  const method = createMethodClient({
    owner: scope, generation: access.generation, current, zone: access.user?.defaultZone,
    invalidate: reason => invalidateAccess(access, reason),
    previous: () => current() ? browserStorage() : null,
    legacyBlocked: () => !scopedStorage || scopedStorage.getItem(draftKey(scope)) !== null,
  });
  return { store, controller, actions, inspectWeek, method, scope, volatile: !storage };
}
