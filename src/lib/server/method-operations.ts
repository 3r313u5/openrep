import { createHash } from "node:crypto";
import { OPERATION_KINDS } from "../method/contracts.ts";
import type { OperationCommand, OperationKind, OperationReceipt, OperationResult, ReceiptLookup } from "../method/contracts.ts";
import { validateOperationData } from "../method/validation.ts";
import type { SqlExecutor } from "./db.ts";
import { HttpError, MAX_BODY_BYTES } from "./http.ts";
import { conflict, identifier, invalid, requireWriter, revision } from "./method-access.ts";
import type { Access } from "./method-access.ts";
import { resolveMilestone } from "./method-reader.ts";

const tooLarge = () => new HttpError(413, "La petición es demasiado grande.", "too_large");
async function bodyBytes(request: Request) {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get("content-type") ?? "")) invalid();
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) throw tooLarge();
  const stream = request.body?.getReader();
  if (!stream) invalid();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await stream.read();
    if (done) break;
    if ((size += value.byteLength) > MAX_BODY_BYTES) {
      await stream.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, size);
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// Se extrae solo la identidad de operación antes de la consulta. Una clave reutilizada con
// otros bytes sigue siendo conflicto aunque los datos nuevos ya no validen.
export async function readOperation(request: Request) {
  const bytes = await bodyBytes(request);
  let raw: unknown;
  try { raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { invalid(); }
  if (!object(raw)) invalid();
  const opId = identifier(raw.opId);
  const fingerprint = createHash("sha256").update(request.method.toUpperCase() + "\n" + new URL(request.url).pathname + "\n")
    .update(bytes).digest("hex");
  return { opId, fingerprint, raw };
}

const importable: readonly OperationKind[] = ["PUT /plans/{planId}/draft", "POST /closures", "PUT /references/{id}", "PUT /measures/{id}"];
type Validated = { [K in OperationKind]: OperationCommand<K> & { kind: K } }[OperationKind];

function validate(kind: OperationKind, raw: Record<string, unknown>): Validated {
  if (Object.keys(raw).some(k => !["opId", "baseRev", "data", "nonce", "dedupScope", "source"].includes(k)) ||
      !Number.isSafeInteger(raw.baseRev) || Number(raw.baseRev) < 0 ||
      typeof raw.nonce !== "string" || !/^[a-f0-9]{32}$/i.test(raw.nonce) ||
      !validateOperationData(kind, raw.data)) invalid();
  if (typeof raw.dedupScope !== "string" || !raw.dedupScope.length || raw.dedupScope.length > 120) invalid();
  if ("source" in raw) {
    if (!object(raw.source) || Object.keys(raw.source).length !== 2 || !importable.includes(kind)) invalid();
    identifier(raw.source.originId);
    identifier(raw.source.sourceId);
    revision(Number(raw.baseRev), 0);
  }
  return { ...raw, kind } as Validated;
}

async function receipt(db: SqlExecutor, user: string, opId: string) {
  const [record] = await db.query<OperationReceipt>(
    `SELECT op_id AS "opId", kind, resource_id AS "resourceId", applied_rev AS "appliedRev", fingerprint
       FROM method_receipts WHERE user_id = $1 AND op_id = $2`, [user, opId]);
  if (record && (!OPERATION_KINDS.includes(record.kind) || !record.resourceId || record.opId !== opId)) {
    conflict("dedup_unavailable");
  }
  return record;
}

export async function lookup(db: SqlExecutor, user: string, access: Access, opId: string): Promise<ReceiptLookup> {
  const record = await receipt(db, user, opId);
  const { dedupScope, methodEnabled } = access.capabilities;
  if (record) return { opId, dedupScope, status: "recorded", receipt: record, retryAllowed: false };
  if (!dedupScope) return { opId, dedupScope, status: "unknown", receipt: null, retryAllowed: false };
  return { opId, dedupScope, status: "absent", receipt: null, retryAllowed: methodEnabled };
}

export async function applyOperation(
  db: SqlExecutor, user: string, access: Access, kind: OperationKind, input: Awaited<ReturnType<typeof readOperation>>,
  apply: (command: Validated) => Promise<{ resourceId: string; appliedRev: number }>,
): Promise<OperationResult> {
  const { opId, fingerprint, raw } = input;
  const previous = await receipt(db, user, opId);
  if (previous) {
    if (previous.fingerprint !== fingerprint || previous.kind !== kind) conflict("operation_conflict");
    return { outcome: "existing", receipt: previous };
  }
  const command = validate(kind, raw);
  requireWriter(access);
  if (command.dedupScope !== access.capabilities.dedupScope) conflict("dedup_unavailable");
  if (command.kind === "PUT /measures/{id}" && !command.baseRev && command.data.origin === "import" && !command.source) invalid();
  if (command.source) {
    const { originId, sourceId } = command.source;
    const [existing] = await db.query(
      `SELECT s.resource_id, d.data IS NULL AND d.rev IS NOT NULL AS deleted
         FROM method_sources s LEFT JOIN method_documents d ON d.user_id = s.user_id AND d.id = s.resource_id
          AND d.kind = CASE WHEN s.kind = 'PUT /measures/{id}' THEN 'measures' WHEN s.kind = 'PUT /references/{id}' THEN 'references' END
        WHERE s.user_id = $1 AND s.kind = $2 AND s.origin_id = $3 AND s.source_id = $4`, [user, kind, originId, sourceId]);
    if (existing) conflict(existing.deleted ? "resource_deleted" : "import_conflict");
  }

  const { resourceId, appliedRev } = await apply(command);
  if (command.source) {
    await db.query(`INSERT INTO method_sources (user_id, kind, origin_id, source_id, resource_id) VALUES ($1,$2,$3,$4,$5)`,
      [user, kind, command.source.originId, command.source.sourceId, resourceId]);
  }
  await db.query(`INSERT INTO method_receipts (user_id, op_id, kind, resource_id, applied_rev, fingerprint)
    VALUES ($1,$2,$3,$4,$5,$6)`, [user, opId, kind, resourceId, appliedRev, fingerprint]);
  if (kind === "POST /closures") {
    await resolveMilestone(db, user, command.source ? undefined : { sessionId: resourceId, opId });
  }
  await db.query(`UPDATE method_accounts SET receipt_count = receipt_count + 1, cut = cut + 1 WHERE user_id = $1`, [user]);
  return { outcome: "created", receipt: { opId, kind, resourceId, appliedRev, fingerprint } };
}
