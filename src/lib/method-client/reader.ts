import type {
  AnyOperationEnvelope, CurrentPlanRead, Measure, PlanProposal, PlanVersion, ResourceRead, SessionRead,
  StrengthReference,
} from "../method/contracts.ts";
import { PROPOSAL_DECISIONS } from "../method/contracts.ts";
import { validateOperationData, validateSessionRead, validInstant } from "../method/validation.ts";
import { weekFromInput } from "../training-model.ts";
import { observedDocument, observeSession, sameContent } from "./observed.ts";
import { requireCalendar, sameCalendar, withReservations } from "./schedule.ts";
import { attempt, ensure, transaction, type RowsForOwner } from "./storage.ts";
import { natural, object, resourceKey, ROOT, segment, sessionKey, word, type Fence, type Transport } from "./transport.ts";
import type { Access, CurrentPlan, Habit, HistoryQuery, MethodRecords, Page, Period } from "./types.ts";

function planVersion(x: unknown): x is PlanVersion {
  if (!object(x)) return false;
  const { plan, parentVersion, acceptedAt, ...content } = x;
  return object(plan) && word(plan.planId) && natural(plan.version) && plan.version > 0 &&
    natural(parentVersion) && parentVersion < plan.version && validInstant(acceptedAt) &&
    validateOperationData("PUT /plans/{planId}/draft", { ...content, planId: plan.planId, baseVersion: parentVersion });
}

function proposal(x: unknown): x is PlanProposal {
  if (!object(x) || !Array.isArray(x.changes)) return false;
  return x.changes.every(c => object(c) && PROPOSAL_DECISIONS.some(d => d === c.decision)) &&
    validateOperationData("POST /plans/{planId}/proposals", {
      ...x, changes: x.changes.map(c => ({ ...c, decision: "pending" })),
    });
}

type Guard<T> = (value: unknown) => value is T;
const validProfile = (x: unknown) => validateOperationData("PUT /profile", x);
const validInterview = (x: unknown) => validateOperationData("PUT /interview", x);
const validMeasure = (x: unknown) => validateOperationData("PUT /measures/{id}", x);
const validReference = (x: unknown) => validateOperationData("PUT /references/{id}", x);
const validDate = (x: unknown): x is string => word(x) && !!weekFromInput(x);
function queryString(query: HistoryQuery) {
  const fields = new URLSearchParams();
  if (query.from !== undefined) { ensure(validDate(query.from)); fields.set("from", query.from); }
  if (query.to !== undefined) { ensure(validDate(query.to)); fields.set("to", query.to); }
  ensure(!query.from || !query.to || query.from <= query.to);
  if (query.variantId !== undefined) { segment(query.variantId); fields.set("variantId", query.variantId); }
  if (query.cursor !== undefined) { ensure(word(query.cursor)); fields.set("cursor", query.cursor); }
  return fields.size ? "?" + fields : "";
}

type Reads = Pick<MethodRecords, "profile" | "interview" | "currentPlan" | "draft" | "version" | "proposal" |
  "history" | "session" | "habit" | "references" | "reference" | "measures" | "measure">;

async function effectiveRow(rows: RowsForOwner, entry: SessionRead, continuation = false, corroboration?: SessionRead) {
  const result = await observeSession(rows, entry, continuation, corroboration);
  if (!result) return null;
  return result === "disputed"
    ? { sessionId: entry.sessionId, rev: entry.rev, state: "incomplete", data: null } as const : entry;
}

export function createReader(access: Access, port: Transport, changed: () => Promise<void>) {
  const cursors = new Map<string, { filter: string; cut: number; seen: Set<string> }>();
  const latest = new Map<string, number>();
  const read = <T>(run: (r: RowsForOwner) => Promise<T>) => transaction(access, "readonly", run);

  /** Captura el recurso al salir y lo vuelve a contrastar antes de afectar al acceso o al estado. */
  async function get<T>(key: string, url: string, parse: (body: Record<string, unknown>, r: RowsForOwner) => Promise<T>,
    fence?: Fence, collection = false, corroborate?: (data: Record<string, unknown>, valid: Fence) => Promise<void>) {
    const n = (latest.get(key) ?? 0) + 1;
    latest.set(key, n);
    const stamp = async (rows: RowsForOwner) => {
      if (collection) return await rows.get("counter", "cut") ?? 0;
      const minimum = await rows.get("floor", key);
      const revision = minimum?.rev ?? 0;
      if (key.startsWith("/sessions/")) {
        const pointer = await rows.get("pointer", decodeURIComponent(key.slice("/sessions/".length)));
        return revision + ":" + pointer?.state + ":" + (pointer?.sequence ?? 0);
      }
      if (minimum?.deleted) return revision + ":deleted";
      return key === "/plans/current" ? revision + ":" + (await rows.get("counter", "agenda") ?? 0) : revision;
    };
    const start = await read(stamp);
    // Solo un GET de agenda idéntico al ya observado puede sobrevivir a su publicación
    // en otra pestaña. Antes de enviar y en respuestas de error sigue rigiendo el corte inicial.
    const matches = async (rows: RowsForOwner, body?: unknown) => {
      if (await stamp(rows) === start) return true;
      if (key !== "/plans/current" || body === undefined) return false;
      const observed = await rows.get("counter", "observedAgenda");
      return observed !== undefined && observed === await rows.get("counter", "agenda") &&
        sameCalendar(await rows.get("current"), body);
    };
    const valid = async (_phase?: string, body?: unknown) =>
      latest.get(key) === n && (!fence || await fence()) && read(rows => matches(rows, body));
    ensure(latest.get(key) === n, "stale");
    const data = await port.request("read:" + key, ROOT + url, undefined, valid);
    if (corroborate) await corroborate(data, valid);
    ensure(await valid("verify", data), "stale");
    const scoped = fence?.current ? { ...access, current: fence.current } : access;
    const observed = await transaction(scoped, "readwrite", async rows => {
      ensure(latest.get(key) === n && await matches(rows, data), "stale");
      const result = await parse(data, rows);
      ensure(latest.get(key) === n, "stale");
      return { result, invalidated: rows.invalidated };
    });
    if (observed.invalidated) {
      const published = changed();
      // Al comprobar una copia anterior se vincula el aviso a la revisión ya publicada.
      if (!fence && key.startsWith("/sessions/")) await published;
    }
    return observed.result;
  }

  function document<T>(key: string, accepts: Guard<T>, fence?: Fence): Promise<ResourceRead<T>> {
    return get(key, key, async (body, rows) => {
      const { rev, data } = body;
      const deletable = key.startsWith("/measures/") || key.startsWith("/references/");
      ensure(natural(rev), "blocked");
      if (data === null) {
        if (body.deleted === true) {
          ensure(deletable && rev > 0, "blocked");
          await observedDocument(rows, key, rev, true);
          return { rev, data: null, deleted: true };
        }
        ensure(rev === 0 && !deletable && !body.deleted &&
          (key === "/profile" || key === "/interview" || key.endsWith("/draft")), "blocked");
        await observedDocument(rows, key, rev, false);
        return { rev, data: null };
      }
      ensure(rev > 0 && !body.deleted && accepts(data), "blocked");
      await observedDocument(rows, key, rev, false);
      if (key === "/profile" && validProfile(data) && (await rows.get("profile"))?.rev !== rev)
        await rows.put("profile", { rev, data });
      return { rev, data };
    }, fence);
  }
  async function current(fence?: Fence): Promise<CurrentPlan> {
    return get("/plans/current", "/plans/current", async (body, rows) => {
      requireCalendar(body);
      const doc: CurrentPlanRead = body;
      const previous = await rows.get("current");
      await observedDocument(rows, "/plans/current", doc.rev, false);
      if (previous?.data && previous.rev === doc.rev) {
        ensure(doc.data && sameContent(previous.data, doc.data) &&
          previous.agenda.anchorDate === doc.agenda.anchorDate && previous.occurrences.every(o =>
            doc.occurrences.some(n => n.occurrenceId === o.occurrenceId && n.dayId === o.dayId)), "stale");
      }
      for (const entry of doc.agenda?.states ?? []) {
        const { occurrenceId, status } = entry;
        const seen = await rows.get("consumed", occurrenceId);
        ensure(!seen || (status !== "available" && (seen !== "voided" || status === "voided")), "stale");
        if (seen === "disputed" && status !== "voided") {
          entry.status = "incomplete";
          continue;
        }
        if (status !== "available" && status !== seen) await rows.put("consumed", status, occurrenceId);
      }
      const projected = await withReservations(rows, doc);
      // El orden de states no es información. Una relectura idéntica no se invalida a sí misma.
      if (previous && (previous.rev !== doc.rev || previous.agenda?.states.some(s =>
        !doc.agenda?.states.some(n => s.occurrenceId === n.occurrenceId && n.status === s.status)) ||
        previous.occurrences.some(o => !doc.occurrences.some(n => o.occurrenceId === n.occurrenceId && o.date === n.date)))) {
        await rows.invalidateAgenda();
        await rows.put("counter", (await rows.get("counter", "agenda"))!, "observedAgenda");
        await rows.put("current", doc);
      } else if (!previous) await rows.put("current", doc);
      return projected;
    }, fence);
  }
  const session = async (id: string, fence?: Fence, recover = false) => {
    let row: SessionRead | undefined;
    // Lectura privada de este gesto. No consume ni cambia los cursores de la vista.
    const corroborate = async (data: unknown, valid: Fence) => {
      ensure(validateSessionRead(data) && data.sessionId === id, "blocked");
      if (data.state !== "completed") return;
      const pointer = await read(r => r.get("pointer", id));
      if (!pointer?.disputed || pointer.rev !== data.rev) return;
      const date = data.data.closure.start.habitDate;
      const visited = new Set<string>();
      const seen = new Set<string>();
      let cursor: string | undefined;
      do {
        const { items, nextCursor } = await port.request("recover:" + sessionKey(id),
          ROOT + "/history" + queryString({ from: date, to: date, cursor }), undefined, valid);
        ensure(Array.isArray(items) && items.every(validateSessionRead) && (nextCursor === null || word(nextCursor)), "blocked");
        ensure(!nextCursor || !visited.has(nextCursor), "conflict", "cursor_stale");
        for (const entry of items) {
          ensure(!seen.has(entry.sessionId) && (!entry.data || entry.data.closure.start.habitDate === date),
            "conflict", "cursor_stale");
          seen.add(entry.sessionId);
          if (entry.sessionId === id) row = entry;
        }
        if (row || !nextCursor || !items.length) return;
        // Aun con cursores siempre distintos, acotar la búsqueda de un solo día.
        visited.add(nextCursor);
        ensure(visited.size < 50, "conflict", "cursor_stale");
        cursor = nextCursor;
      } while (cursor);
    };
    return get(sessionKey(id), "/history?sessionId=" + segment(id), async (data, rows) => {
      ensure(validateSessionRead(data) && data.sessionId === id, "blocked");
      const latest = row && (row.rev > data.rev || (row.rev === data.rev && row.state === "voided")) ? row : data;
      const result = await effectiveRow(rows, latest, false, row);
      ensure(result, "stale");
      return result;
    }, fence, false, recover ? corroborate : undefined);
  };
  function habit(period: Period = {}, fence?: Fence): Promise<Habit> {
    const route = "/habit" + queryString({ from: period.from, to: period.to });
    return get(route, route, async ({ dates, count, rirInvitationOpId }) => {
      ensure(Array.isArray(dates) && dates.every(validDate) && new Set(dates).size === dates.length &&
        count === dates.length && (rirInvitationOpId === null || word(rirInvitationOpId)), "blocked");
      return { dates, count, rirInvitationOpId };
    }, fence, true);
  }

  async function page<T extends StrengthReference | Measure | SessionRead>(
    route: string, query: HistoryQuery, accepts: Guard<T>, id: (item: T) => string,
  ): Promise<Page<T>> {
    const filter = route + queryString({ ...query, cursor: undefined });
    const previous = query.cursor ? cursors.get(query.cursor) : undefined;
    if (query.cursor) ensure(previous?.filter === filter &&
      previous.cut === await read(async r => await r.get("counter", "cut") ?? 0), "conflict", "cursor_stale");
    const seen = new Set(previous?.seen);
    const result = await get(route, route + queryString(query), async ({ items, nextCursor }, r) => {
      ensure(Array.isArray(items) && items.every(accepts) && (nextCursor === null || word(nextCursor)) &&
        nextCursor !== query.cursor, "blocked");
      if (previous) ensure(previous.cut === (await r.get("counter", "cut") ?? 0), "conflict", "cursor_stale");
      for (const [index, item] of items.entries()) {
        const key = id(item);
        ensure(!seen.has(key), "conflict", "cursor_stale");
        seen.add(key);
        if (validateSessionRead(item)) {
          const effective = await effectiveRow(r, item, !!previous);
          ensure(effective, "conflict", "cursor_stale");
          if (effective !== item) items[index] = effective as T;
        } else {
          ensure(!(await r.get("floor", route + "/" + segment(key)))?.deleted, "conflict", "cursor_stale");
        }
      }
      return { items, nextCursor, cut: await r.get("counter", "cut") ?? 0 };
    }, undefined, true);
    if (!query.cursor) for (const [k, v] of cursors) if (v.filter === filter) cursors.delete(k);
    if (result.nextCursor) cursors.set(result.nextCursor, { filter, seen, cut: result.cut });
    return { items: result.items, nextCursor: result.nextCursor };
  }

  const draft = (id: string, fence?: Fence) => document("/plans/" + segment(id) + "/draft",
    (x): x is OperationDataDraft => validateOperationData("PUT /plans/{planId}/draft", x) && x.planId === id, fence);
  const proposed = (planId: string, id: string, fence?: Fence) =>
    document("/plans/" + segment(planId) + "/proposals/" + segment(id),
      (x): x is PlanProposal => proposal(x) && x.proposalId === id && x.base.planId === planId, fence);
  const measure = (id: string, fence?: Fence) => document("/measures/" + segment(id),
    (x): x is Measure => validMeasure(x) && x.measureId === id, fence);
  const reference = (id: string, fence?: Fence) => document("/references/" + segment(id),
    (x): x is StrengthReference => validReference(x) && x.referenceId === id, fence);
  const reads: Reads = {
    profile: () => attempt(access, () => document("/profile", validProfile)),
    interview: () => attempt(access, () => document("/interview", validInterview)),
    currentPlan: () => attempt(access, () => current()),
    version: ref => attempt(access, () => {
      ensure(natural(ref.version) && ref.version > 0);
      return document("/plans/" + segment(ref.planId) + "/versions/" + ref.version, (x): x is PlanVersion =>
        planVersion(x) && x.plan.planId === ref.planId && x.plan.version === ref.version);
    }),
    draft: id => attempt(access, () => draft(id)),
    proposal: (planId, id) => attempt(access, () => proposed(planId, id)),
    session: (id, options) => attempt(access, () => session(id, undefined, options?.recover)),
    history: (query = {}) => attempt(access, () => page("/history", query, validateSessionRead, s => s.sessionId)),
    habit: period => attempt(access, () => habit(period)),
    references: cursor => attempt(access, () => page("/references", { cursor }, validReference, r => r.referenceId)),
    reference: id => attempt(access, () => reference(id)),
    measures: cursor => attempt(access, () => page("/measures", { cursor }, validMeasure, m => m.measureId)),
    measure: id => attempt(access, () => measure(id)),
  };

  async function effective(e: AnyOperationEnvelope, fence: Fence): Promise<ResourceRead<unknown> | SessionRead> {
    const id = e.resourceId;
    switch (e.kind) {
      case "PUT /profile": return document(resourceKey(e), validProfile, fence);
      case "PUT /interview": return document(resourceKey(e), validInterview, fence);
      case "PUT /plans/{planId}/draft": return draft(id, fence);
      case "POST /plans/{planId}/versions": return current(fence);
      case "POST /plans/{planId}/proposals":
      case "POST /plans/{planId}/decisions": {
        const point = await proposed(e.command.data.base.planId, id, fence);
        if (e.kind === "POST /plans/{planId}/decisions") await current(fence);
        return point;
      }
      case "POST /closures":
      case "POST /sessions/{sessionId}/corrections":
      case "POST /sessions/{sessionId}/void": return session(id, fence);
      case "PUT /references/{id}":
      case "DELETE /references/{id}": return reference(id, fence);
      case "PUT /measures/{id}":
      case "DELETE /measures/{id}": return measure(id, fence);
    }
  }
  return { reads, effective, current, draft, proposed, habit,
    profile: (fence: Fence) => document("/profile", validProfile, fence),
    interview: (fence: Fence) => document("/interview", validInterview, fence) };
}
type OperationDataDraft = import("../method/contracts.ts").PlanDraft;
export type Reader = ReturnType<typeof createReader>;
