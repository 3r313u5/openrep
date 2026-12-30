import type { AnyOperationEnvelope, OperationReceipt, SessionPointer, SessionRead } from "../method/contracts.ts";
import { validateSessionRead } from "../method/validation.ts";
import { checkPrevious, freeze, reopenSession, reserve, separate } from "./active.ts";
import { conflictActions, verifyPending } from "./conflicts.ts";
import { award } from "./guest.ts";
import { match, type Held } from "./pending.ts";
import { floor, observeSession } from "./observed.ts";
import { createReader } from "./reader.ts";
import { requireCalendar } from "./schedule.ts";
import { attempt, ClientError, ensure, transaction, type RowsForOwner } from "./storage.ts";
import {
  HttpFailure, lookup, makeEnvelope, receipt, resourceKey, ROOT, segment, transport, verifyEnvelope,
  type Intent,
} from "./transport.ts";
import type {
  Access, ActiveSession, Close, Failure, MethodRecords, Operation, PendingActions, Task,
} from "./types.ts";

function waiting(e: AnyOperationEnvelope): Held {
  return { envelope: e, view: { opId: e.command.opId, rev: 1, kind: e.kind, resourceId: e.resourceId,
    state: "queued", canRetry: false, ...(e.kind === "POST /closures" ? { frozen: e.command.data } : {}) } };
}

async function checkBase(rows: RowsForOwner, e: AnyOperationEnvelope) {
  const current = await rows.get("floor", resourceKey(e));
  ensure(!current?.deleted, "conflict", "resource_deleted");
  ensure((current?.rev ?? 0) === e.command.baseRev, "conflict", "revision_conflict");
}

async function store(rows: RowsForOwner, item: Held, patch: Partial<Operation>): Promise<Held> {
  const view = { ...item.view, canRetry: false, failure: undefined, ...patch, rev: item.view.rev + 1 };
  const saved = { ...item, view, observed: undefined };
  await rows.put("operation", saved, view.opId);
  return saved;
}

function verifiedSession(e: AnyOperationEnvelope, appliedRev: number, read: SessionRead) {
  ensure(e.kind === "POST /closures" || e.kind === "POST /sessions/{sessionId}/corrections" ||
    e.kind === "POST /sessions/{sessionId}/void", "uncertain");
  ensure(validateSessionRead(read) && read.sessionId === e.resourceId && read.rev >= appliedRev &&
    read.state !== "incomplete", "uncertain");
  if (read.state !== "completed") return read;
  const { provenance, closure } = read.data;
  if (e.kind === "POST /closures") {
    const { start } = e.command.data;
    ensure(provenance === "method" && closure.start.occurrenceId === start.occurrenceId &&
      closure.start.startedAt === start.startedAt && closure.start.habitDate === start.habitDate, "uncertain");
  } else {
    ensure(e.kind === "POST /sessions/{sessionId}/corrections", "uncertain");
    const { positionId, baseSetRev, changes } = e.command.data;
    const done = closure.positions.find(p => p.positionId === positionId)?.done;
    ensure(done && done.rev > baseSetRev && done.rev - baseSetRev - 1 <= read.rev - appliedRev, "uncertain");
    if (done.rev === baseSetRev + 1) {
      for (const key of Object.keys(changes) as (keyof typeof changes)[]) {
        ensure(done[key] === changes[key], "uncertain");
      }
    }
  }
  return read;
}

function fail(error: unknown): Failure {
  return error instanceof ClientError ? error.failure : { ok: false, reason: "uncertain" };
}

/** Solo se consulta después de acreditar el acuse exacto. Ni un mínimo de revisión
 * ni la ausencia en una lista sustituyen la lectura efectiva de estos recursos. */
async function confirmedDocument(rows: RowsForOwner, e: AnyOperationEnvelope, appliedRev: number) {
  if (e.kind === "DELETE /measures/{id}" || e.kind === "DELETE /references/{id}") {
    const doc = await rows.get(e.kind === "DELETE /measures/{id}" ? "measure" : "reference", e.resourceId);
    ensure(doc?.deleted === true && doc.data === null && doc.rev >= appliedRev, "uncertain");
    return doc;
  }
  if (e.kind === "POST /plans/{planId}/versions") {
    const doc = await rows.get("current");
    requireCalendar(doc);
    const { data } = e.command;
    const parent = data.action === "restore" ? data.restoreVersion : data.baseVersion;
    ensure(doc.data && doc.data.plan.planId === e.resourceId && doc.rev >= appliedRev &&
      (doc.rev === appliedRev ? doc.data.plan.version === data.baseVersion + 1 && doc.data.parentVersion === parent
        : doc.data.plan.version > data.baseVersion + 1), "uncertain");
    return doc;
  }
}

export function account(access: Access, changed: () => Promise<void>, grant: (opId: string) => void) {
  const port = transport(access);
  const reader = createReader(access, port, changed);
  const tickets = new Map<string, { rev: number; scope: string }>();
  const sending = new Set<string>();
  const write = <T>(work: (r: RowsForOwner) => Promise<T>) => transaction(access, "readwrite", work);
  const fence = (item: Held, visit = access) => async (phase: "write" | "verify" = "verify") => {
    return transaction(visit, "readonly", async rows => {
      const current = await match(rows, item.view, item.envelope);
      ensure(current.envelope.owner === access.owner, "stale");
      // Otra pestaña puede haber observado ya el efecto. La base solo condiciona el envío.
      if (phase === "write") await checkBase(rows, current.envelope);
      return true;
    });
  };

  function present(view: Operation): Operation {
    const ticket = tickets.get(view.opId);
    const canRetry = view.canRetry && ticket?.rev === view.rev && ticket.scope === port.scope();
    const state = view.state === "queued" && !sending.has(view.opId) ? "uncertain" : view.state;
    return { ...view, state, canRetry };
  }

  async function rememberFailure(item: Held, error: unknown, initial = false) {
    const failure = fail(error);
    if (!access.current() || failure.reason === "stale") throw new ClientError("stale");
    const { reason, code } = failure;
    const rejected = initial && !item.repeated && (reason === "invalid" || reason === "limit");
    // Un fallo al consultar el recibo no acredita el rechazo de la escritura.
    const conflict = reason === "conflict" && (initial || code === "operation_conflict") && code !== "cursor_stale";
    return write(async rows => {
      const current = await match(rows, item.view, item.envelope);
      const state = current.receipt ? "acknowledged" : conflict ? "conflict" : rejected ? "rejected" : "uncertain";
      if (state === "conflict" && current.view.frozen?.start.occurrenceId) await rows.invalidateAgenda();
      if (rejected) await rows.remove("inflight", resourceKey(current.envelope));
      if (state === "conflict" && error instanceof HttpFailure && error.conflict) {
        current.conflict = error.conflict;
        const { envelope } = current;
        if (initial && error.status === 409 && !item.repeated &&
            !current.repeated && current.view.state === "queued" && envelope.owner === access.owner &&
            envelope.accessGeneration === access.generation && envelope.command.dedupScope === port.scope() &&
            await rows.get("inflight", resourceKey(envelope)) === envelope.command.opId) {
          if (code === "operation_conflict") current.conflict = { firstCollision: envelope.fingerprint };
          if (error.planError === "revision_conflict" && current.view.rev === 1 && !envelope.command.source &&
              ((envelope.kind === "POST /plans/{planId}/proposals" && envelope.command.baseRev === 0) ||
               (envelope.kind === "PUT /plans/{planId}/draft" && envelope.command.data.origin === "method"))) {
            current.conflict.firstRevision = { fingerprint: envelope.fingerprint, owner: envelope.owner,
              generation: envelope.accessGeneration };
          }
        }
      }
      return (await store(rows, current, { state, failure })).view;
    });
  }

  async function acknowledge(item: Held, ack: OperationReceipt, current?: SessionPointer | null, guard = access) {
    const saved = await transaction(guard, "readwrite", async rows => {
      if (item.view.state === "conflict") await verifyPending(rows, item.view, item);
      const pending = await match(rows, item.view, item.envelope);
      ensure(!pending.receipt && await rows.get("inflight", resourceKey(item.envelope)) === item.view.opId, "stale");
      const key = resourceKey(pending.envelope);
      if (pending.envelope.kind === "POST /plans/{planId}/versions" ||
          pending.envelope.kind === "POST /plans/{planId}/decisions" ||
          pending.view.frozen?.start.occurrenceId) await rows.invalidateAgenda();
      if (!await rows.get("floor", key)) {
        await rows.put("counter", (await rows.get("counter", "cut") ?? 0) + 1, "cut");
      }
      await floor(rows, key, ack.appliedRev);
      if (current) await observeSession(rows, current);
      else if (pending.envelope.kind === "POST /sessions/{sessionId}/corrections" ||
        pending.envelope.kind === "POST /sessions/{sessionId}/void") {
        // El resumen anterior ya no es vigente. Hasta leer el detalle no afirmar el resultado.
        await observeSession(rows, { sessionId: ack.resourceId, rev: ack.appliedRev, state: "incomplete" });
      }
      return store(rows, { ...pending, receipt: ack }, { state: "acknowledged" });
    });
    await changed();
    return saved;
  }

  async function reconcile(item: Held, visit = access): Promise<Operation> {
    const { envelope: e, view } = item;
    ensure(item.receipt, "blocked");
    const { appliedRev } = receipt(item.receipt, e);
    const guard = Object.assign(fence(item, visit), { current: visit.current });
    async function acknowledged(rows: RowsForOwner) {
      const saved = await match(rows, view, e);
      ensure(saved.view.state === "acknowledged" && receipt(saved.receipt, e).appliedRev === appliedRev &&
        await rows.get("inflight", resourceKey(e)) === view.opId, "stale");
      return saved;
    }
    try {
      const read = await reader.effective(e, guard).catch(async error => {
        // La publicación de otra pestaña pudo dejar atrás este GET. No sustituir
        // un error de red, una denegación o un cambio de acceso por un dato local.
        if (!(error instanceof ClientError) || error.failure.reason !== "stale" || !access.current()) throw error;
        return transaction(access, "readonly", async rows => {
          const { observed } = await acknowledged(rows);
          if (observed && validateSessionRead(observed)) return observed;
          const document = await confirmedDocument(rows, e, appliedRev);
          if (!document) throw error;
          return document;
        });
      });
      const deleted = "deleted" in read && read.deleted;
      const detail = "sessionId" in read ? verifiedSession(e, appliedRev, read) : undefined;
      ensure(read.rev >= appliedRev, "uncertain");
      if (e.verb === "DELETE") ensure(deleted, "uncertain");
      let invited = false;
      if (e.kind === "POST /closures" && !e.command.source && detail?.state === "completed") {
        const habit = await reader.habit({}, guard);
        ensure(habit.dates.includes(detail.data.closure.start.habitDate), "uncertain");
        invited = habit.rirInvitationOpId === view.opId;
        if (invited) await reader.profile(guard);
      }
      const result = await transaction(visit, "readwrite", async rows => {
        const pending = await acknowledged(rows);
        const key = resourceKey(e);
        const minimum = await rows.get("floor", key);
        const current = detail && pending.observed ? verifiedSession(e, appliedRev, pending.observed) : detail;
        const document = await confirmedDocument(rows, e, appliedRev);
        ensure(minimum && (current ?? document ?? read).rev === minimum.rev &&
          (!minimum.deleted || deleted || current?.state === "voided"), "uncertain");
        if (current) {
          const pointer = await rows.get("pointer", current.sessionId);
          ensure(pointer?.rev === current.rev && pointer.state === current.state, "uncertain");
        }
        const milestone = invited && current?.state === "completed" ? await award(rows, view.opId) : {};
        const confirmed: Operation = { ...view, ...milestone, rev: view.rev + 1, state: "confirmed", current,
          canRetry: false, frozen: undefined, failure: undefined };
        if (e.kind === "POST /closures" && current && !e.command.source) {
          const start = e.command.data.start;
          const hold = await rows.get("session", start.sessionId);
          ensure(hold?.opId === view.opId && hold.phase === "pending", "conflict", "session_conflict");
          if (start.occurrenceId) ensure((await rows.get("occurrence", start.occurrenceId))?.opId === view.opId,
            "conflict", "occurrence_conflict");
          await reserve(rows, start, current.state === "voided" ? "voided" : "completed", view.opId);
          await rows.put("operation", { view: { ...confirmed, inviteRir: false }, receipt: pending.receipt }, view.opId);
        } else await rows.remove("operation", view.opId);
        await rows.remove("inflight", key);
        return confirmed;
      });
      if (result.inviteRir) grant(result.opId);
      return result;
    } catch (error) {
      ensure(visit.current(), "stale");
      // Una lectura inferior al mínimo es recuperable únicamente volviendo a leer.
      if (error instanceof ClientError && error.failure.reason === "stale" && access.current()) {
        await fence(item)();
        return item.view;
      }
      return rememberFailure(item, error);
    }
  }

  async function send(item: Held, guard = access) {
    const { envelope: e } = item;
    await verifyEnvelope(guard, e);
    let ack: OperationReceipt;
    try {
      const reply = await port.request("op:" + e.command.opId, e.path, e, fence(item, guard));
      ensure(Object.keys(reply).length === 2 && (reply.outcome === "created" || reply.outcome === "existing"), "uncertain");
      ack = receipt(reply.receipt, e);
    } catch (error) {
      return rememberFailure(item, error, error instanceof HttpFailure);
    }
    return reconcile(await acknowledge(item, ack));
  }

  async function launch(item: Held, guard?: Access) {
    const id = item.view.opId;
    sending.add(id);
    try {
      // Al sustituir un borrador, publicar la retirada antes del PUT desmontaría su propio editor.
      if (!guard) await changed();
      return await send(item, guard);
    } finally {
      sending.delete(id);
      if (guard && access.current()) await changed();
    }
  }

  function run(action: () => Promise<Operation>): Task<Operation> {
    return attempt(access, async () => {
      try { return await action(); }
      finally { if (access.current()) await changed(); }
    });
  }

  async function submit(intent: Intent, reviewed?: ActiveSession, onReserve?: (r: RowsForOwner, item: Held) => Promise<void>) {
    const scope = port.scope();
    ensure(scope, "blocked", "dedup_unavailable");
    const e = await makeEnvelope(access, intent, scope);
    const item = await write(async rows => {
      ensure(port.scope() === scope, "blocked");
      await checkBase(rows, e);
      const key = resourceKey(e);
      ensure(!await rows.get("inflight", key), "conflict", "operation_conflict");
      const item = waiting(e);
      if (reviewed) {
        await checkPrevious(rows, access);
        item.original = await separate(rows, reviewed, e.command.opId);
        rows.copy = true;
      }
      else ensure(!await rows.get("operation", e.command.opId), "conflict", "operation_conflict");
      if (onReserve) await onReserve(rows, item);
      await rows.put("operation", item, e.command.opId);
      await rows.put("inflight", e.command.opId, key);
      return item;
    });
    return launch(item);
  }

  function close(active: ActiveSession, options: Close) {
    return run(async () => {
      const reviewed = structuredClone(active);
      const closure = freeze(reviewed, options, new Date().toISOString());
      return submit({ kind: "POST /closures", data: closure, id: closure.start.sessionId, baseRev: 0 }, reviewed);
    });
  }

  const operations: PendingActions = {
    ...conflictActions(access, port, reader, changed, async (item, proof, guard) => {
      await reconcile(await acknowledge(item, proof.receipt, proof.current, guard), guard);
      await changed();
    }, {
      prepare: async (guard, draft, baseRev, scope) => waiting(await makeEnvelope(guard, {
        kind: "PUT /plans/{planId}/draft", data: draft, baseRev, id: draft.planId,
      }, scope)),
      send: launch,
    }),
    check: key => run(async () => {
      ensure(port.readable(), "blocked");
      const item = await write(async rows => {
        const saved = await match(rows, key);
        ensure(saved.view.state !== "rejected" && saved.view.state !== "conflict", "blocked");
        ensure((saved.view.failure?.retryAfter ?? 0) <= Date.now(), "unavailable");
        return store(rows, saved, { state: saved.receipt ? "acknowledged" : "uncertain" });
      });
      tickets.delete(key.opId);
      const e = item.envelope;
      await verifyEnvelope(access, e);
      if (item.receipt) return reconcile(item);
      const route = e.kind === "POST /closures" ? "/closures/" : "/operations/";
      let resolved;
      try {
        resolved = lookup(await port.request("op:" + key.opId, ROOT + route + segment(key.opId),
          undefined, fence(item)), e);
      } catch (error) { return rememberFailure(item, error); }
      if (resolved.status === "recorded") return reconcile(await acknowledge(item, resolved.receipt, resolved.current));
      const saved = await write(async rows => {
        const current = await match(rows, item.view, item.envelope);
        if (resolved.current) await observeSession(rows, resolved.current);
        const known = await rows.get("floor", resourceKey(e));
        const canRetry = resolved.status === "absent" && resolved.retryAllowed && !resolved.current &&
          !current.receipt && !known?.deleted && (known?.rev ?? 0) === e.command.baseRev &&
          resolved.dedupScope === e.command.dedupScope && port.scope() === e.command.dedupScope;
        return store(rows, current, { state: "uncertain", canRetry });
      });
      if (saved.view.canRetry) tickets.set(key.opId, { rev: saved.view.rev, scope: e.command.dedupScope });
      return saved.view;
    }),
    retry: key => run(async () => {
      const ticket = tickets.get(key.opId);
      ensure(ticket?.rev === key.rev && ticket.scope === port.scope(), "blocked");
      tickets.delete(key.opId);
      await port.capabilities();
      const item = await write(async rows => {
        const saved = await match(rows, key);
        ensure(!saved.receipt && saved.view.state === "uncertain" && saved.view.canRetry &&
          saved.envelope.command.dedupScope === port.scope(), "blocked", "dedup_unavailable");
        await checkBase(rows, saved.envelope);
        return store(rows, { ...saved, repeated: true }, { state: "queued" });
      });
      return launch(item);
    }),
    reopen: key => attempt(access, async () => {
      const active = await write(async rows => {
        const saved = await match(rows, key);
        ensure(port.scope() && saved.original && !saved.receipt && !saved.repeated && saved.view.state === "rejected",
          "blocked");
        await checkBase(rows, saved.envelope);
        const result = await reopenSession(rows, access, key.opId, saved.original);
        await rows.remove("operation", key.opId);
        return result;
      });
      await changed();
      return active;
    }),
  };
  const post = (intent: Intent) => run(() => submit(intent));
  const records: MethodRecords = {
    ...reader.reads,
    saveProfile: (data, baseRev) => post({ kind: "PUT /profile", data, baseRev, id: "self" }),
    saveInterview: (data, baseRev) => post({ kind: "PUT /interview", data, baseRev, id: "self" }),
    saveDraft: (data, baseRev) => post({ kind: "PUT /plans/{planId}/draft", data, baseRev, id: data.planId }),
    accept: (id, data, baseRev) => post({ kind: "POST /plans/{planId}/versions", data, baseRev, id }),
    propose: data => post({ kind: "POST /plans/{planId}/proposals", data, baseRev: 0, id: data.proposalId }),
    decide: (data, baseRev) => post({ kind: "POST /plans/{planId}/decisions", data, baseRev, id: data.proposalId }),
    correct: (data, baseRev) => post({ kind: "POST /sessions/{sessionId}/corrections", data, baseRev, id: data.sessionId }),
    voidSession: (id, baseRev) => post({ kind: "POST /sessions/{sessionId}/void", data: null, baseRev, id }),
    saveReference: (data, baseRev) => post({ kind: "PUT /references/{id}", data, baseRev, id: data.referenceId }),
    saveMeasure: (data, baseRev) => post({ kind: "PUT /measures/{id}", data, baseRev, id: data.measureId }),
    deleteReference: (id, baseRev) => post({ kind: "DELETE /references/{id}", data: null, baseRev, id }),
    deleteMeasure: (id, baseRev) => post({ kind: "DELETE /measures/{id}", data: null, baseRev, id }),
  };
  return { port, records, operations, close, present, submit, run };
}
