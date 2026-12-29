"use client";

import { useState } from "react";

import {
  MUSCLES,
  VIEW_LABELS,
  VOLUME_MODE_LABELS,
  formatReading,
  formatSets,
  intensity,
  intensityScale,
} from "@/lib/training-model";
import type { MuscleId, MuscleView, Reading, Volume, VolumeMode } from "@/lib/training-model";

import { DETAILS, HEAD, MIRROR, SILHOUETTE_HALF, VIEW_BOX, ZONES } from "./body-map-paths";

const LABELS = Object.fromEntries(MUSCLES.map((m) => [m.id, m.label])) as Record<MuscleId, string>;

/** Nombre accesible de una zona: nombre + series actuales, con los tres estados explícitos. */
export function describeMuscle(id: MuscleId, value: Reading): string {
  if (value === null) return `${LABELS[id]}: sin dato`;
  if (value === 0) return `${LABELS[id]}: 0 series (descanso explícito)`;
  return `${LABELS[id]}: ${formatSets(value)}`;
}

const MODES: readonly VolumeMode[] = ["direct", "countable"];
const MODE_HELP: Record<VolumeMode, string> = {
  direct: "Series directas: lo anotado a mano más los ejercicios que tienen el grupo como principal.",
  countable:
    "Directas más la mitad de las secundarias. Es una convención de recuento, no una equivalencia fisiológica.",
};

interface MapProps {
  /** Volumen por grupo en la vista elegida (`mode`). */
  volume: Volume;
  /** Máximo semanal de esa vista: referencia de la escala de color. */
  max: Reading;
  mode: VolumeMode;
  onMode: (mode: VolumeMode) => void;
  selected: MuscleId;
  onSelect: (id: MuscleId) => void;
}

export function Silhouette({ className, seam }: { className: string; seam?: boolean }) {
  return (
    <g className={className}>
      <ellipse cx={HEAD.cx} cy={HEAD.cy} rx={HEAD.rx} ry={HEAD.ry} />
      <path d={SILHOUETTE_HALF} />
      <path d={SILHOUETTE_HALF} transform={MIRROR} />
      {/* Tapa la línea de un píxel que el suavizado deja entre las dos mitades. */}
      {seam && <rect x="99" y="52" width="2" height="178" />}
    </g>
  );
}

function Figure({
  view,
  volume,
  max,
  mode,
  selected,
  onSelect,
  onPreview,
}: MapProps & { view: MuscleView; onPreview: (id: MuscleId | null) => void }) {
  const hatch = `hatch-${view}`;
  return (
    <figure className="min-w-0 flex-1">
      <figcaption className="label mb-2 text-center">{VIEW_LABELS[view]}</figcaption>
      <svg
        viewBox={VIEW_BOX}
        className="body-map mx-auto max-w-[17rem]"
        role="group"
        aria-label={`Mapa corporal, ${VIEW_LABELS[view].toLowerCase()}, ${VOLUME_MODE_LABELS[mode]}`}
      >
        <defs>
          <pattern
            id={hatch}
            width="4.5"
            height="4.5"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <rect className="hatch-bg" width="4.5" height="4.5" />
            <line className="hatch-line" x1="0" y1="0" x2="0" y2="4.5" />
          </pattern>
        </defs>

        {/* Dos pasadas: contorno con trazo y, encima, relleno liso que tapa las costuras
            interiores (eje de simetría, unión cabeza-cuello). */}
        <g aria-hidden="true">
          <Silhouette className="body-outline" />
          <Silhouette className="body-shape" seam />
        </g>

        {ZONES[view].map((zone) => {
          const value = volume[zone.id];
          const level = intensity(value, max);
          const isSelected = selected === zone.id;
          const fill = level === "unset" ? `url(#${hatch})` : undefined;
          const shapes = (
            <>
              <path d={zone.d} fill={fill} />
              {zone.mirror && <path d={zone.d} fill={fill} transform={MIRROR} />}
            </>
          );
          const shared = {
            className: "zone",
            "data-level": level,
            "data-selected": isSelected,
            onClick: () => onSelect(zone.id),
            onPointerEnter: () => onPreview(zone.id),
            onPointerLeave: () => onPreview(null),
          };
          // Zona de apoyo: el botón accesible de este grupo está en la otra vista.
          if (zone.secondary) {
            return (
              <g key={zone.id} {...shared} aria-hidden="true">
                {shapes}
              </g>
            );
          }
          return (
            <g
              key={zone.id}
              {...shared}
              role="button"
              tabIndex={0}
              aria-pressed={isSelected}
              aria-label={describeMuscle(zone.id, value)}
              onFocus={() => onPreview(zone.id)}
              onBlur={() => onPreview(null)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onSelect(zone.id);
                }
              }}
            >
              {shapes}
            </g>
          );
        })}

        <g aria-hidden="true">
          {DETAILS[view].map((detail) => (
            <g key={detail.d} className="body-detail">
              <path d={detail.d} />
              {detail.mirror && <path d={detail.d} transform={MIRROR} />}
            </g>
          ))}
        </g>
      </svg>
    </figure>
  );
}

function Legend({ max }: { max: Reading }) {
  const scale = intensityScale(max);
  return (
    <div>
      <p className="label mb-2" id="legend-title">
        Leyenda
      </p>
      <ul aria-labelledby="legend-title" className="flex flex-wrap gap-x-4 gap-y-2 text-xs text-fg-soft">
        <li className="flex items-center gap-1.5">
          <span className="swatch" data-level="unset" aria-hidden="true" />
          Sin registrar
        </li>
        <li className="flex items-center gap-1.5">
          <span className="swatch" data-level="zero" aria-hidden="true" />0 explícito
        </li>
        {scale.map((range) => (
          <li key={range.level} className="flex items-center gap-1.5">
            <span className="swatch" data-level={range.level} aria-hidden="true" />
            <span className="num">
              {range.from === null
                ? "—"
                : range.from === range.to
                  ? formatReading(range.from)
                  : `${formatReading(range.from)}–${formatReading(range.to)}`}
            </span>
            <span className="sr-only">
              {range.from === null ? "sin valores posibles" : "series"}, tramo {range.level} de 5
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-fg-soft">
        {scale.length > 0
          ? `Cinco tramos relativos al grupo con más volumen de la semana (${formatSets(max)}).`
          : "La escala de color aparece en cuanto un grupo tenga series registradas."}
      </p>
    </div>
  );
}

export function BodyMap(props: MapProps) {
  const { volume, max, mode, onMode, selected, onSelect } = props;
  const [preview, setPreview] = useState<MuscleId | null>(null);
  const shown = preview ?? selected;

  return (
    <section aria-labelledby="map-title" className="panel p-4 sm:p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="map-title" className="text-xl font-semibold">
          Mapa de volumen
        </h2>
        <p className="text-sm text-fg-soft">Toca un músculo para editarlo</p>
      </div>

      <div role="group" aria-label="Qué series cuenta el mapa" className="mt-3 grid grid-cols-2 gap-2">
        {MODES.map((option) => (
          <button
            key={option}
            type="button"
            className="chip justify-center text-center"
            aria-pressed={mode === option}
            onClick={() => onMode(option)}
          >
            {VOLUME_MODE_LABELS[option]}
          </button>
        ))}
      </div>
      <p className="mt-2 text-xs leading-snug text-fg-soft" aria-live="polite">
        {MODE_HELP[mode]}
      </p>

      <div className="mt-4 flex items-start gap-2 sm:gap-6">
        <Figure view="front" {...props} onPreview={setPreview} />
        <Figure view="back" {...props} onPreview={setPreview} />
      </div>

      {/* Lectura rápida del músculo bajo el cursor; decorativa: cada zona ya se nombra sola. */}
      <p aria-hidden="true" className="num mt-3 text-center text-sm text-fg-soft">
        <span className="font-semibold text-fg">{LABELS[shown]}</span>
        {" · "}
        {formatSets(volume[shown])}
      </p>

      <div className="mt-5 border-t border-[color:var(--panel-border)] pt-4">
        <Legend max={max} />
      </div>

      <div className="mt-5 border-t border-[color:var(--panel-border)] pt-4">
        <p className="label mb-2" id="groups-title">
          Los 15 grupos
        </p>
        <ul aria-labelledby="groups-title" className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {MUSCLES.map((muscle) => {
            const value = volume[muscle.id];
            return (
              <li key={muscle.id} className="min-w-0">
                <button
                  type="button"
                  className="chip w-full justify-between"
                  aria-pressed={selected === muscle.id}
                  aria-label={`${describeMuscle(muscle.id, value)}, ${VIEW_LABELS[muscle.view].toLowerCase()}`}
                  onClick={() => onSelect(muscle.id)}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="swatch" data-level={intensity(value, max)} aria-hidden="true" />
                    <span className="truncate">{muscle.label}</span>
                  </span>
                  <span className="num flex-none text-fg-soft">{formatReading(value, "—")}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
