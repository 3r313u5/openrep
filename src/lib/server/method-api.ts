import type { OperationKind } from "../method/contracts.ts";
import { rateLimit } from "./api.ts";
import type { Handler } from "./api.ts";
import { requireUser } from "./auth.ts";
import { json } from "./http.ts";
import { conflict, identifier, invalid, lockAccount, lockSession, methodAccess, missing } from "./method-access.ts";
import { listDocuments, readDocument, writeDocument } from "./method-documents.ts";
import { closeSession, updateSession } from "./method-history.ts";
import { history, readHabit, sessionPointer } from "./method-reader.ts";
import { applyOperation, lookup, readOperation } from "./method-operations.ts";
import { acceptPlan, currentPlan, decide, propose, readProposal, saveDraft, versionAt } from "./method-plans.ts";

export function methodWrite(kind: OperationKind): Handler {
  return async (ctx, request, params) => {
    const { id: user } = await requireUser(ctx, request);
    if (kind === "POST /closures") await rateLimit(ctx, "sessions-save", user, 120, 300);
    else await rateLimit(ctx, "method-write", user, 600, 300);
    const input = await readOperation(request);
    const plan = () => identifier(params.planId);
    return ctx.db.transaction(async db => {
      await lockAccount(db, user, true);
      await lockSession(db, user, request, ctx.now());
      const access = await methodAccess(db, user);
      if (!access.capabilities.methodReadable) conflict("client_outdated");
      const result = await applyOperation(db, user, access, kind, input, async command => {
        const base = command.baseRev;
        switch (command.kind) {
          case "PUT /profile":
            return writeDocument(db, user, "profile", "self", base, command.data);
          case "PUT /interview":
            return writeDocument(db, user, "interview", "self", base, command.data);
          case "PUT /plans/{planId}/draft":
            return saveDraft(db, user, plan(), base, command.data, !!command.source);
          case "POST /plans/{planId}/versions":
            return acceptPlan(db, user, plan(), base, command.data, ctx.now());
          case "POST /plans/{planId}/proposals":
            return propose(db, user, plan(), base, command.data);
          case "POST /plans/{planId}/decisions":
            return decide(db, user, plan(), base, command.data, ctx.now());
          case "POST /closures":
            return closeSession(db, user, base, command.data, ctx.now());
          case "POST /sessions/{sessionId}/corrections":
          case "POST /sessions/{sessionId}/void":
            return updateSession(db, user, identifier(params.sessionId), base, command.data, ctx.now());
          case "PUT /references/{id}":
          case "DELETE /references/{id}":
            return writeDocument(db, user, "references", identifier(params.id), base, command.data);
          case "PUT /measures/{id}":
          case "DELETE /measures/{id}":
            return writeDocument(db, user, "measures", identifier(params.id), base, command.data);
        }
      });
      return json(result);
    });
  };
}

type Read = "capabilities" | "profile" | "interview" | "current" | "version" | "draft" | "proposal" | "history" |
  "habit" | "references" | "measures" | "operations" | "closures";

export function methodRead(resource: Read): Handler {
  return async (ctx, request, params) => {
    const { id: user } = await requireUser(ctx, request);
    const query = new URL(request.url).searchParams;
    const allowed = resource === "history" ? ["sessionId", "occurrenceId", "variantId", "from", "to", "cursor"] :
      resource === "habit" ? ["from", "to"] :
        (resource === "measures" || resource === "references") && !params.id ? ["cursor"] : [];
    for (const key of query.keys()) if (!allowed.includes(key) || query.getAll(key).length !== 1) invalid();
    const plan = () => identifier(params.planId);
    return ctx.db.transaction(async db => {
      await lockAccount(db, user, false);
      await lockSession(db, user, request, ctx.now());
      const access = await methodAccess(db, user);
      if (resource === "capabilities") return json(access.capabilities);
      if (!access.capabilities.methodReadable) conflict("client_outdated");
      switch (resource) {
        case "profile":
        case "interview":
          return json(await readDocument(db, user, resource, "self"));
        case "current":
          return json(await currentPlan(db, user));
        case "version": {
          const v = identifier(params.v);
          if (!/^[1-9]\d*$/.test(v) || Number(v) > 2147483647) missing();
          return json({ rev: Number(v), data: await versionAt(db, user, plan(), Number(v)) });
        }
        case "draft":
          return json(await readDocument(db, user, "draft", plan()));
        case "proposal":
          return json(await readProposal(db, user, plan(), identifier(params.proposalId)));
        case "history": {
          const { body, occurrenceId } = await history(db, user, query);
          return occurrenceId === null ? json(body) : json(body, 200, { "X-OpenRep-Occurrence": encodeURIComponent(occurrenceId) });
        }
        case "habit":
          return json(await readHabit(db, user, query));
        case "references":
        case "measures":
          return json(params.id === undefined
            ? await listDocuments(db, user, resource, access.cut, query.get("cursor"))
            : await readDocument(db, user, resource, identifier(params.id)));
        case "closures":
        case "operations": {
          const result = await lookup(db, user, access, identifier(params.opId));
          if (resource === "operations") return json(result);
          if (!result.receipt) return json({ ...result, current: null });
          if (result.receipt.kind !== "POST /closures") conflict("operation_conflict");
          return json({ ...result, current: await sessionPointer(db, user, result.receipt.resourceId) });
        }
      }
    });
  };
}
