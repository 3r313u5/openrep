"use client";
import { useSyncExternalStore } from "react";
import type { ApiRequest } from "@/lib/api-repository";
import type { QuotaTier, Role } from "@/lib/quotas";

export interface SessionUser {
  id: string; email: string; displayName: string; role: Role; defaultZone: string; theme: string;
  aiQuotaTier: QuotaTier; weeklyAiLimit: number; weeklyVoiceLimit: number;
}
export type Session = {
  status: "loading" | "access" | "error" | "expired" | "outdated" | "guest" | "account";
  user: SessionUser | null;
  generation: number;
  localCopy?: true;
};
const initial: Session = { status: "loading", user: null, generation: 0 };
let session = initial;
let started = false;
let verifyingAccount = false;
let check = 0;
const listeners = new Set<() => void>();
export function getSession() { return session; }
// Esta evidencia caduca con el acceso. Ni una recarga ni la identidad del siguiente titular la heredan.
let checkCopy: (() => boolean) | undefined;
export function localCopy(access: Session, check?: () => boolean) {
  if (isCurrent(access) && access.status === "account") checkCopy = check;
}

function change(status: Session["status"], user: SessionUser | null = null, sameOwner = true) {
  const saved = sameOwner && (status === "expired" || status === "outdated") && checkCopy?.();
  checkCopy = undefined;
  check++;
  if (status !== "loading") verifyingAccount = status === "account";
  session = { status, user, generation: session.generation + 1, ...(saved && { localCopy: true }) };
  for (const listener of listeners) listener();
}
export const isCurrent = (access: Session) => session === access;
export function invalidateAccess(access: Session, reason: "expired" | "outdated", sameOwner = true) {
  if (isCurrent(access) && access.status === "account") change(reason, null, sameOwner);
}
export function requireCurrent(access: Session) {
  if (!isCurrent(access)) throw new ApiError(409, "El acceso ha cambiado.", { code: "stale" });
}

export class ApiError extends Error {
  status: number;
  code: string;
  data: Record<string, unknown>;
  constructor(status: number, message: string, data: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = typeof data.code === "string" ? data.code : "error";
    this.data = data;
  }
}

export const SESSION_SYNC_KEY = "openrep.session.sync";
export const SESSION_USER_HEADER = "X-OpenRep-User";
const publicPaths = new Set(["/api/auth/me", "/api/auth/login", "/api/auth/register", "/api/v2/capabilities"]);
let channel: BroadcastChannel | null = null;

function announce() {
  try { channel?.postMessage("changed"); } catch { /* Queda el aviso por localStorage. */ }
  try { localStorage.setItem(SESSION_SYNC_KEY, crypto.randomUUID()); } catch { /* Se revalida al volver. */ }
}

type RequestOptions = { method?: string; body?: unknown };
async function request<T>(
  access: Session, path: string, init: RequestOptions = {}, owner = access.user?.id,
  latest: () => boolean = () => true,
): Promise<T> {
  const validate = () => {
    requireCurrent(access);
    if (!latest()) throw new ApiError(409, "La petición ya no está activa.", { code: "stale" });
  };
  validate();
  if (!path.startsWith("/api/")) throw new ApiError(400, "Ruta de acceso no válida.");
  const headers: Record<string, string> = { "X-OpenRep-Client": "2" };
  if (!publicPaths.has(path)) {
    if (!owner) throw new ApiError(400, "Falta identificar la cuenta.");
    headers[SESSION_USER_HEADER] = owner;
  }
  if (init.body !== undefined) headers["content-type"] = "application/json";
  let response: Response;
  let data: Record<string, unknown>;
  try {
    response = await fetch(path, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      mode: "same-origin", credentials: "same-origin", redirect: "error", cache: "no-store", headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    data = await response.json().catch(() => null);
  } catch {
    validate();
    throw new ApiError(0, "No hay conexión con el servidor. Inténtalo de nuevo.");
  }
  validate();
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    if (response.ok) throw new ApiError(0, "No se pudo comprobar la respuesta.");
    data = {};
  }
  if (!response.ok) {
    if (response.status === 409 && data.code === "client_outdated") {
      change("outdated");
      throw new ApiError(409, "Actualiza la página", data);
    }
    if ((!publicPaths.has(path) || path === "/api/auth/me") && (response.status === 401 || data.code === "session_mismatch")) {
      change("expired", null, data.code !== "session_mismatch");
    }
    throw new ApiError(response.status, typeof data.error === "string" ? data.error : "No se pudo completar la operación.", data);
  }
  return data as T;
}

/** La petición queda ligada a la visita que creó el repositorio, incluso en A → B → A. */
export function accountRequest(access: Session, readIsCurrent: () => boolean = () => true): ApiRequest {
  const reads = new Map<string, number>();
  return <T,>(path: string, init?: RequestOptions) => {
    if (init?.body !== undefined || (init?.method && init.method !== "GET")) return request<T>(access, path, init);
    const channel = path.split("?")[0];
    const sequence = (reads.get(channel) ?? 0) + 1;
    reads.set(channel, sequence);
    return request<T>(access, path, init, access.user?.id, () => reads.get(channel) === sequence && readIsCurrent());
  };
}

type Reply = { user: SessionUser | null };
function verifiedUser(reply: Reply) {
  if (!reply.user || typeof reply.user.id !== "string" || !reply.user.id.trim()) {
    throw new ApiError(0, "No se pudo comprobar la cuenta.");
  }
  return reply.user;
}

export function enterGuest() {
  if (!session.user && session.status !== "outdated") change("guest");
}

export async function refreshSession() {
  const access = session;
  const sequence = ++check;
  try {
    const reply = await request<Reply>(access, "/api/auth/me", {}, undefined, () => sequence === check);
    if (sequence !== check || !isCurrent(access)) return;
    if (reply.user === null) {
      change(verifyingAccount ? "expired" : "access");
    } else {
      const user = verifiedUser(reply);
      if (JSON.stringify(user) !== JSON.stringify(access.user)) change("account", user);
    }
  } catch {
    if (sequence === check && isCurrent(access)) change("error");
  }
}

export function reidentify() {
  if (session.status === "guest" || session.status === "outdated") return;
  change("loading");
  void refreshSession();
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  if (!started) {
    started = true;
    try {
      channel = new BroadcastChannel("openrep.auth");
      channel.onmessage = reidentify;
    } catch { /* Hay también un aviso de almacenamiento. */ }
    window.addEventListener("storage", event => {
      if (event.key === SESSION_SYNC_KEY || event.key === null) reidentify();
    });
    const recheck = () => {
      if (document.visibilityState === "visible" && session.status === "account") void refreshSession();
    };
    window.addEventListener("focus", recheck);
    window.addEventListener("pageshow", event => { if (event.persisted) reidentify(); });
    document.addEventListener("visibilitychange", recheck);
    void refreshSession();
  }
  return () => { listeners.delete(notify); };
}

export function useSession() { return useSyncExternalStore(subscribe, getSession, () => initial); }

async function authenticate(path: string, body: Record<string, string>) {
  const access = session;
  const sequence = ++check;
  const reply = await request<Reply>(access, path, { body }, undefined, () => sequence === check);
  requireCurrent(access);
  if (sequence !== check) throw new ApiError(409, "Comprueba de nuevo tu acceso.");
  change("account", verifiedUser(reply));
  announce();
}

export function cancelAuthentication(access: Session) {
  if (isCurrent(access)) check++;
}

export function signIn(email: string, password: string) {
  return authenticate("/api/auth/login", { email, password });
}
export function signUp(email: string, password: string, displayName: string, ownerSecret = "") {
  const body: Record<string, string> = { email, password, displayName };
  if (ownerSecret) body.ownerSecret = ownerSecret;
  return authenticate("/api/auth/register", body);
}

export async function signOut(protectedVisit?: Session) {
  const owner = session.user?.id;
  if (!owner || (protectedVisit && !isCurrent(protectedVisit))) return;
  // Con edición volátil, la confirmación mantiene inerte el formulario. Revocar al recibir
  // el éxito, no antes de saber si el mismo titular necesitará recuperar su edición.
  if (!protectedVisit) change("loading");
  const access = session;
  try {
    await request(access, "/api/auth/logout", { method: "POST" }, owner);
    if (isCurrent(access)) { change("access"); announce(); }
  } catch {
    if (!isCurrent(access)) return;
    if (!protectedVisit) return change("error");
    await refreshSession();
    if (isCurrent(access)) throw new ApiError(0, "No se ha podido salir de la cuenta. Puedes volver a intentarlo.");
  }
}
