import type { AnyOperationEnvelope } from "../method/contracts.ts";
import { ensure, type RowsForOwner, type SavedOperation } from "./storage.ts";
import type { OperationKey } from "./types.ts";

export type Held = SavedOperation & { envelope: AnyOperationEnvelope };

/** Tanto el acuse como la decisión local pertenecen a los bytes exactos de una única orden. */
export async function match(rows: RowsForOwner, key: OperationKey, expected?: AnyOperationEnvelope): Promise<Held> {
  const item = await rows.get("operation", key.opId);
  ensure(item?.envelope && item.view.rev === key.rev && item.envelope.command.opId === key.opId &&
    item.view.opId === key.opId && item.view.kind === item.envelope.kind &&
    item.view.resourceId === item.envelope.resourceId, "stale");
  const saved = item.envelope;
  if (expected) ensure(saved.owner === expected.owner && saved.accessGeneration === expected.accessGeneration &&
    saved.contractVersion === expected.contractVersion && saved.fingerprint === expected.fingerprint &&
    saved.kind === expected.kind && saved.resourceId === expected.resourceId && saved.verb === expected.verb &&
    saved.path === expected.path && saved.body === expected.body && JSON.stringify(saved.command) === saved.body &&
    (saved.kind !== "POST /closures" || JSON.stringify(item.view.frozen) === JSON.stringify(saved.command.data)), "stale");
  return { ...item, envelope: saved };
}
