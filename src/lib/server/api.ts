// Manejadores de la API. Reciben el contexto ya resuelto, así que se prueban sin servidor HTTP.
import { isQuotaKind } from "../quotas.ts";
import { authenticate, clearSessionCookie, loginUser, logoutSession, normalizeEmail, registerUser, requireDeveloper, requireUser, sessionCookie } from "./auth.ts";
import type { AppUser } from "./auth.ts";
import type { AppContext } from "./context.ts";
import { fingerprint } from "./crypto.ts";
import { CLIENT_PROTOCOL, HttpError, assertSameOrigin, clientAddress, errorResponse, json, readJson } from "./http.ts";
import * as repo from "./repositories.ts";
import * as sessions from "./sessions.ts";

export type Params = Record<string, string | string[] | undefined>;
export type Handler = (ctx: AppContext, request: Request, params: Params) => Promise<Response>;

// Las rutas de cuenta y privadas comprueban el protocolo antes de abrir la base, incluso en modo local.
export async function dispatch(
  context: AppContext | (() => Promise<AppContext | null>), handler: Handler, request: Request,
  params: Params | Promise<Params> = {}, whenUnconfigured?: () => Response,
): Promise<Response> {
  try {
    assertSameOrigin(request);
    if (request.headers.get("x-openrep-client") !== String(CLIENT_PROTOCOL)) {
      throw new HttpError(409, "Actualiza la página", "client_outdated");
    }
    const ctx = typeof context === "function" ? await context() : context;
    if (!ctx) {
      return whenUnconfigured?.() ?? json({ error: "Este despliegue funciona solo en modo demo local.", code: "backend_not_configured" }, 503);
    }
    return await handler(ctx, request, await params);
  } catch (error) { return errorResponse(error); }
}

function param(params: Params, name: string) {
  const value = params[name];
  if (typeof value !== "string" || !value || value.length > 120) throw new HttpError(404, "Recurso no encontrado.", "not_found");
  return value;
}
// Lo que el propio usuario puede saber de su cuenta.
export function publicUser(user: AppUser) {
  return { id: user.id, email: user.email, displayName: user.displayName, role: user.role, defaultZone: user.defaultZone, theme: user.theme,
    aiQuotaTier: user.aiQuotaTier, weeklyAiLimit: user.weeklyAiLimit, weeklyVoiceLimit: user.weeklyVoiceLimit };
}
// Freno de intentos por ventana. La clave se guarda como huella para no dejar correos ni IP en la caché.
export async function rateLimit(ctx: AppContext, scope: string, subject: string, max: number, windowSec: number) {
  const count = await ctx.cache.incrWithTtl("openrep:rate:" + scope + ":" + fingerprint(subject), windowSec);
  if (count > max) throw new HttpError(429, "Demasiados intentos. Espera unos minutos y vuelve a probar.", "rate_limited");
}

// ---------- Sesión ----------
// requireUser y requireDeveloper comparan además la cabecera X-OpenRep-User con la cuenta de la cookie:
// si una pestaña desfasada opera para otra cuenta, la petición acaba en 409 session_mismatch sin tocar datos.
export const register: Handler = async (ctx, request) => {
  await rateLimit(ctx, "register", clientAddress(request), 20, 3600);
  const { user, session } = await registerUser(ctx, await readJson(request));
  return json({ user: publicUser(user) }, 201, { "set-cookie": sessionCookie(session, request, ctx.now()) });
};
export const login: Handler = async (ctx, request) => {
  const body = await readJson(request);
  await rateLimit(ctx, "login", clientAddress(request) + "|" + normalizeEmail(body.email), 10, 300);
  const { user, session } = await loginUser(ctx, body);
  return json({ user: publicUser(user) }, 200, { "set-cookie": sessionCookie(session, request, ctx.now()) });
};
export const logout: Handler = async (ctx, request) => {
  await logoutSession(ctx, request);
  return json({ ok: true }, 200, { "set-cookie": clearSessionCookie(request) });
};
export const me: Handler = async (ctx, request) => {
  const user = await authenticate(ctx, request, "identity");
  return json({ backendConfigured: true, user: user ? publicUser(user) : null });
};

// ---------- Semanas de entrenamiento ----------
export const weeksList: Handler = async (ctx, request) => {
  const user = await requireUser(ctx, request);
  return json({ weeks: await repo.listWeeks(ctx, user.id) });
};
// Guarda solo las semanas enviadas y devuelve todas las de la cuenta, para que el cliente quede al día.
export const weeksSave: Handler = async (ctx, request) => {
  const user = await requireUser(ctx, request);
  await rateLimit(ctx, "weeks-save", user.id, 600, 300);
  return json({ weeks: await repo.saveWeeks(ctx, user.id, (await readJson(request)).weeks) });
};
export const weeksImport: Handler = async (ctx, request) => {
  const user = await requireUser(ctx, request);
  await rateLimit(ctx, "weeks-save", user.id, 600, 300);
  const body = await readJson(request);
  if (Object.keys(body).some(key => key !== "weeks")) throw new HttpError(400, "Se esperaba solo el campo weeks.", "invalid_weeks");
  return json(await repo.importWeeks(ctx, user.id, body.weeks));
};

// ---------- Sesiones en vivo ----------
// Registro independiente de las semanas: ningún manejador de sesiones escribe en training_weeks ni en weekly_*.
export const sessionsList: Handler = async (ctx, request) => {
  const user = await requireUser(ctx, request);
  return json(await sessions.listSessionsOfWeek(ctx, user.id, new URL(request.url).searchParams.get("week")));
};
export const sessionsMarks: Handler = async (ctx, request) => {
  const user = await requireUser(ctx, request);
  return json({ marks: await sessions.listMarks(ctx, user.id) });
};
// Idempotente por id: reenviar la misma carga devuelve "existing" y no vuelve a sumar nada.
export const sessionsSave: Handler = async (ctx, request) => {
  const user = await requireUser(ctx, request);
  await rateLimit(ctx, "sessions-save", user.id, 120, 300);
  return json({ results: await sessions.saveSessions(ctx, user.id, (await readJson(request)).sessions) });
};
export const sessionVoid: Handler = async (ctx, request, params) => {
  const user = await requireUser(ctx, request);
  return json(await sessions.voidSession(ctx, user.id, param(params, "id")));
};

// ---------- Salud y panel de desarrollador ----------
export async function systemHealth(ctx: AppContext) {
  let dbOk = false;
  try { dbOk = (await ctx.db.query(`SELECT 1 AS ok`)).length === 1; } catch { /* Se informa como caída. */ }
  return { db: { ok: dbOk, mode: ctx.db.mode }, cache: { ok: await ctx.cache.ping(), mode: ctx.cache.mode } };
}
export const devOverview: Handler = async (ctx, request) => {
  await requireDeveloper(ctx, request);
  const health = await systemHealth(ctx), counters = await repo.systemCounters(ctx);
  const listing = await repo.listUsersWithUsage(ctx), flags = await repo.listFlags(ctx);
  return json({ health, counters, usageWeek: listing.usageWeek, users: listing.users, flags });
};
export const devUserUpdate: Handler = async (ctx, request, params) => {
  const actor = await requireDeveloper(ctx, request);
  return json({ user: await repo.updateUserAsDeveloper(ctx, actor, param(params, "id"), await readJson(request)) });
};
export const devFlagUpdate: Handler = async (ctx, request, params) => {
  await requireDeveloper(ctx, request);
  return json({ flag: await repo.updateFlag(ctx, param(params, "key"), await readJson(request)) });
};
// Consume una unidad de cuota de una cuenta. Sirve para verificar los límites desde el panel
// mientras no existan las funciones de IA que los consumirán.
export const devQuotaCheck: Handler = async (ctx, request) => {
  await requireDeveloper(ctx, request);
  const body = await readJson(request);
  if (typeof body.userId !== "string" || !body.userId || !isQuotaKind(body.kind)) {
    throw new HttpError(400, "Indica userId y kind (ai o voice).", "invalid");
  }
  const quota = await repo.consumeQuota(ctx, body.userId, body.kind);
  if (!quota.allowed) return json({ error: "Cuota semanal agotada para este usuario.", code: "quota_exceeded", quota }, 429);
  return json({ quota });
};
