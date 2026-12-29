import { createHash } from "node:crypto";
import type { MethodApiErrorCode, MethodCapabilities } from "../method/contracts.ts";
import { readSessionToken } from "./auth.ts";
import { hashToken } from "./crypto.ts";
import type { SqlExecutor } from "./db.ts";
import { CLIENT_PROTOCOL, HttpError } from "./http.ts";

export function invalid(): never {
  throw new HttpError(400, "Petición del método no válida.", "invalid");
}

export function missing(): never {
  throw new HttpError(404, "Recurso no encontrado.", "not_found");
}

export function conflict(code: MethodApiErrorCode, details?: Record<string, unknown>): never {
  throw new HttpError(409, code === "client_outdated" ? "Actualiza la página" : "Comprueba el estado vigente.", code, details);
}

export function revision(base: number, current: number) {
  if (base !== current) conflict("revision_conflict", { currentRev: current });
}

export function identifier(value: unknown): string {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_:.-]{1,120}$/.test(value) || value === "." || value === "..") invalid();
  return value;
}

// Lectores y escritores comparten el bloqueo de la cuenta. Las dos consultas posteriores ven
// el estado confirmado tras la espera, también con READ COMMITTED en distintas réplicas.
export async function lockAccount(db: SqlExecutor, user: string, write: boolean) {
  const account = await db.query(`SELECT id FROM users WHERE id = $1 AND is_active = TRUE FOR ${write ? "NO KEY UPDATE" : "SHARE"}`, [user]);
  if (!account.length) throw new HttpError(401, "Inicia sesión para continuar.", "unauthenticated");
}

// La carga del cuerpo y la espera del bloqueo pueden haber durado más que la sesión.
export async function lockSession(db: SqlExecutor, user: string, request: Request, now: Date) {
  const token = readSessionToken(request);
  if (!token || !(await db.query(
    `SELECT id FROM user_sessions WHERE user_id = $1 AND token_hash = $2 AND expires_at > $3 FOR SHARE`,
    [user, hashToken(token), now.toISOString()])).length) {
    throw new HttpError(401, "Inicia sesión para continuar.", "unauthenticated");
  }
}

export async function methodAccess(db: SqlExecutor, user: string) {
  const [policy] = await db.query<{ readable: boolean; enabled: boolean }>(
    `SELECT readable, enabled FROM method_policy WHERE singleton FOR SHARE`);
  const [account] = await db.query<{ enabled: boolean; scope: string | null; cut: string }>(
    `SELECT enabled, cut, CASE WHEN receipt_count =
       (SELECT count(*) FROM method_receipts WHERE user_id = $1) THEN dedup_scope END AS scope
     FROM method_accounts WHERE user_id = $1 FOR SHARE`, [user]);
  const dedupScope = account?.scope ?? null;
  const capabilities: Required<MethodCapabilities> = {
    minClient: CLIENT_PROTOCOL, methodReadable: !!policy?.readable,
    methodEnabled: !!(policy?.readable && policy.enabled && account?.enabled && dedupScope),
    dedupScope,
  };
  return { capabilities, activated: !!account, cut: account?.cut ?? null };
}

export type Access = Awaited<ReturnType<typeof methodAccess>>;

export function requireWriter(access: Access) {
  if (!access.capabilities.dedupScope) conflict("dedup_unavailable");
  if (!access.capabilities.methodEnabled) throw new HttpError(403, "Escritura desactivada.", "disabled");
}

export async function guardLegacy(db: SqlExecutor, user: string, action: "replace" | "append" | "read") {
  const access = await methodAccess(db, user);
  // Solo se puede conciliar por semana si el formato antiguo sigue siendo íntegro.
  if (action === "read" && (await db.query(
    `SELECT 1 FROM method_sessions h WHERE h.user_id = $1 AND (h.method_origin OR h.content_rev > 1 OR NOT EXISTS
       (SELECT 1 FROM workout_sessions w WHERE w.user_id = h.user_id AND w.id = h.id AND w.status = h.status)) LIMIT 1`,
    [user])).length) {
    conflict("client_outdated");
  }
  if (!access.activated) return false;
  if (action === "replace") conflict("client_outdated");
  if (action === "append") requireWriter(access);
  return true;
}

export const PAGE_SIZE = 25;

// El cursor no transporta identificadores, filtros ni datos del recurso. La cuenta y la
// generación del conjunto se vuelven a obtener en cada lectura bajo el mismo bloqueo.
export function pagination(cursor: string | null, context: readonly unknown[]) {
  const token = (offset: number) => offset + "." + createHash("sha256").update(JSON.stringify([context, offset])).digest("hex");
  const offset = cursor === null ? 0 : Number(cursor.split(".")[0]);
  if (cursor !== null && (!Number.isSafeInteger(offset) || offset <= 0 || offset > 2147483647 || cursor !== token(offset))) {
    conflict("cursor_stale");
  }
  return {
    offset,
    page<T>(items: T[]) {
      return { items: items.slice(0, PAGE_SIZE), nextCursor: items.length > PAGE_SIZE ? token(offset + PAGE_SIZE) : null };
    },
  };
}
