import {
  GOALS,
  GOAL_MAX,
  GOAL_STEP,
  balanceSummary,
  formatReading,
  goalGap,
  goalStatus,
} from "@/lib/training-model";
import type { GoalEntry, GoalId, Goals, Reading } from "@/lib/training-model";

import { Stepper } from "./Stepper";

interface BalanceProps {
  goals: Goals;
  disabled: boolean;
  onSet: (id: GoalId, field: keyof GoalEntry, value: Reading) => void;
}

// ───────── Radar hexagonal: actual frente a meta ─────────

const CENTER = { x: 150, y: 124 };
const RADIUS = 78;
const SHORT: Record<GoalId, string> = {
  descanso: "Descanso",
  ocio: "Ocio",
  trabajo: "Trabajo",
  ejercicio: "Ejercicio",
  relaciones: "Relaciones",
  proyectos: "Proyectos",
};

/** Punto del eje `index` (0 arriba, sentido horario) a una fracción del radio. */
function point(index: number, fraction: number) {
  const angle = ((-90 + index * 60) * Math.PI) / 180;
  return {
    x: Math.round((CENTER.x + Math.cos(angle) * RADIUS * fraction) * 10) / 10,
    y: Math.round((CENTER.y + Math.sin(angle) * RADIUS * fraction) * 10) / 10,
  };
}

const ring = (fraction: number) =>
  GOALS.map((_, i) => point(i, fraction))
    .map((p, i) => `${i === 0 ? "M" : "L"}${p.x} ${p.y}`)
    .join(" ") + " Z";

/**
 * Trazo de una serie con huecos: solo se unen ejes contiguos que tienen dato. Un objetivo sin
 * registrar no se dibuja en el centro, porque eso lo haría pasar por un 0.
 */
function seriesPath(values: Reading[]) {
  const segments: string[] = [];
  values.forEach((value, i) => {
    const nextIndex = (i + 1) % values.length;
    const next = values[nextIndex];
    if (value === null || next === null) return;
    const a = point(i, value / GOAL_MAX);
    const b = point(nextIndex, next / GOAL_MAX);
    segments.push(`M${a.x} ${a.y} L${b.x} ${b.y}`);
  });
  return segments.join(" ");
}

function areaPath(values: Reading[]) {
  if (values.some((value) => value === null)) return null;
  return (
    values
      .map((value, i) => point(i, (value as number) / GOAL_MAX))
      .map((p, i) => `${i === 0 ? "M" : "L"}${p.x} ${p.y}`)
      .join(" ") + " Z"
  );
}

function Radar({ goals }: { goals: Goals }) {
  const current = GOALS.map(({ id }) => goals[id].current);
  const target = GOALS.map(({ id }) => goals[id].target);
  const area = areaPath(current);

  return (
    <svg
      viewBox="0 0 300 248"
      className="mx-auto block h-auto w-full max-w-[22rem]"
      role="img"
      aria-label="Radar de equilibrio: valor actual (línea continua) frente a meta (línea discontinua) en los seis objetivos. Los mismos datos están en la lista."
    >
      <path className="radar-grid" d={ring(1)} />
      <path className="radar-grid" d={ring(0.5)} />
      {GOALS.map((goal, i) => {
        const edge = point(i, 1);
        const label = point(i, 1.2);
        const anchor = Math.abs(label.x - CENTER.x) < 4 ? "middle" : label.x > CENTER.x ? "start" : "end";
        return (
          <g key={goal.id}>
            <path className="radar-grid" d={`M${CENTER.x} ${CENTER.y} L${edge.x} ${edge.y}`} />
            <text className="radar-text" x={label.x} y={label.y + 4} textAnchor={anchor}>
              {SHORT[goal.id]}
            </text>
          </g>
        );
      })}

      <path className="radar-target" d={seriesPath(target)} />
      {area && <path className="radar-area" d={area} />}
      <path className="radar-current" d={seriesPath(current)} />

      {target.map((value, i) => {
        if (value === null) return null;
        const p = point(i, value / GOAL_MAX);
        return <circle key={GOALS[i].id} className="radar-dot-target" cx={p.x} cy={p.y} r="3" />;
      })}
      {current.map((value, i) => {
        if (value === null) return null;
        const p = point(i, value / GOAL_MAX);
        return <circle key={GOALS[i].id} className="radar-dot" cx={p.x} cy={p.y} r="3.5" />;
      })}
    </svg>
  );
}

// ───────── Lista de objetivos ─────────

function statusTag(entry: GoalEntry): { text: string; tone: "ok" | "warn" | "accent" | "soft" } {
  const gap = goalGap(entry);
  switch (goalStatus(entry)) {
    case "met":
      return { text: "En meta", tone: "ok" };
    case "under":
      return { text: `${formatReading(Math.abs(gap ?? 0))} por debajo`, tone: "warn" };
    case "over":
      return { text: `${formatReading(gap)} por encima`, tone: "accent" };
    default:
      return {
        text: entry.current === null && entry.target === null ? "Sin dato" : "Falta un dato",
        tone: "soft",
      };
  }
}

export function BalancePanel({ goals, disabled, onSet }: BalanceProps) {
  const summary = balanceSummary(goals);

  return (
    <section aria-labelledby="balance-title" className="panel p-4 sm:p-6">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <div>
          <p className="label">Equilibrio semanal</p>
          <h2 id="balance-title" className="mt-1 text-xl font-semibold">
            Seis objetivos, actual frente a meta
          </h2>
        </div>
        <p className="text-sm text-fg-soft" aria-live="polite">
          {summary.meanGap === null ? (
            "Registra actual y meta para ver la desviación."
          ) : (
            <>
              <span className="num font-semibold text-fg">
                {summary.met}/{summary.compared}
              </span>{" "}
              en meta · desviación media{" "}
              <span className="num font-semibold text-fg">
                {summary.meanGap.toFixed(1).replace(".", ",")}
              </span>
            </>
          )}
        </p>
      </div>

      <div className="mt-5 grid gap-6 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)] lg:items-center">
        <div>
          <Radar goals={goals} />
          <p className="mt-1 flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs text-fg-soft">
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden className="inline-block h-0.5 w-5 rounded bg-accent" />
              Actual
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden
                className="inline-block h-0 w-5 border-t-2 border-dashed border-[color:var(--fg-soft)]"
              />
              Meta
            </span>
          </p>
        </div>

        <ul className="grid gap-3 sm:grid-cols-2">
          {GOALS.map((goal) => {
            const entry = goals[goal.id];
            const tag = statusTag(entry);
            return (
              <li
                key={goal.id}
                className="min-w-0 rounded-2xl border border-[color:var(--panel-border)] p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="truncate text-sm font-semibold">{goal.label}</h3>
                  <span className="tag" data-tone={tag.tone === "soft" ? undefined : tag.tone}>
                    {tag.text}
                  </span>
                </div>

                <div className="bar mt-3" aria-hidden="true">
                  {entry.current !== null && (
                    <span
                      className="bar-fill"
                      style={{ width: `${(entry.current / GOAL_MAX) * 100}%` }}
                    />
                  )}
                  {entry.target !== null && (
                    <span
                      className="bar-target"
                      style={{ left: `${(entry.target / GOAL_MAX) * 100}%` }}
                    />
                  )}
                </div>

                <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                  {(["current", "target"] as const).map((field) => (
                    <div key={field} className="flex items-center gap-2">
                      <span className="label w-11">{field === "current" ? "Actual" : "Meta"}</span>
                      <Stepper
                        name={`${field === "current" ? "actual" : "meta"} de ${goal.label}`}
                        value={entry[field]}
                        max={GOAL_MAX}
                        step={GOAL_STEP}
                        disabled={disabled}
                        clearable
                        onChange={(value) => onSet(goal.id, field, value)}
                      />
                    </div>
                  ))}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
