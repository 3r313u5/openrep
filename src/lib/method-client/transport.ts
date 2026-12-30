import {
  METHOD_API_ERROR_CODES, METHOD_CONTRACT_VERSION, OPERATION_KINDS, SESSION_STATES,
} from "../method/contracts.ts";
import type {
  AnyOperationEnvelope, MethodApiErrorCode, MethodCapabilities, OperationCommand, OperationData,
  OperationKind, OperationReceipt, ReceiptLookup, SessionPointer,
} from "../method/contracts.ts";
import { validateOperationData } from "../method/validation.ts";
import { ClientError, ensure } from "./storage.ts";
import type { Access, Failure } from "./types.ts";

export const ROOT = "/api/v2";
export const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
export const natural = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
export const word = (x: unknown): x is string => typeof x === "string" && x.trim().length > 0;
export function segment(id: string) {
  ensure(word(id) && id !== "." && id !== ".." && !/[\s/\\?#]/.test(id));
  return encodeURIComponent(id);
}
export const sessionKey = (id: string) => "/sessions/" + segment(id);

export type Source = NonNullable<OperationCommand["source"]>;
export type Intent = {
  [K in OperationKind]: { kind: K; id: string; baseRev: number; data: OperationData[K]; source?: Source }
}[OperationKind];

function address(intent: Intent) {
  const { kind, id } = intent;
  const [verb, template] = kind.split(" ");
  let planId = id;
  switch (intent.kind) {
    case "PUT /profile":
    case "PUT /interview": ensure(id === "self"); break;
    case "PUT /plans/{planId}/draft": ensure(id === intent.data.planId); break;
    case "POST /plans/{planId}/proposals":
    case "POST /plans/{planId}/decisions":
      ensure(id === intent.data.proposalId);
      planId = intent.data.base.planId;
      break;
    case "POST /closures": ensure(id === intent.data.start.sessionId); break;
    case "POST /sessions/{sessionId}/corrections": ensure(id === intent.data.sessionId); break;
    case "PUT /references/{id}": ensure(id === intent.data.referenceId); break;
    case "PUT /measures/{id}": ensure(id === intent.data.measureId); break;
  }
  const route = template.replace("{planId}", segment(planId)).replace("{sessionId}", segment(id)).replace("{id}", segment(id));
  return { verb, path: ROOT + route };
}

export function resourceKey(e: AnyOperationEnvelope) {
  switch (e.kind) {
    case "POST /closures":
    case "POST /sessions/{sessionId}/corrections":
    case "POST /sessions/{sessionId}/void": return sessionKey(e.resourceId);
    case "POST /plans/{planId}/versions": return "/plans/current";
    case "POST /plans/{planId}/decisions":
    case "POST /plans/{planId}/proposals":
      return "/plans/" + segment(e.command.data.base.planId) + "/proposals/" + segment(e.resourceId);
    default: return e.path.slice(ROOT.length);
  }
}

function hex(bytes: Uint8Array) {
  return Array.from(bytes, x => x.toString(16).padStart(2, "0")).join("");
}
async function fingerprint(verb: string, path: string, body: string) {
  const bytes = new TextEncoder().encode([verb, path, body].join("\n"));
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

export async function makeEnvelope(access: Access, input: Intent, scope: string): Promise<AnyOperationEnvelope> {
  const intent = structuredClone(input);
  const { kind, id, data, baseRev, source } = intent;
  ensure(access.current() && access.owner !== "local", "unauthorized");
  ensure(natural(baseRev) && word(scope) && validateOperationData(kind, data));
  if (kind === "POST /closures" || kind === "POST /plans/{planId}/proposals") ensure(baseRev === 0);
  if (source) ensure(baseRev === 0 && word(source.originId) && word(source.sourceId) &&
    ["PUT /plans/{planId}/draft", "POST /closures", "PUT /references/{id}", "PUT /measures/{id}"].includes(kind));
  const command: OperationCommand = {
    opId: crypto.randomUUID(), baseRev, dedupScope: scope, nonce: hex(crypto.getRandomValues(new Uint8Array(16))),
    data, ...(source ? { source: { originId: source.originId, sourceId: source.sourceId } } : {}),
  };
  const { verb, path } = address(intent);
  const body = JSON.stringify(command);
  const hash = await fingerprint(verb, path, body);
  ensure(access.current(), "stale");
  // El discriminante y data vienen juntos en Intent. La ruta procede del mismo discriminante.
  return { owner: access.owner, accessGeneration: access.generation, contractVersion: METHOD_CONTRACT_VERSION,
    kind, verb, path, body, fingerprint: hash, resourceId: id, command } as AnyOperationEnvelope;
}

export async function verifyEnvelope(access: Access, e: AnyOperationEnvelope) {
  ensure(e.owner === access.owner && e.contractVersion === METHOD_CONTRACT_VERSION &&
    OPERATION_KINDS.includes(e.kind) && JSON.stringify(e.command) === e.body &&
    validateOperationData(e.kind, e.command.data) && natural(e.command.baseRev) && word(e.command.opId) &&
    word(e.command.dedupScope) && /^[a-f0-9]{32}$/.test(e.command.nonce), "blocked");
  const route = address({ kind: e.kind, id: e.resourceId, data: e.command.data, baseRev: e.command.baseRev } as Intent);
  ensure(e.verb === route.verb && e.path === route.path &&
    e.fingerprint === await fingerprint(e.verb, e.path, e.body), "blocked");
  ensure(access.current(), "stale");
}

export function receipt(value: unknown, e: AnyOperationEnvelope): OperationReceipt {
  ensure(object(value) && Object.keys(value).length === 5 && value.opId === e.command.opId &&
    value.kind === e.kind && value.resourceId === e.resourceId && value.fingerprint === e.fingerprint &&
    natural(value.appliedRev) && value.appliedRev > e.command.baseRev &&
    (e.kind !== "POST /closures" || value.appliedRev === 1),
  "conflict", "operation_conflict");
  return { opId: e.command.opId, kind: e.kind, resourceId: e.resourceId,
    appliedRev: value.appliedRev, fingerprint: e.fingerprint };
}

/** Acredita que la clave ya pertenece a otra orden. Nunca se adopta como acuse de la nuestra. */
export function collisionReceipt(value: unknown, e: AnyOperationEnvelope): OperationReceipt {
  ensure(object(value) && Object.keys(value).length === 5 && value.opId === e.command.opId &&
    value.status === "recorded" && value.retryAllowed === false && value.dedupScope === e.command.dedupScope &&
    object(value.receipt), "uncertain");
  const other = value.receipt;
  const kind = OPERATION_KINDS.find(k => k === other.kind);
  ensure(kind && Object.keys(other).length === 5 && other.opId === e.command.opId &&
    word(other.fingerprint) && /^[a-f0-9]{64}$/.test(other.fingerprint) && other.fingerprint !== e.fingerprint &&
    natural(other.appliedRev) && other.appliedRev > 0 && word(other.resourceId), "uncertain");
  segment(other.resourceId);
  if (kind === "PUT /profile" || kind === "PUT /interview") ensure(other.resourceId === "self", "uncertain");
  if (kind === "POST /closures" || kind === "POST /plans/{planId}/proposals")
    ensure(other.appliedRev === 1, "uncertain");
  return { opId: e.command.opId, kind, resourceId: other.resourceId,
    appliedRev: other.appliedRev, fingerprint: other.fingerprint };
}

export function lookup(value: unknown, e: AnyOperationEnvelope): ReceiptLookup {
  ensure(object(value) && Object.keys(value).length === (e.kind === "POST /closures" ? 6 : 5) &&
    value.opId === e.command.opId && (value.dedupScope === null || word(value.dedupScope)),
    "uncertain");
  let current: SessionPointer | null | undefined;
  if (e.kind === "POST /closures") {
    const p = value.current;
    if (p === null) current = null;
    else {
      ensure(object(p) && Object.keys(p).length === 3 && p.sessionId === e.resourceId && natural(p.rev) && p.rev > 0 &&
        SESSION_STATES.some(s => s === p.state), "uncertain");
      current = { sessionId: e.resourceId, rev: p.rev, state: p.state as SessionPointer["state"] };
    }
  } else ensure(!Object.hasOwn(value, "current"), "uncertain");
  const base = { opId: e.command.opId, dedupScope: value.dedupScope, current };
  if (value.status === "recorded") {
    ensure(value.retryAllowed === false, "uncertain");
    return { ...base, status: "recorded", receipt: receipt(value.receipt, e), retryAllowed: false };
  }
  ensure(value.receipt === null, "uncertain");
  if (value.status === "absent" && typeof value.retryAllowed === "boolean") {
    return { ...base, status: "absent", receipt: null, retryAllowed: value.retryAllowed };
  }
  ensure(value.status === "unknown" && value.retryAllowed === false, "uncertain");
  return { ...base, status: "unknown", receipt: null, retryAllowed: false };
}

export type Fence = (() => Promise<boolean>) & { current?: () => boolean };
export class HttpFailure extends ClientError {
  readonly status: number;
  /** Respuestas completas reconocidas en el transporte, sin ampliar los códigos públicos. */
  planError?: "not_found" | "revision_conflict";
  conflict?: { sessionId?: string; currentRev?: number };
  constructor(status: number, reason: Failure["reason"], code?: MethodApiErrorCode, retryAfter?: number) {
    super(reason, code);
    this.status = status;
    if (retryAfter) this.failure.retryAfter = retryAfter;
  }
}

function failure(response: Response, body: unknown) {
  const status = response.status;
  const key = object(body) ? body.code : null;
  const code = METHOD_API_ERROR_CODES.find(c => c === key);
  const header = response.headers.get("Retry-After");
  const until = header && /^\d+$/.test(header) ? Date.now() + Number(header) * 1000 : Date.parse(header ?? "");
  const reason = status === 401 ? "unauthorized" : code === "session_mismatch" ? "mismatch" :
    status === 403 || code === "client_outdated" || code === "dedup_unavailable" ? "blocked" :
    status === 409 && key === "sessions_limit" ? "limit" : status === 409 && code ? "conflict" :
    status === 400 || status === 413 ? "invalid" : status === 404 ? "not_found" : "uncertain";
  const error = new HttpFailure(status, reason, code, Number.isFinite(until) ? until : undefined);
  if (object(body) && word(body.error)) {
    const fields = Object.keys(body).length;
    if (status === 404 && key === "not_found" && fields === 2) error.planError = "not_found";
    if (status === 409 && key === "revision_conflict" && (fields === 2 || (fields === 3 && natural(body.currentRev))))
      error.planError = "revision_conflict";
  }
  if (status === 409 && reason === "conflict" && object(body)) {
    if (code === "operation_conflict" && (!word(body.error) || Object.keys(body).length !== 2)) return error;
    error.conflict = {};
    if (Object.hasOwn(body, "sessionId"))
      error.conflict.sessionId = word(body.sessionId) ? body.sessionId : "";
    if (Object.hasOwn(body, "currentRev"))
      error.conflict.currentRev = natural(body.currentRev) ? body.currentRev : -1;
  }
  return error;
}

export function transport(access: Access) {
  const requests = new Map<string, number>();
  let caps: MethodCapabilities | undefined;
  let accessRevision = 0;
  const readable = () => access.current() && caps?.methodReadable === true;
  const legacy = () => access.current() && caps?.methodReadable === false && caps.methodEnabled === false;
  const scope = () => readable() && caps?.methodEnabled === true && word(caps.dedupScope) ? caps.dedupScope : null;

  async function request(channel: string, path: string, envelope?: AnyOperationEnvelope,
    fence?: (phase: "write" | "verify", readBody?: unknown) => Promise<boolean>) {
    const n = (requests.get(channel) ?? 0) + 1;
    requests.set(channel, n);
    const valid = () => access.current() && requests.get(channel) === n;
    const verify = async (phase: "write" | "verify" = "verify", readBody?: unknown) => {
      ensure(valid() && (!fence || await fence(phase, readBody)) && valid(), "stale");
    };
    const capabilities = path === ROOT + "/capabilities";
    ensure(access.owner !== "local" && access.owner.startsWith("u:") && access.owner.length > 2, "unauthorized");
    ensure(path.startsWith(ROOT + "/") && !path.includes("#"));
    await verify(envelope ? "write" : "verify");
    ensure(valid(), "stale");
    ensure(capabilities || readable(), "blocked");
    if (envelope) ensure(envelope.owner === access.owner && scope() === envelope.command.dedupScope, "blocked");
    const headers: Record<string, string> = { "X-OpenRep-Client": "2", "X-OpenRep-User": access.owner.slice(2) };
    if (envelope) headers["Content-Type"] = "application/json";
    let response: Response;
    let data: unknown;
    try {
      response = await fetch(path, { headers, method: envelope?.verb ?? "GET", body: envelope?.body,
        mode: "same-origin", credentials: "same-origin", redirect: "error", cache: "no-store",
        signal: AbortSignal.timeout(20000) });
      data = await response.json().catch(() => undefined);
    } catch {
      await verify();
      throw new ClientError("uncertain");
    }
    await verify("verify", !envelope && response.status === 200 ? data : undefined);
    ensure(valid(), "stale");
    if (!response.ok) {
      const error = failure(response, data);
      if (response.status === 401 || error.failure.code === "session_mismatch")
        access.invalidate?.("expired", error.failure.code !== "session_mismatch");
      if (error.failure.code === "client_outdated") access.invalidate?.("outdated");
      throw error;
    }
    ensure(response.status === 200 && object(data), "uncertain");
    const selector = ROOT + "/history?occurrenceId=";
    if (path.startsWith(selector)) {
      ensure(response.headers.get("X-OpenRep-Occurrence") === path.slice(selector.length), "uncertain");
    }
    return data;
  }

  async function capabilities() {
    const prior = caps;
    try {
      const data = await request("capabilities", ROOT + "/capabilities");
      ensure(natural(data.minClient) && data.minClient > 0, "uncertain");
      if (data.minClient > 2) {
        access.invalidate?.("outdated");
        throw new ClientError("blocked", "client_outdated");
      }
      // E0 declara explícitamente methodEnabled: false y no conoce methodReadable.
      // Una respuesta truncada o contradictoria no autoriza el repositorio anterior.
      caps = { minClient: data.minClient,
        methodReadable: data.methodReadable === true ? true :
          data.methodReadable === false || data.methodReadable === undefined ? false : undefined,
        methodEnabled: typeof data.methodEnabled === "boolean" ? data.methodEnabled : undefined,
        dedupScope: word(data.dedupScope) ? data.dedupScope : null };
    } catch (error) {
      if (!(error instanceof ClientError && error.failure.reason === "stale")) caps = undefined;
      throw error;
    } finally {
      if (caps?.methodReadable !== prior?.methodReadable || caps?.methodEnabled !== prior?.methodEnabled ||
          caps?.dedupScope !== prior?.dedupScope) accessRevision++;
    }
  }
  return { request, readable, legacy, scope, capabilities, accessRevision: () => accessRevision };
}
export type Transport = ReturnType<typeof transport>;
