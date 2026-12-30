import { EXERCISES } from "@/lib/training-exercises";
import {
  GOALS, MUSCLES, formatReading, formatSets, shiftWeek, volumeFor, volumeSummary, weekFromInput, weekRangeLabel,
  type WeekData,
} from "@/lib/training-model";

/** La cuenta con método conserva las anotaciones anteriores fuera de la actividad efectiva. */
export function WeeklyNotes({ monday, current, onWeek, notes, ready, activity }: {
  monday: string;
  current: string | null;
  onWeek: (week: string) => void;
  notes?: WeekData;
  ready: boolean;
  activity: React.ReactNode;
}) {
  const previous = shiftWeek(monday, -1), next = shiftWeek(monday, 1);
  const total = notes && volumeSummary(volumeFor(notes, "direct")).total;
  const goals = GOALS.filter(({ id }) => notes &&
    (notes.goals[id].current !== null || notes.goals[id].target !== null));
  return <div className="workspace-tools space-y-4">
    <section className="panel space-y-3 p-4" aria-labelledby="week-title">
      <h2 id="week-title" className="text-xl font-semibold">{weekRangeLabel(monday)}</h2>
      <div className="flex flex-wrap items-end gap-2">
        <button type="button" className="btn" disabled={!previous} onClick={() => previous && onWeek(previous)}>Semana anterior</button>
        <button type="button" className="btn" disabled={!current || current === monday}
          onClick={() => current && onWeek(current)}>Semana actual</button>
        <button type="button" className="btn" disabled={!next} onClick={() => next && onWeek(next)}>Semana siguiente</button>
        <label>Ir al lunes
          <input type="date" className="field num" key={monday} defaultValue={monday} min="2000-01-03" max="2200-12-29"
            step={7} onChange={event => {
              const picked = weekFromInput(event.currentTarget.value);
              if (picked) onWeek(picked);
            }} onBlur={event => { event.currentTarget.value = monday; }} />
        </label>
      </div>
    </section>
    <section className="panel space-y-2 p-4">
      <h2 className="text-xl font-semibold">Actividad de las sesiones</h2>
      {activity}
    </section>
    <section className="panel space-y-2 p-4">
      <h2 id="inspector-title" className="text-xl font-semibold">Anotaciones manuales · Solo lectura</h2>
      <p>Estos datos anteriores no se suman a tus sesiones.</p>
      {ready && (!notes ? <p>Sin anotaciones esta semana.</p> : <>
        <p>{total == null ? "Sin series anotadas" : formatSets(total) + " anotadas"}</p>
        <ul>{MUSCLES.map(({ id, label }) => notes.volume[id] !== null &&
          <li key={id}>{label} · {formatSets(notes.volume[id])}</li>)}</ul>
        <ul id="exercises-title">{EXERCISES.map(({ id, name }) => notes.exercises[id] !== undefined &&
          <li key={id}>{name} · {formatSets(notes.exercises[id]!)}</li>)}</ul>
        {goals.length > 0 && <>
          <h3 id="balance-title" className="font-semibold">Pilares</h3>
          <ul>{goals.map(({ id, label }) =>
            <li key={id}>{label} · {formatReading(notes.goals[id].current)} · Meta {formatReading(notes.goals[id].target)}</li>)}</ul>
        </>}
      </>)}
    </section>
  </div>;
}
