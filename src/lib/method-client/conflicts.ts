import type { PlanDraft, PlanRef, ReceiptLookup, SessionClosure, SessionRead } from "../method/contracts.ts";
import { closeSession, startSession } from "../method/session.ts";
import { validateSessionRead } from "../method/validation.ts";
import { checkPrevious, persist, reserve } from "./active.ts";
import { observeSession, sameContent } from "./observed.ts";
import { match, type Held } from "./pending.ts";
import type { Reader } from "./reader.ts";
import { sameCalendar } from "./schedule.ts";
import { attempt, ClientError, ensure, transaction, type RowsForOwner } from "./storage.ts";
import {
  collisionReceipt, HttpFailure, lookup, object, resourceKey, ROOT, segment, sessionKey, verifyEnvelope,
  type Fence, type Transport,
} from "./transport.ts";
import type {
  Access, ConflictChoice, ConflictComparison, ConflictResolution, DraftReplacement, Operation, OperationKey, PendingActions, Task,
} from "./types.ts";

type Recorded = Extract<ReceiptLookup, { status: "recorded" }>;
type Attempt = Held & { sourceLink?: Awaited<ReturnType<RowsForOwner["importByOperation"]>> };
type Comparison = {
  held: Attempt;
  value: ConflictComparison;
  permission: number;
  collision?: Recorded["receipt"];
  dependencies: { key: string; rev: number; data: unknown }[];
};
type Decision = { prior: Comparison; choice: ConflictChoice; displayed: ConflictComparison; draft?: PlanDraft };
type DraftSubmission = {
  prepare(guard: Access, draft: PlanDraft, baseRev: number, scope: string): Promise<Held>;
  send(item: Held, guard: Access): Promise<Operation>;
};

/** No reanudar el plan perdido. Solo se trasladan hechos del cierre local, no huecos ni índices de exportación. */
export function freeDraft(closure: SessionClosure, sessionId: string) {
  const { startedAt, startZone } = closure.start;
  const draft = startSession({ sessionId, startedAt, startZone });
  draft.positions = closure.positions.flatMap(p => p.done ? [{
    ...p, origin: "extra" as const, slotId: null, plannedVariant: null, done: { ...p.done, v1Index: null },
  }] : []);
  // Dominio comprueba que la nueva sesión puede cerrarse. El borrador no recibe ese cierre.
  closeSession(draft, { closedAt: closure.closedAt, confirmEmpty: true });
  return draft;
}

export async function verifyPending(rows: RowsForOwner, key: OperationKey, expected?: Attempt) {
  const item: Attempt = await match(rows, key, expected?.envelope);
  const { envelope: e, view } = item;
  ensure(view.state === "conflict" && view.failure?.reason === "conflict" && !item.receipt &&
    !view.canRetry && await rows.get("inflight", resourceKey(e)) === key.opId, "stale");
  const source = e.command.source;
  if (source) {
    const local = rows.importSource();
    item.sourceLink = await local.importByOperation(key.opId);
    const { link } = item.sourceLink;
    ensure(!link.retained && link.to === e.owner && link.targetId === e.resourceId &&
      link.sourceId === source.sourceId && await local.get("originId") === source.originId, "stale");
  }
  if (e.kind === "POST /closures") {
    const { sessionId, occurrenceId } = e.command.data.start;
    ensure(e.command.baseRev === 0 && sameContent(view.frozen, e.command.data), "stale");
    if (!source) {
      const hold = { sessionId, occurrenceId, phase: "pending", opId: key.opId };
      ensure(item.original && sameContent(item.original.draft.start, e.command.data.start) &&
        sameContent(await rows.get("session", sessionId), hold) &&
        (!occurrenceId || sameContent(await rows.get("occurrence", occurrenceId), hold)), "stale");
    }
  }
  ensure(!expected || sameContent(item, expected), "stale");
  return item;
}

async function release(rows: RowsForOwner, access: Access, item: Attempt, choice: ConflictChoice) {
  const { envelope: e, sourceLink } = item;
  let active = null;
  if (e.kind === "POST /closures" && !e.command.source) {
    const { sessionId, occurrenceId } = e.command.data.start;
    if (choice === "free") {
      await checkPrevious(rows, access);
      ensure(!await rows.get("active"), "blocked", "session_conflict");
      const id = crypto.randomUUID();
      ensure(id !== sessionId && !await rows.get("session", id) && !await rows.get("facts", id) &&
        !await rows.get("pointer", id) && !await rows.get("inflight", sessionKey(id)), "blocked");
      const draft = freeDraft(e.command.data, id);
      const first = draft.positions[0];
      await reserve(rows, draft.start, "active", null);
      active = await persist(rows, { rev: 0, draft, openRestAfter: null,
        selection: first ? { positionId: first.positionId } : null });
    }
    await rows.remove("session", sessionId);
    if (occurrenceId) {
      await rows.remove("occurrence", occurrenceId);
      await rows.invalidateAgenda();
    }
  }
  if (sourceLink) {
    // Conservar el original y su destino sin contar el intento rechazado como una importación realizada.
    const local = rows.importSource();
    const { link, key } = sourceLink;
    const { to, sourceId, sourceRev, targetId } = link;
    await local.put("importLink", { to, sourceId, sourceRev, targetId, retained: true }, key);
  }
  await rows.remove("inflight", resourceKey(e));
  await rows.remove("operation", e.command.opId);
  return active;
}

/** Un código de rechazo solo vale para los destinos donde tiene significado. */
function resourceConflict({ envelope, view }: Held) {
  const { kind } = envelope;
  switch (view.failure?.code) {
    case "revision_conflict": return kind !== "POST /closures";
    case "session_conflict": return kind === "POST /closures" ||
      kind === "POST /sessions/{sessionId}/corrections" || kind === "POST /sessions/{sessionId}/void";
    case "occurrence_conflict": return kind === "POST /closures";
    case "resource_deleted": return kind.endsWith("/measures/{id}") || kind.endsWith("/references/{id}");
    case "import_conflict": return !!envelope.command.source;
    default: return false;
  }
}

/** El selector pertenece al cierre propio, nunca a la orden que ocupa su clave. */
function byOccurrence({ view }: Held) {
  return view.failure?.code === "occurrence_conflict" ||
    (view.failure?.code === "operation_conflict" && !!view.frozen?.start.occurrenceId);
}

async function readClosure(item: Held, port: Transport, fence: Fence) {
  const { view, conflict } = item;
  const slot = byOccurrence(item);
  const occurrenceId = view.frozen?.start.occurrenceId;
  ensure(!slot || occurrenceId, "uncertain");
  const selector = slot ? "occurrenceId=" + segment(occurrenceId!) : "sessionId=" + segment(view.resourceId);
  const result = await port.request("winner:" + view.opId, ROOT + "/history?" + selector, undefined, fence);
  ensure(validateSessionRead(result) && result.state !== "incomplete" &&
    (conflict?.sessionId === undefined || result.sessionId === conflict.sessionId), "uncertain");
  if (slot) {
    ensure(!result.data || result.data.closure.start.occurrenceId === occurrenceId, "uncertain");
  } else ensure(result.sessionId === view.resourceId, "uncertain");
  return result;
}

async function verifyWinner(rows: RowsForOwner, item: Held, winner: SessionRead) {
  const { sessionId, state, rev, data } = winner;
  const prior = await rows.get("sessionOccurrence", sessionId);
  const occurrence = byOccurrence(item) ? item.view.frozen?.start.occurrenceId : data?.closure.start.occurrenceId;
  if (occurrence !== undefined) {
    ensure(prior === undefined || prior === occurrence, "uncertain");
    if (prior === undefined) await rows.put("sessionOccurrence", occurrence, sessionId);
  }
  ensure(await observeSession(rows, winner) === true, "uncertain");
  const pointer = await rows.get("pointer", sessionId);
  ensure(pointer?.rev === rev && pointer.state === state && !pointer.disputed, "uncertain");
  if (occurrence) {
    const known = await rows.get("consumed", occurrence);
    ensure(known !== "voided" || state === "voided", "stale");
    if (known !== state) {
      await rows.put("consumed", state, occurrence);
      await rows.invalidateAgenda();
    }
  }
}

type Revision = { baseRev: number; rev: number };
type PlanInputs = { resource: Revision; draft?: Revision; profile?: Revision; changedPlan?: boolean };

/** currentRev no identifica el documento. Solo puede corroborar un avance desde su propia base. */
export function planSuperseded({ resource, draft, profile, changedPlan }: PlanInputs, hint?: number) {
  const inputs = [resource];
  if (draft) inputs.push(draft);
  if (profile) inputs.push(profile);
  ensure(inputs.every(input => input.rev >= input.baseRev), "uncertain");
  if (hint !== undefined) {
    return Number.isSafeInteger(hint) && inputs.some(input => input.baseRev < hint && hint <= input.rev);
  }
  return !!changedPlan || inputs.some(input => input.rev > input.baseRev);
}

function firstRevision({ envelope: e, view, conflict, repeated }: Held) {
  const proof = conflict?.firstRevision;
  return !!proof && !repeated && !e.command.source && view.rev === 2 && view.failure?.code === "revision_conflict" &&
    proof.owner === e.owner && proof.generation === e.accessGeneration && proof.fingerprint === e.fingerprint;
}

function methodConflict({ envelope, view }: Held) {
  return envelope.kind === "PUT /plans/{planId}/draft" && !envelope.command.source &&
    envelope.command.data.origin === "method" && view.failure?.code === "revision_conflict";
}

function changedPlan(base: PlanRef, current?: PlanRef) {
  if (!current) {
    ensure(base.version === 0, "uncertain");
    return false;
  }
  if (base.planId !== current.planId) return true;
  ensure(current.version >= base.version, "uncertain");
  return current.version > base.version;
}

async function readVersion(item: Held, reader: Reader, fence: Fence) {
  const { envelope: e } = item;
  const dependencies: Comparison["dependencies"] = [];
  const expected = e.command.baseRev;
  async function readPointer() {
    const pointer = await reader.current(fence);
    dependencies.push({ key: "/plans/current", rev: pointer.rev, data: pointer.data });
    return pointer.data;
  }
  async function readProfile(...sources: (number | null | undefined)[]) {
    const profile = await reader.profile(fence);
    ensure(sources.every(rev => rev == null || (profile.data && profile.rev >= rev)), "uncertain");
    dependencies.push({ key: "/profile", rev: profile.rev, data: profile.data });
    return profile.rev;
  }
  async function readDraft(base: PlanRef, baseRev: number, current?: PlanRef) {
    const { rev, data } = await reader.draft(base.planId, fence);
    ensure(data && rev >= baseRev && data.baseVersion >= base.version, "uncertain");
    if (rev === baseRev) ensure(data.baseVersion === base.version, "uncertain");
    if (!current || current.planId === base.planId)
      ensure(data.baseVersion <= (current?.version ?? 0), "uncertain");
    dependencies.push({ key: "/plans/" + segment(base.planId) + "/draft", rev, data });
    return { baseRev, rev, baseVersion: data.baseVersion, profileRev: data.profileRev };
  }
  if (e.kind === "PUT /plans/{planId}/draft" && methodConflict(item)) {
    const local = e.command.data;
    const current = await reader.draft(e.resourceId, fence);
    const pointer = await readPointer();
    const base = { planId: local.planId, version: local.baseVersion };
    changedPlan(base, pointer?.plan);
    if (current.data && (!pointer || pointer.plan.planId === base.planId))
      ensure(current.data.baseVersion <= (pointer?.plan.version ?? 0), "uncertain");
    ensure(local.profileRev !== null, "uncertain");
    const rev = await readProfile(local.profileRev, current.data?.profileRev, pointer?.profileRev);
    const interview = await reader.interview(fence);
    dependencies.push({ key: "/interview", rev: interview.rev, data: interview.data });
    const plan: PlanInputs = { resource: { baseRev: expected, rev: current.rev },
      profile: { baseRev: local.profileRev, rev } };
    return { current, dependencies, plan };
  }
  if (e.kind === "POST /plans/{planId}/versions") {
    const { rev, data, occurrences, agenda } = await reader.current(fence);
    const order = (a: { occurrenceId: string }, b: { occurrenceId: string }) =>
      a.occurrenceId < b.occurrenceId ? -1 : a.occurrenceId === b.occurrenceId ? 0 : 1;
    const current = { rev, data, occurrences: [...occurrences].sort(order),
      agenda: agenda && { ...agenda, states: [...agenda.states].sort(order) } };
    const action = e.command.data;
    const base = { planId: e.resourceId, version: action.baseVersion };
    const plan: PlanInputs = { resource: { baseRev: expected, rev } };
    ensure(!changedPlan(base, data?.plan) || rev > expected, "uncertain");
    if (action.action === "accept") {
      plan.draft = await readDraft(base, action.draftRev, data?.plan);
    } else {
      // El lector de versiones comprueba tanto el plan como la versión inmutable solicitada.
      ensure(await fence(), "stale");
      const source = await reader.reads.version({ planId: base.planId, version: action.restoreVersion });
      ensure(await fence(), "stale");
      if (!source.ok) throw new ClientError(source.reason, source.code);
      ensure(source.value.data, "uncertain");
      dependencies.push({ key: "/plans/" + segment(base.planId) + "/versions/" + action.restoreVersion,
        rev: source.value.rev, data: source.value.data });
    }
    return { current, dependencies, plan };
  }
  if (e.kind === "POST /plans/{planId}/decisions" || e.kind === "POST /plans/{planId}/proposals") {
    const { base } = e.command.data;
    const current = await reader.proposed(base.planId, e.resourceId, fence).catch(error => {
      // El 404 es opaco. La prueba de no aplicación procede de la primera escritura y su consulta.
      if (e.kind !== "POST /plans/{planId}/proposals" || !(error instanceof HttpFailure) ||
          error.planError !== "not_found") throw error;
      ensure(expected === 0 && firstRevision(item), "uncertain");
      return { rev: 0, data: null } as const;
    });
    const pointer = await readPointer();
    const proposal = current.data;
    let draftRev: number;
    if (e.kind === "POST /plans/{planId}/decisions") {
      ensure(expected > 0 && proposal && sameContent(proposal.base, base) &&
        e.command.data.decisions.every(d => proposal.changes.some(c => c.changeId === d.changeId)), "uncertain");
      draftRev = proposal.draftRev;
    } else {
      ensure(expected === 0, "uncertain");
      draftRev = e.command.data.draftRev;
    }
    const ref = pointer?.plan;
    const draft = await readDraft(base, draftRev, ref);
    if (!proposal) await readProfile(draft.profileRev, pointer?.profileRev);
    if (proposal) {
      ensure(proposal.draftRev <= draft.rev, "uncertain");
      if (proposal.draftRev === draft.rev) ensure(proposal.base.version === draft.baseVersion, "uncertain");
      if (ref?.planId === base.planId) ensure(proposal.base.version <= ref.version, "uncertain");
    }
    // La orden congela la referencia del plan, no la revisión del puntero.
    const plan: PlanInputs = { resource: { baseRev: expected, rev: current.rev }, draft,
      changedPlan: changedPlan(base, ref) };
    return { current, dependencies, plan };
  }
  const current = await reader.effective(e, fence);
  return { current, dependencies, plan: null };
}

export function conflictActions(access: Access, port: Transport, reader: Reader, changed: () => Promise<void>,
  adopt: (item: Held, result: Recorded, guard: Access) => Promise<void>, drafts: DraftSubmission
): Pick<PendingActions, "compare" | "resolve" | "replaceDraft"> {
  // La vista recibe una copia sin credenciales. Solo la instancia que se le entregó permite decidir.
  const issued = new WeakMap<ConflictComparison, Comparison>();
  const latest = new Map<string, WeakRef<ConflictComparison>>();
  const busy = new Set<string>();

  function issue(comparison: Comparison) {
    const displayed = structuredClone(comparison.value);
    issued.set(displayed, comparison);
    latest.set(displayed.opId, new WeakRef(displayed));
    return displayed;
  }

  async function inspect(key: OperationKey, valid: () => boolean, decision?: Decision): Promise<ConflictResolution | DraftReplacement> {
    const { opId } = key;
    ensure(!busy.has(opId), "blocked");
    const permission = port.accessRevision();
    const current = () => access.current() && valid() && permission === port.accessRevision() &&
      (!decision || sameContent(decision.displayed, decision.prior.value));
    const guard = { ...access, current };
    ensure(current() && port.readable(), "stale");
    const prior = decision?.prior;
    if (decision) {
      ensure(decision.prior.permission === permission, "stale");
      ensure(port.scope() && decision.prior.value.choices.includes(decision.choice), "blocked");
      // Editar el borrador de método nunca lo retira sin reservar su relevo.
      if (decision.choice === "edit") ensure(methodConflict(decision.prior.held) === !!decision.draft, "blocked");
    }
    busy.add(opId);
    latest.delete(opId);
    try {
      const item = await transaction(guard, "readonly", rows => verifyPending(rows, key, prior?.held));
      const { envelope: e, view } = item;
      await verifyEnvelope(guard, e);
      const fence: Fence = Object.assign(async () => transaction(guard, "readonly", async rows => {
        await verifyPending(rows, key, item);
        return true;
      }), { current });
      const closure = e.kind === "POST /closures";
      const query = (route: "/closures/" | "/operations/") =>
        port.request("op:" + opId, ROOT + route + segment(opId), undefined, fence);
      const code = view.failure?.code;
      const methodDraft = methodConflict(item);
      const proposal = e.kind === "POST /plans/{planId}/proposals" && code === "revision_conflict";
      let collision: Comparison["collision"];
      if (item.conflict?.firstCollision !== undefined) {
        ensure(!item.repeated && code === "operation_conflict" &&
          item.conflict.firstCollision === e.fingerprint && port.scope() === e.command.dedupScope, "uncertain");
        if (closure) {
          // Solo el rechazo de clase permite pasar de la consulta específica a la común.
          const specific = await query("/closures/").catch(error => {
            if (error instanceof HttpFailure && error.status === 409 &&
                error.failure.code === "operation_conflict" && error.conflict) return null;
            throw error;
          });
          ensure(specific === null, "uncertain");
        }
        collision = collisionReceipt(await query("/operations/"), e);
        ensure((!closure || collision.kind !== e.kind) && (!prior || sameContent(prior.collision, collision)), "uncertain");
      } else {
        const proof = lookup(await query(closure ? "/closures/" : "/operations/"), e);
        if (proof.status === "recorded") {
          ensure(!methodDraft && !proposal, "uncertain");
          await adopt(item, proof, guard);
          throw new ClientError("stale");
        }
        ensure((!item.repeated || methodDraft) && proof.status === "absent" && proof.dedupScope === e.command.dedupScope &&
          !proof.current && (!port.scope() || port.scope() === proof.dedupScope), "uncertain");
        ensure(resourceConflict(item), "uncertain");
      }
      const read = closure ? { current: await readClosure(item, port, fence), dependencies: [], plan: null } :
        await readVersion(item, reader, fence);
      const version = read.current;
      const session = "sessionId" in version;
      const deleted = session ? version.state === "voided" : "deleted" in version && !!version.deleted;
      const hint = item.conflict?.currentRev;
      const inputs = code === "revision_conflict" && read.plan;
      if (!inputs) ensure(hint === undefined || (hint >= 0 && version.rev >= hint), "uncertain");
      const opaque = proposal && version.rev === 0;
      if (opaque) ensure(port.scope() === e.command.dedupScope && firstRevision(item), "uncertain");
      const superseded = opaque || (inputs ? planSuperseded(inputs, hint) : closure || version.rev > e.command.baseRev);
      const supersededBase = !version.rev && code === "revision_conflict" && superseded &&
        (e.kind === "POST /plans/{planId}/proposals" || e.kind === "POST /plans/{planId}/versions");
      if (!methodDraft) {
        ensure(!session || version.state !== "incomplete", "uncertain");
        ensure(code !== "resource_deleted" || deleted, "uncertain");
        ensure(collision ? version.rev >= e.command.baseRev : (version.rev > 0 || supersededBase) &&
          (superseded || deleted), "uncertain");
      }
      const choices: ConflictChoice[] = [];
      // Una copia antigua se puede consultar. Que el borrador avance después no prueba el rechazo inicial.
      if (port.scope() && (!methodDraft || (firstRevision(item) && superseded))) {
        choices.push("account");
        if (!e.command.source && (closure || !deleted)) choices.push(closure ? "free" : "edit");
      }
      const value = { opId, rev: key.rev, resourceId: e.resourceId, kind: e.kind,
        baseRev: e.command.baseRev, imported: !!e.command.source, local: e.command.data,
        current: version, choices } as ConflictComparison;
      const comparison = { value, held: item, dependencies: read.dependencies, permission, collision };
      if (prior && e.kind === "POST /plans/{planId}/versions" && e.command.data.action === "restore")
        ensure(sameContent(prior.dependencies, read.dependencies), "uncertain");
      const different = !prior || !sameContent(prior.value, value) ||
        !sameContent(prior.dependencies, read.dependencies);
      let replacement: Held | undefined;
      if (decision?.draft && !different) {
        const draft = decision.draft;
        const pointer = read.dependencies.find(d => d.key === "/plans/current");
        const profile = read.dependencies.find(d => d.key === "/profile");
        ensure(methodDraft && draft.planId === e.resourceId && draft.origin === "method" &&
          profile && draft.profileRev === profile.rev && pointer &&
          (pointer.data === null ? draft.baseVersion === 0 : object(pointer.data) &&
            sameContent(pointer.data.plan, { planId: draft.planId, version: draft.baseVersion })), "stale");
        replacement = await drafts.prepare(guard, draft, version.rev, e.command.dedupScope);
      }
      const result = await transaction(guard, "readwrite", async rows => {
        await verifyPending(rows, key, item);
        if (session) {
          if (prior && "sessionId" in prior.value.current)
            ensure(prior.value.current.sessionId === version.sessionId, "uncertain");
          await verifyWinner(rows, item, version);
        } else {
          const known = await rows.get("floor", resourceKey(e));
          ensure((known?.rev ?? 0) === version.rev && !!known?.deleted === deleted, "stale");
          if (e.kind === "POST /plans/{planId}/versions")
            ensure(sameCalendar(await rows.get("current"), version), "stale");
          if (e.kind === "PUT /profile") ensure(sameContent(await rows.get("profile"), version), "stale");
        }
        for (const dep of read.dependencies) {
          ensure((await rows.get("floor", dep.key))?.rev === dep.rev, "stale");
          if (dep.key === "/profile" && dep.data)
            ensure(sameContent((await rows.get("profile"))?.data, dep.data), "stale");
          if (dep.key === "/plans/current")
            ensure(sameContent((await rows.get("current"))?.data, dep.data), "stale");
        }
        if (different || !decision) return { invalidated: rows.invalidated };
        ensure(port.scope() === e.command.dedupScope && choices.includes(decision.choice), "blocked");
        const active = await release(rows, guard, item, decision.choice);
        if (replacement) {
          const id = replacement.view.opId;
          ensure(id !== opId && !await rows.get("operation", id), "blocked");
          await rows.put("operation", replacement, id);
          await rows.put("inflight", id, resourceKey(e));
        }
        return { invalidated: true, active };
      }).catch(error => {
        // Si el almacén abortó la decisión, el mismo control puede volver a
        // solicitarla. Repetirá las dos lecturas y todas las guardas.
        if (decision && current() && (!(error instanceof ClientError) || error.failure.reason === "unavailable"))
          latest.set(opId, new WeakRef(decision.displayed));
        throw error;
      });
      if (replacement && "active" in result) return { status: "submitted", operation: await drafts.send(replacement, guard) };
      if (result.invalidated) await changed();
      ensure(current(), "stale");
      if ("active" in result) return { status: "resolved", active: result.active ?? null };
      return { status: "changed", comparison: issue(comparison) };
    } finally { busy.delete(opId); }
  }

  return {
    compare: ({ opId, rev }, current) => attempt(access, async () => {
      const result = await inspect({ opId, rev }, current);
      ensure(result.status === "changed", "stale");
      return result.comparison;
    }),
    resolve: (value, choice, current): Task<ConflictResolution> => attempt(access, async () => {
      const prior = issued.get(value);
      ensure(prior && latest.get(prior.value.opId)?.deref() === value && sameContent(value, prior.value), "stale");
      const result = await inspect(prior.value, current, { prior, choice, displayed: value });
      ensure(result.status !== "submitted", "blocked");
      return result;
    }),
    replaceDraft: (value, draft, current) => attempt(access, async () => {
      const prior = issued.get(value);
      ensure(prior && latest.get(prior.value.opId)?.deref() === value && sameContent(value, prior.value), "stale");
      ensure(draft && prior.value.kind === "PUT /plans/{planId}/draft", "blocked");
      const result = await inspect(prior.value, current, { prior, choice: "edit", displayed: value, draft: structuredClone(draft) });
      ensure(result.status !== "resolved", "blocked");
      return result;
    }),
  };
}
