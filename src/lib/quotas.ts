/**
 * OpenRep · roles, niveles de cuenta y cuota semanal de IA y voz (dominio puro).
 *
 * La semana de cuota es la misma que la de entrenamiento: lunes ISO según el reloj de
 * `Europe/Madrid`. El nivel `demo` es la cuenta gratuita; los demás son Premium y los asigna la
 * cuenta propietaria desde el Panel Dev.
 */

import { shiftWeek, weekFromInput } from "./training-model.ts";

export const ROLES = ["user", "developer"] as const;
export type Role = (typeof ROLES)[number];
export const QUOTA_TIERS = ["demo", "standard", "developer", "unlimited"] as const;
export type QuotaTier = (typeof QUOTA_TIERS)[number];
export const QUOTA_KINDS = ["ai", "voice"] as const;
export type QuotaKind = (typeof QUOTA_KINDS)[number];

export interface QuotaLimits {
  weeklyAiLimit: number;
  weeklyVoiceLimit: number;
}
export interface QuotaUser extends QuotaLimits {
  aiQuotaTier: QuotaTier;
}
export interface QuotaUsage {
  /** Lunes ISO de la semana de consumo. */
  weekMonday: string;
  aiRequests: number;
  voiceRequests: number;
}
export interface QuotaDecision {
  allowed: boolean;
  /** `null` significa sin límite. */
  remaining: number | null;
  limit: number | null;
  used: number;
  /** Lunes en el que el contador vuelve a empezar. */
  resetWeek: string;
}

/** Techo de los límites personalizados. También es el valor guardado para el nivel ilimitado. */
export const MAX_WEEKLY_LIMIT = 100_000;

/**
 * Límites por defecto de cada nivel. La cuenta gratuita tiene 3 adaptaciones de IA a la semana
 * y nada de voz (el Coach por voz es Premium).
 */
const TIER_LIMITS: Record<QuotaTier, QuotaLimits> = {
  demo: { weeklyAiLimit: 3, weeklyVoiceLimit: 0 },
  standard: { weeklyAiLimit: 100, weeklyVoiceLimit: 50 },
  developer: { weeklyAiLimit: 1000, weeklyVoiceLimit: 500 },
  unlimited: { weeklyAiLimit: MAX_WEEKLY_LIMIT, weeklyVoiceLimit: MAX_WEEKLY_LIMIT },
};

export const TIER_LABELS: Readonly<Record<QuotaTier, string>> = Object.freeze({
  demo: "Gratis",
  standard: "Premium",
  developer: "Desarrollador",
  unlimited: "Ilimitado",
});

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}
export function isQuotaTier(value: unknown): value is QuotaTier {
  return typeof value === "string" && (QUOTA_TIERS as readonly string[]).includes(value);
}
export function isQuotaKind(value: unknown): value is QuotaKind {
  return typeof value === "string" && (QUOTA_KINDS as readonly string[]).includes(value);
}
export function validWeeklyLimit(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_WEEKLY_LIMIT;
}

export function defaultLimitsForTier(tier: QuotaTier): QuotaLimits {
  return { ...TIER_LIMITS[tier] };
}
export function defaultTierForRole(role: Role): QuotaTier {
  return role === "developer" ? "developer" : "demo";
}

/** Límite efectivo de una cuenta. `null` cuando su nivel es ilimitado. */
export function limitFor(user: QuotaUser, kind: QuotaKind): number | null {
  if (user.aiQuotaTier === "unlimited") return null;
  return Math.max(0, kind === "ai" ? user.weeklyAiLimit : user.weeklyVoiceLimit);
}

/** Evalúa si cabe una petición más con el consumo indicado. No modifica nada. */
export function evaluateQuota(user: QuotaUser, usage: QuotaUsage, kind: QuotaKind): QuotaDecision {
  const resetWeek = weekFromInput(usage.weekMonday) === usage.weekMonday ? shiftWeek(usage.weekMonday, 1) : null;
  if (resetWeek === null) throw new Error("Semana de consumo no válida.");
  const used = Math.max(0, kind === "ai" ? usage.aiRequests : usage.voiceRequests);
  const limit = limitFor(user, kind);
  if (limit === null) return { allowed: true, remaining: null, limit: null, used, resetWeek };
  return { allowed: used < limit, remaining: Math.max(0, limit - used), limit, used, resetWeek };
}
