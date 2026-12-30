import { useState, useSyncExternalStore } from "react";
import Image from "next/image";
import { Pause, Play } from "lucide-react";

import { EQUIPMENT_LABELS, exerciseById } from "@/lib/training-exercises";
import type { ExerciseId } from "@/lib/training-exercises";
import { MUSCLES } from "@/lib/training-model";
import type { MuscleId } from "@/lib/training-model";

const MOTION_QUERY = "(prefers-reduced-motion: reduce)";
const readReducedMotion = () => window.matchMedia(MOTION_QUERY).matches;

function subscribeMotion(notify: () => void) {
  const media = window.matchMedia(MOTION_QUERY);
  media.addEventListener("change", notify);
  return () => media.removeEventListener("change", notify);
}

const views = { pectoral: "Pectoral", triceps: "Tríceps" } as const;
type View = keyof typeof views;

function BenchPress({ stillWhenReduced }: { stillWhenReduced: boolean }) {
  const reduced = useSyncExternalStore(subscribeMotion, readReducedMotion, () => true);
  const [view, setView] = useState<View>("pectoral");
  const [motion, setMotion] = useState<boolean | null>(null);
  const [failed, setFailed] = useState<Set<string>>(() => new Set());
  const base = `/technique/press-banca-${view}`;
  const animated = `${base}.webp`;
  const fixed = stillWhenReduced && reduced;
  const playing = !fixed && (motion ?? !reduced) && !failed.has(animated);
  const src = playing ? animated : `${base}-still.webp`;
  const label = views[view];

  return (
    <>
      <div className="s2s-muscles" role="group" aria-label="Músculo destacado">
        {(Object.keys(views) as View[]).map((muscle) => (
          <button type="button" key={muscle} aria-pressed={view === muscle} onClick={() => setView(muscle)}>
            {views[muscle]}
          </button>
        ))}
      </div>
      <div className="s2s-athlete">
        {failed.has(src) ? (
          <p role="status">No se ha podido cargar la ilustración.</p>
        ) : (
          <Image
            key={src}
            src={src}
            width={650}
            height={520}
            unoptimized
            alt={`Press de banca con barra. ${label} resaltado en rojo.`}
            onError={() => setFailed((current) => new Set(current).add(src))}
          />
        )}
      </div>
      <div className="s2s-legend" data-static={fixed || failed.has(animated) || undefined}>
        <strong>{label}</strong> <span aria-hidden>·</span>
        {fixed ? <span>Vista fija</span> : failed.has(animated) ? (
          <span role="status">Animación no disponible</span>
        ) : (
          <button type="button" onClick={() => setMotion(!playing)}
            aria-label={playing ? "Pausar animación" : "Reproducir animación"}>
            <span>{playing ? "Vista en movimiento" : "Vista fija"}</span>
            {playing ? <Pause aria-hidden /> : <Play aria-hidden />}
          </button>
        )}
      </div>
    </>
  );
}

const muscleName = (id: MuscleId) => MUSCLES.find((muscle) => muscle.id === id)?.label ?? id;

export function Technique({ exerciseId, stillWhenReduced = false }: { exerciseId: ExerciseId; stillWhenReduced?: boolean }) {
  if (exerciseId === "press_banca") return <BenchPress stillWhenReduced={stillWhenReduced} />;
  const exercise = exerciseById(exerciseId);
  return (
    <div className="s2s-overview">
      {exercise && (
        <dl>
          <dt>Músculo principal</dt>
          <dd>{muscleName(exercise.primaryGroup)}</dd>
          <dt>Músculos secundarios</dt>
          <dd>{exercise.secondaryGroups.map(muscleName).join(", ") || "Ninguno"}</dd>
          <dt>Material</dt>
          <dd>{EQUIPMENT_LABELS[exercise.equipment]}</dd>
        </dl>
      )}
      <p>Este ejercicio aún no tiene una demostración en vídeo.</p>
    </div>
  );
}
