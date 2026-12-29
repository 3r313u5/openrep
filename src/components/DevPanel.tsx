"use client";

import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";

import { QUOTA_TIERS, TIER_LABELS } from "@/lib/quotas";
import type { QuotaDecision, QuotaKind, QuotaTier, Role } from "@/lib/quotas";
import { weekRangeLabel } from "@/lib/training-model";

import { errorText } from "./AccountPanel";
import { Modal } from "./Modal";
import { ApiError, accountRequest, getSession } from "./use-session";

interface DevUser {
  id: string;
  email: string;
  displayName: string;
  role: Role;
  isActive: boolean;
  aiQuotaTier: QuotaTier;
  weeklyAiLimit: number;
  weeklyVoiceLimit: number;
  usage: { aiRequests: number; voiceRequests: number };
  weekCount: number;
  sessionCount: number;
}
interface DevFlag {
  key: string;
  description: string;
  enabledGlobal: boolean;
  enabledForDevelopers: boolean;
}
interface Overview {
  health: { db: { ok: boolean; mode: string }; cache: { ok: boolean; mode: string } };
  counters: { users: number; activeUsers: number; sessions: number; weeks: number; exerciseEntries: number };
  usageWeek: string;
  users: DevUser[];
  flags: DevFlag[];
}

const MODE_LABELS: Record<string, string> = {
  postgres: "PostgreSQL",
  pglite: "PGlite local",
  redis: "Redis",
  memory: "Memoria del proceso",
};
const LIMIT_LABELS = { weeklyAiLimit: "IA por semana", weeklyVoiceLimit: "Voz por semana" } as const;

function Health({ name, state }: { name: string; state: { ok: boolean; mode: string } }) {
  return (
    <div className="rounded-2xl border border-[color:var(--panel-border)] p-3">
      <p className="label">{name}</p>
      <p className="mt-1 flex flex-wrap items-center gap-2 text-sm">
        <span className="tag" data-tone={state.ok ? "ok" : "warn"}>
          {state.ok ? "Operativo" : "Sin conexión"}
        </span>
        <span className="text-fg-soft">{MODE_LABELS[state.mode] ?? state.mode}</span>
      </p>
    </div>
  );
}

/**
 * Panel de la cuenta propietaria: estado del sistema, cuentas con su nivel y cuota semanal, y
 * los interruptores de funciones. El servidor vuelve a comprobar el permiso en cada petición;
 * ocultar el panel en la interfaz no es la protección.
 */
export function DevPanel({ selfId, onClose }: { selfId: string; onClose: () => void }) {
  const [api] = useState(() => accountRequest(getSession()));
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    api<Overview>("/api/dev/overview")
      .then(
        (next) => {
          if (active) setData(next);
        },
        (reason) => {
          if (active) setError(errorText(reason));
        },
      )
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [api]);

  /** Ejecuta una operación y recarga siempre el panel, para enseñar el estado real. */
  async function run(operation: () => Promise<string>) {
    let text = "";
    let failure = "";
    try {
      text = await operation();
    } catch (reason) {
      failure = errorText(reason);
    }
    let loadFailure = "";
    try {
      setData(await api<Overview>("/api/dev/overview"));
    } catch (reason) {
      loadFailure = errorText(reason);
    }
    setMessage(failure ? "" : text);
    setError(failure || loadFailure);
  }

  const patchUser = (user: DevUser, body: Record<string, unknown>, text: string) =>
    run(async () => {
      await api(`/api/dev/users/${encodeURIComponent(user.id)}`, { method: "PATCH", body });
      return text;
    });
  const patchFlag = (flag: DevFlag, body: Record<string, boolean>) =>
    run(async () => {
      await api(`/api/dev/flags/${encodeURIComponent(flag.key)}`, { method: "PATCH", body });
      return `Flag ${flag.key} actualizado.`;
    });

  function testQuota(user: DevUser, kind: QuotaKind) {
    const name = kind === "ai" ? "IA" : "voz";
    return run(async () => {
      try {
        const { quota } = await api<{ quota: QuotaDecision }>("/api/dev/quota-check", {
          body: { userId: user.id, kind },
        });
        return `Cuota de ${name} descontada a ${user.displayName}: ${quota.used}${quota.limit === null ? " usadas, sin límite." : ` de ${quota.limit}.`}`;
      } catch (reason) {
        if (reason instanceof ApiError && reason.status === 429) {
          throw new Error(`Cuota de ${name} agotada esta semana para ${user.displayName}.`);
        }
        throw reason;
      }
    });
  }

  function limitChange(user: DevUser, field: keyof typeof LIMIT_LABELS, raw: string) {
    const value = Number(raw);
    if (raw.trim() === "" || !Number.isInteger(value) || value < 0 || value === user[field]) return;
    void patchUser(user, { [field]: value }, "Límite semanal actualizado.");
  }

  return (
    <Modal
      title="Panel Dev"
      eyebrow="Solo cuenta propietaria"
      wide
      onClose={onClose}
      actions={
        <button
          type="button"
          className="btn btn-sm"
          aria-label="Actualizar"
          onClick={() => run(async () => "Estado actualizado.")}
        >
          <RefreshCw aria-hidden className="h-4 w-4" />
          <span className="hidden sm:inline">Actualizar</span>
        </button>
      }
    >

      <p role="status" className="mt-3 min-h-5 text-sm text-fg-soft">
        {loading && !data ? "Cargando estado del sistema…" : message}
      </p>
      {error && (
        <p role="alert" className="notice mt-2 p-3 text-sm">
          {error}
        </p>
      )}

      {data && (
        <>
          <h3 className="label mt-4">Estado en vivo</h3>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            <Health name="Base de datos" state={data.health.db} />
            <Health name="Caché y límites" state={data.health.cache} />
          </div>
          <dl className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-5">
            {(
              [
                ["Cuentas", data.counters.users],
                ["Activas", data.counters.activeUsers],
                ["Sesiones", data.counters.sessions],
                ["Semanas", data.counters.weeks],
                ["Ejercicios", data.counters.exerciseEntries],
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="rounded-2xl border border-[color:var(--panel-border)] p-3">
                <dt className="label">{label}</dt>
                <dd className="num mt-1 text-lg font-semibold">{value}</dd>
              </div>
            ))}
          </dl>

          <h3 className="label mt-6">Cuentas y cuota semanal</h3>
          <p className="mt-1 text-xs text-fg-soft">
            Consumo de la semana del {weekRangeLabel(data.usageWeek)}. Los cambios se aplican al momento.
          </p>
          <ul aria-label="Cuentas" className="mt-2 space-y-2">
            {data.users.map((user) => {
              const self = user.id === selfId;
              const unlimited = user.aiQuotaTier === "unlimited";
              return (
                <li
                  key={`${user.id}:${user.weeklyAiLimit}:${user.weeklyVoiceLimit}`}
                  className="rounded-2xl border border-[color:var(--panel-border)] p-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold">
                        {user.displayName}
                        {self && " (tú)"}
                      </p>
                      <p className="truncate text-xs text-fg-soft">{user.email}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {/* El rol no se edita aquí: «developer» es exclusivo de la cuenta propietaria. */}
                      <span className="tag" data-tone={user.role === "developer" ? "accent" : undefined}>
                        {user.role === "developer" ? "Propietario" : "Usuario"}
                      </span>
                      <button
                        type="button"
                        className="chip"
                        aria-pressed={user.isActive}
                        aria-label={`Cuenta activa: ${user.displayName}`}
                        disabled={self}
                        onClick={() =>
                          patchUser(
                            user,
                            { isActive: !user.isActive },
                            user.isActive ? "Cuenta desactivada y sesiones cerradas." : "Cuenta reactivada.",
                          )
                        }
                      >
                        {user.isActive ? "Activa" : "Desactivada"}
                      </button>
                    </div>
                  </div>

                  <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <label className="block">
                      <span className="label">Nivel</span>
                      <select
                        className="field mt-1"
                        value={user.aiQuotaTier}
                        aria-label={`Nivel de ${user.displayName}`}
                        onChange={(event) =>
                          patchUser(user, { aiQuotaTier: event.target.value }, "Nivel actualizado con sus límites por defecto.")
                        }
                      >
                        {QUOTA_TIERS.map((tier) => (
                          <option key={tier} value={tier}>
                            {TIER_LABELS[tier]}
                          </option>
                        ))}
                      </select>
                    </label>
                    {(Object.keys(LIMIT_LABELS) as (keyof typeof LIMIT_LABELS)[]).map((field) => (
                      <label key={field} className="block">
                        <span className="label">{LIMIT_LABELS[field]}</span>
                        <input
                          type="number"
                          inputMode="numeric"
                          className="field num mt-1"
                          min={0}
                          max={100000}
                          disabled={unlimited}
                          defaultValue={user[field]}
                          aria-label={`${LIMIT_LABELS[field]} de ${user.displayName}`}
                          onBlur={(event) => limitChange(user, field, event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") event.currentTarget.blur();
                          }}
                        />
                      </label>
                    ))}
                  </div>

                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-fg-soft">
                      Esta semana: IA <span className="num">{user.usage.aiRequests}</span>
                      {!unlimited && ` de ${user.weeklyAiLimit}`} · Voz{" "}
                      <span className="num">{user.usage.voiceRequests}</span>
                      {!unlimited && ` de ${user.weeklyVoiceLimit}`} · {user.weekCount}{" "}
                      {user.weekCount === 1 ? "semana guardada" : "semanas guardadas"} · {user.sessionCount}{" "}
                      {user.sessionCount === 1 ? "sesión abierta" : "sesiones abiertas"}
                    </p>
                    <div className="flex gap-2">
                      <button type="button" className="btn btn-sm" disabled={!user.isActive} onClick={() => testQuota(user, "ai")}>
                        Probar IA
                      </button>
                      <button type="button" className="btn btn-sm" disabled={!user.isActive} onClick={() => testQuota(user, "voice")}>
                        Probar voz
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>

          <h3 className="label mt-6">Funciones (flags)</h3>
          <p className="mt-1 text-xs text-fg-soft">
            Interruptores de lo que llega en las siguientes fases. Hoy todavía no encienden nada.
          </p>
          <ul aria-label="Flags" className="mt-2 space-y-2">
            {data.flags.map((flag) => (
              <li
                key={flag.key}
                className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[color:var(--panel-border)] p-3"
              >
                <div className="min-w-0 flex-1 basis-48">
                  <p className="text-sm">
                    <code className="code">{flag.key}</code>
                  </p>
                  <p className="mt-1 text-xs text-fg-soft">{flag.description}</p>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    className="chip"
                    aria-pressed={flag.enabledGlobal}
                    aria-label={`${flag.key} para todos`}
                    onClick={() => patchFlag(flag, { enabledGlobal: !flag.enabledGlobal })}
                  >
                    Todos
                  </button>
                  <button
                    type="button"
                    className="chip"
                    aria-pressed={flag.enabledForDevelopers}
                    aria-label={`${flag.key} para la cuenta propietaria`}
                    onClick={() => patchFlag(flag, { enabledForDevelopers: !flag.enabledForDevelopers })}
                  >
                    Propietario
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </Modal>
  );
}
