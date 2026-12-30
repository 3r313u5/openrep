import type { Measure, PlanDraft, SessionClosure, StrengthReference } from "../method/contracts.ts";
import { effectiveSession } from "../method/history.ts";
import { validateOperationData } from "../method/validation.ts";
import type { account } from "./account.ts";
import { attempt, ClientError, ensure, transaction, type ImportLink, type RowsForOwner } from "./storage.ts";
import type { Intent, Source } from "./transport.ts";
import type { Access, ImportCategory, MethodImports, MethodPreview, Result } from "./types.ts";

type Account = ReturnType<typeof account>;
type Candidate = { category: ImportCategory; id: string; rev: number };
type Payload =
  | { category: "plans"; data: PlanDraft }
  | { category: "closures"; data: SessionClosure }
  | { category: "references"; data: StrengthReference }
  | { category: "measures"; data: Measure };
const key = (entry: Candidate) => JSON.stringify([entry.category, entry.id]);

function value<T>(result: Result<T>): T {
  if (!result.ok) throw Object.assign(new ClientError(result.reason), { failure: result });
  return result.value;
}

/** Un origen de solo lectura y una revisión concreta. No transformar una cita en sesión libre. */
async function payload(local: RowsForOwner, { category, id, rev }: Candidate): Promise<Payload | null> {
  if (category === "plans") {
    const current = await local.get("current");
    if (current?.rev !== rev || !current.data || current.data.plan.planId !== id) return null;
    const { plan, parentVersion, acceptedAt, ...content } = current.data;
    if (parentVersion >= plan.version || !acceptedAt || content.origin !== "manual" || content.profileRev !== null) return null;
    const data = { ...content, planId: id, baseVersion: 0 };
    return validateOperationData("PUT /plans/{planId}/draft", data) ? { category, data } : null;
  }
  if (category === "closures") {
    const facts = await local.get("facts", id);
    const hold = await local.get("session", id);
    if (!facts || hold?.phase !== "completed" || hold.sessionId !== id || facts.sessionId !== id ||
      facts.rev !== rev || facts.rev !== 1 || facts.provenance !== "method" || facts.corrections?.length) return null;
    const read = effectiveSession(facts);
    const data = facts.closure;
    return read.state === "completed" && data && data.start.origin.kind === "free" &&
      data.start.occurrenceId === null && validateOperationData("POST /closures", data) ? { category, data } : null;
  }
  if (category === "references") {
    const entry = await local.get("reference", id);
    return entry?.rev === rev && entry.data?.referenceId === id && validateOperationData("PUT /references/{id}", entry.data)
      ? { category, data: entry.data } : null;
  }
  const entry = await local.get("measure", id);
  return entry?.rev === rev && entry.data?.measureId === id && validateOperationData("PUT /measures/{id}", entry.data)
    ? { category, data: entry.data } : null;
}

function intent(item: Payload, id: string, source: Source): Intent {
  const base = { baseRev: 0, id, source };
  switch (item.category) {
    case "plans": return { ...base, kind: "PUT /plans/{planId}/draft", data: { ...item.data, planId: id } };
    case "closures": return { ...base, kind: "POST /closures", data: item.data };
    case "references": return { ...base, kind: "PUT /references/{id}", data: { ...item.data, referenceId: id } };
    case "measures": return { ...base, kind: "PUT /measures/{id}", data: { ...item.data, measureId: id, origin: "import" } };
  }
}

async function live(remote: Account, category: ImportCategory, id: string) {
  const r = remote.records;
  if (category === "closures") {
    const result = value(await r.session(id));
    ensure(result.state !== "incomplete", "uncertain");
    return result.state === "completed";
  }
  const result = category === "plans" ? value(await r.draft(id)) :
    category === "references" ? value(await r.reference(id)) : value(await r.measure(id));
  ensure(result.rev > 0, "uncertain");
  return !result.deleted;
}

export function methodImports(access: Access, remote: Account): MethodImports {
  // La vista recibe solo cantidades. Una vista previa no atraviesa una generación de acceso.
  const selections = new WeakMap<MethodPreview, Candidate[]>();
  return {
    eligibleLegacy: ids => attempt(access, () => transaction(access, "readonly", async rows => {
      const local = rows.importSource();
      const eligible: string[] = [];
      for (const id of ids) {
        const facts = await local.get("facts", id);
        if (!facts || (facts.provenance === "legacy" && facts.rev === 1 &&
          effectiveSession(facts).state === "completed")) eligible.push(id);
      }
      return eligible;
    })),
    preview: () => attempt(access, () => transaction(access, "readonly", async rows => {
      ensure(remote.port.scope(), "blocked");
      const local = rows.importSource();
      const available: Candidate[] = [];
      const preview: MethodPreview = { counts: { plans: 0, closures: 0, references: 0, measures: 0 }, excluded: 0 };
      async function consider(category: ImportCategory, id: string, rev: number) {
        const entry = { category, id, rev };
        const link = await local.get("importLink", key(entry));
        if (link && (link.to !== access.owner || link.retained)) return;
        if ((link && link.sourceRev !== rev) || !await payload(local, entry)) { preview.excluded++; return; }
        available.push(entry);
        preview.counts[category]++;
      }
      const plan = await local.get("current");
      if (plan?.data) await consider("plans", plan.data.plan.planId, plan.rev);
      for (const f of await local.all("facts")) if (f.provenance === "method" && !f.voided)
        await consider("closures", f.sessionId, f.rev);
      for (const r of await local.all("reference")) if (r.data) await consider("references", r.data.referenceId, r.rev);
      for (const m of await local.all("measure")) if (m.data) await consider("measures", m.data.measureId, m.rev);
      selections.set(preview, available);
      return preview;
    })),
    confirm: (preview, selected, current = () => true) => attempt(access, async () => {
      const entries = selections.get(preview)?.filter(e => selected.includes(e.category));
      ensure(entries?.length);
      selections.delete(preview);
      const scope = remote.port.scope();
      const guard = () => {
        ensure(access.current() && current(), "stale");
        ensure(scope && scope === remote.port.scope(), "blocked");
      };
      const verify = async (local: RowsForOwner, entry: Candidate) => {
        guard();
        const link = await local.get("importLink", key(entry));
        ensure(!link || (!link.retained && link.to === access.owner && link.sourceRev === entry.rev), "conflict", "revision_conflict");
        const data = await payload(local, entry);
        ensure(data, "conflict", "revision_conflict");
        return { link, data };
      };
      // Reservar toda la selección antes del primer envío. Nunca duplicar los valores en el índice.
      const originId = await transaction(access, "readwrite", async rows => {
        const local = rows.importSource();
        const originId = await local.get("originId") ?? crypto.randomUUID();
        await local.put("originId", originId);
        for (const entry of entries) {
          const { link } = await verify(local, entry);
          if (!link) await local.put("importLink", {
            to: access.owner, sourceId: crypto.randomUUID(), sourceRev: entry.rev,
            targetId: entry.category === "closures" ? entry.id : crypto.randomUUID(),
          }, key(entry));
        }
        guard();
        return originId;
      });
      const result = { confirmed: 0, existing: 0, inactive: 0, pending: entries.length };
      for (const entry of entries) {
        const { link, data, pending } = await transaction(access, "readonly", async rows => {
          const { link, data } = await verify(rows.importSource(), entry);
          ensure(link, "blocked");
          return { link, data, pending: link.opId ? await rows.get("operation", link.opId) : undefined };
        });
        guard();
        if (link.opId) {
          // Un acuse perdido solo habilita consultar. El reintento exige otro gesto y un absent completo.
          if (pending && value(await remote.operations.check(pending.view)).state !== "confirmed") break;
        } else {
          const reserve = async (rows: RowsForOwner, item: { view: { opId: string } }) => {
            const local = rows.importSource();
            const check = await verify(local, entry);
            ensure(check.link?.sourceId === link.sourceId && !check.link.opId &&
              await local.get("originId") === originId, "conflict", "operation_conflict");
            const claimed: ImportLink = { ...link, opId: item.view.opId };
            await local.put("importLink", claimed, key(entry));
            guard();
          };
          const command = intent(data, link.targetId, { originId, sourceId: link.sourceId });
          const outcome = value(await remote.run(() => remote.submit(command, undefined, reserve)));
          if (outcome.state !== "confirmed") break;
        }
        guard();
        if (!await live(remote, entry.category, link.targetId)) result.inactive++;
        else if (link.opId) result.existing++;
        else result.confirmed++;
        result.pending--;
      }
      guard();
      return result;
    }),
  };
}
