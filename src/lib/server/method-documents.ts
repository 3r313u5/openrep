import type { OperationData, ResourceRead } from "../method/contracts.ts";
import { validateOperationData } from "../method/validation.ts";
import type { SqlExecutor } from "./db.ts";
import { conflict, identifier, invalid, missing, pagination, PAGE_SIZE, revision } from "./method-access.ts";

const put = {
  profile: "PUT /profile", interview: "PUT /interview", draft: "PUT /plans/{planId}/draft",
  measures: "PUT /measures/{id}", references: "PUT /references/{id}",
} as const;
type DocumentKind = keyof typeof put;
type DocumentData<K extends DocumentKind> = OperationData[(typeof put)[K]];
type Row = { id: string; data: unknown; rev: number };

function checked<K extends DocumentKind>(kind: K, row: Row): ResourceRead<DocumentData<K>> {
  const { rev, data } = row;
  if (data === null && (kind === "measures" || kind === "references")) return { rev, data, deleted: true };
  if (!validateOperationData(put[kind], data) ||
      ("referenceId" in data && data.referenceId !== row.id) ||
      ("measureId" in data && data.measureId !== row.id) ||
      ("planId" in data && data.planId !== row.id)) throw new Error("Documento inconsistente");
  return { rev, data };
}

export async function readDocument<K extends DocumentKind>(db: SqlExecutor, user: string, kind: K, id: string, allowNew = false):
Promise<ResourceRead<DocumentData<K>>> {
  const [row] = await db.query<Row>(
    `SELECT id, rev, data FROM method_documents WHERE user_id = $1 AND kind = $2 AND id = $3`, [user, kind, id]);
  if (row) return checked(kind, row);
  if (!allowNew && (kind === "measures" || kind === "references")) missing();
  return { rev: 0, data: null };
}

export async function listDocuments(db: SqlExecutor, user: string, kind: "references" | "measures", cut: string | null, cursor: string | null) {
  const { page, offset } = pagination(cursor, [user, kind, cut]);
  const rows = await db.query<Row>(
    `SELECT id, rev, data FROM method_documents WHERE user_id = $1 AND kind = $2 AND data IS NOT NULL
       ORDER BY id LIMIT $3 OFFSET $4`, [user, kind, PAGE_SIZE + 1, offset]);
  return page(rows.map(row => {
    const item = checked(kind, row);
    if (!item.data) throw new Error("Documento no disponible");
    return item.data;
  }));
}

export async function verifyReferences(db: SqlExecutor, user: string, references: readonly string[]) {
  if (!references.length) return;
  const ids = references.map(identifier);
  const stored = await db.query<Row>(
    `SELECT id, rev, data FROM method_documents WHERE user_id = $1 AND kind = 'references' AND id = ANY($2::text[]) AND data IS NOT NULL`,
    [user, ids]);
  if (stored.length !== ids.length) missing();
  stored.forEach(row => checked("references", row));
}

export async function writeDocument<K extends DocumentKind>(db: SqlExecutor, user: string, kind: K, id: string,
  base: number, data: DocumentData<K> | null) {
  const current = await readDocument(db, user, kind, id, true);
  if (current.deleted) conflict("resource_deleted");
  if (data === null && !current.rev) missing();
  revision(base, current.rev);
  if (data && (("referenceId" in data && data.referenceId !== id) || ("measureId" in data && data.measureId !== id) ||
    ("planId" in data && data.planId !== id))) invalid();
  if (data && "answers" in data) {
    const references = data.answers.references;
    if (references && "value" in references && references.value) await verifyReferences(db, user, references.value);
  }
  if (kind === "references" && !data) {
    const interview = await readDocument(db, user, "interview", "self");
    const refs = interview.data?.answers.references;
    if (interview.data && refs && "value" in refs && refs.value?.includes(id)) {
      const answers = { ...interview.data.answers, references: { state: "invalidated" as const, value: refs.value.filter(v => v !== id) } };
      await writeDocument(db, user, "interview", "self", interview.rev, { ...interview.data, answers });
    }
  }
  // SQL NULL es la lápida. No hay un historial paralelo con los valores anteriores.
  const appliedRev = base + 1;
  await db.query(`INSERT INTO method_documents (user_id, kind, id, rev, data) VALUES ($1,$2,$3,$4,$5::jsonb)
     ON CONFLICT (user_id, kind, id) DO UPDATE SET rev = EXCLUDED.rev, data = EXCLUDED.data`,
  [user, kind, id, appliedRev, data === null ? null : JSON.stringify(data)]);
  return { resourceId: id, appliedRev };
}
