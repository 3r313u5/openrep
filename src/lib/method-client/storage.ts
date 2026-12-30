import type {
  AnyOperationEnvelope, CurrentPlanRead, Interview, Measure, MethodApiErrorCode, MethodProfile, OccurrenceStatus, OperationReceipt,
  Owner, PlanAcceptance, PlanDraft, PlanProposal, PlanVersion, ResourceRead, SessionPointer, SessionRead, StrengthReference,
} from "../method/contracts.ts";
import type { SessionFacts } from "../method/history.ts";
import type { PlanReview } from "../method/review.ts";
import type { Access, ActiveSession, Failure, Operation, Preferences, Task } from "./types.ts";

export class ClientError extends Error {
  readonly failure: Failure;
  constructor(reason: Failure["reason"], code?: MethodApiErrorCode) {
    super(reason);
    this.failure = { ok: false, reason, ...(code ? { code } : {}) };
  }
}

export function ensure(condition: unknown, reason: Failure["reason"] = "invalid",
  code?: MethodApiErrorCode): asserts condition {
  if (!condition) throw new ClientError(reason, code);
}

export async function attempt<T>(access: Access, run: () => Promise<T>): Task<T> {
  try {
    ensure(access.current(), "stale");
    const value = await run();
    ensure(access.current(), "stale");
    return { ok: true, value };
  } catch (error) {
    if (!access.current()) return { ok: false, reason: "stale" };
    if (error instanceof ClientError) return error.failure;
    return { ok: false, reason: error instanceof RangeError ? "invalid" : "unavailable" };
  }
}

export interface SavedOperation {
  view: Operation;
  envelope?: AnyOperationEnvelope;
  receipt?: OperationReceipt;
  /** Solo indicios del rechazo HTTP, nunca sustituyen la lectura autenticada. */
  conflict?: {
    sessionId?: string;
    currentRev?: number;
    /** Huella de la primera escritura rechazada directamente por colisión de clave. */
    firstCollision?: string;
    /** Rechazo directo del primer envío del alta de propuesta o del borrador de método. */
    firstRevision?: { fingerprint: string; owner: Owner; generation: number };
  };
  /** Detalle verificado durante esta revisión del acuse. Nunca se proyecta como resultado pendiente. */
  observed?: SessionRead;
  original?: ActiveSession;
  repeated?: boolean;
  dismissed?: boolean;
}

export interface Reservation {
  sessionId: string;
  occurrenceId?: string | null;
  opId: string | null;
  phase: "active" | "pending" | "completed" | "voided";
}

export interface ImportLink {
  to: Owner;
  sourceId: string;
  targetId: string;
  sourceRev: number;
  opId?: string;
  retained?: true;
}

interface Calendar {
  blockId: string;
  anchorDate: string;
  entries: { dayId: string; cycle: number; occurrenceId: string }[];
}

interface Rows {
  active: ActiveSession;
  session: Reservation;
  occurrence: Reservation;
  operation: SavedOperation;
  facts: SessionFacts;
  pointer: SessionPointer & { disputed?: true; sequence?: number };
  floor: { rev: number; deleted?: boolean };
  inflight: string;
  profile: ResourceRead<MethodProfile>;
  interview: ResourceRead<Interview>;
  draft: ResourceRead<PlanDraft>;
  current: CurrentPlanRead;
  calendar: Calendar;
  pastCalendar: Calendar;
  consumed: Exclude<OccurrenceStatus, "available"> | "disputed";
  sessionOccurrence: string | null;
  version: ResourceRead<PlanVersion>;
  acceptance: { view: Operation; baseRev: number; action: PlanAcceptance };
  proposal: ResourceRead<PlanProposal>;
  review: PlanReview;
  reference: ResourceRead<StrengthReference>;
  measure: ResourceRead<Measure>;
  counter: number;
  offered: { opId: string | null };
  preferences: Preferences;
  previous: { raw: string; phase: "staged" | "adopted" | "finishing" };
  originId: string;
  importLink: ImportLink;
}

type Table = keyof Rows;
const DB = "openrep.method";
const STORE = "records";

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new ClientError("blocked"));
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Todas las claves se forman aquí. Un aviso entre pestañas nunca aporta el titular ni el valor. */
export class RowsForOwner {
  /** Solo tiene efecto sobre los suscriptores si la transacción llega a completarse. */
  invalidated = false;
  copy: boolean | undefined;
  private activityChanged = false;
  private readonly table: IDBObjectStore;
  private readonly owner: Owner;
  private readonly current: () => boolean;

  constructor(table: IDBObjectStore, access: Access) {
    this.table = table;
    this.owner = access.owner;
    this.current = access.current;
  }
  /** Solo desde la importación voluntaria. El vínculo y la orden comparten transacción. */
  importSource() {
    ensure(this.current() && this.owner !== "local", "unauthorized");
    return new RowsForOwner(this.table, { owner: "local", generation: 0, current: this.current, legacyBlocked: () => true });
  }
  async importByOperation(opId: string) {
    ensure(this.owner === "local", "blocked");
    const range = IDBKeyRange.bound(this.key("importLink", ""), [this.owner, "importLink", []]);
    const [keys, links] = await Promise.all([result(this.table.getAllKeys(range)), this.all("importLink")]);
    const index = links.findIndex(link => link.opId === opId);
    const key = keys[index];
    ensure(Array.isArray(key) && typeof key[2] === "string" &&
      links.findLastIndex(link => link.opId === opId) === index, "stale");
    return { key: key[2], link: links[index] };
  }
  private key(table: Table, id: string) {
    ensure(this.current(), "stale");
    return [this.owner, table, id];
  }
  get<K extends Table>(table: K, id = ""): Promise<Rows[K] | undefined> {
    return result(this.table.get(this.key(table, id)));
  }
  all<K extends Table>(table: K): Promise<Rows[K][]> {
    const range = IDBKeyRange.bound(this.key(table, ""), [this.owner, table, []], false, true);
    return result(this.table.getAll(range));
  }
  put<K extends Table>(table: K, value: Rows[K], id = "") {
    // Los GET también guardan datos observados. Solo cuentan la edición local, las
    // preferencias expresas y el cierre separado del activo en esta transacción.
    if (table === "active" || table === "preferences") this.copy = true;
    return result(this.table.put(value, this.key(table, id)));
  }
  remove(table: Table, id = "") {
    if (table === "active") this.copy = false;
    return result(this.table.delete(this.key(table, id)));
  }
  async invalidateAgenda() {
    const revision = (await this.get("counter", "agenda") ?? 0) + 1;
    ensure(Number.isSafeInteger(revision), "blocked");
    await this.put("counter", revision, "agenda");
    this.invalidated = true;
  }
  async invalidateActivity() {
    if (this.activityChanged) return;
    const revision = (await this.get("counter", "activity") ?? 0) + 1;
    ensure(Number.isSafeInteger(revision), "blocked");
    await this.put("counter", revision, "activity");
    this.activityChanged = this.invalidated = true;
  }
}

/** Dentro del callback solo se esperan peticiones de IndexedDB. Red y huellas van fuera.
 * El éxito de put por sí solo no autoriza ni el envío ni el avance de la vista. */
export async function transaction<T>(access: Access, mode: IDBTransactionMode,
  work: (rows: RowsForOwner) => Promise<T>): Promise<T> {
  ensure(access.current(), "stale");
  ensure(access.owner === "local" || /^u:.+/.test(access.owner), "unauthorized");
  const db = await openDatabase();
  try {
    ensure(access.current(), "stale");
    const tx = db.transaction(STORE, mode);
    const committed = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new ClientError("unavailable"));
    });
    const rows = new RowsForOwner(tx.objectStore(STORE), access);
    let value: T;
    try {
      value = await work(rows);
      ensure(access.current(), "stale");
    } catch (error) {
      try { tx.abort(); } catch { /* La petición ya pudo abortar la transacción. */ }
      await committed.catch(() => undefined);
      throw error;
    }
    await committed;
    ensure(access.current(), "stale");
    if (rows.copy !== undefined) access.localCopy?.(rows.copy);
    return value;
  } finally {
    db.close();
  }
}
