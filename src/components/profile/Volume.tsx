import { useCallback, useState } from "react";
import { useMethod } from "@/components/navigation/MethodContext";
import { Silhouette } from "@/components/BodyMap";
import { MIRROR, VIEW_BOX, ZONES } from "@/components/body-map-paths";
import { MUSCLES, weekFromInput, type MuscleId } from "@/lib/training-model";
import { exerciseById } from "@/lib/training-exercises";
import { plannedMap, trainingWindows, volumeDisplay, type MuscleMap } from "@/lib/method/metrics";
import { reviewReasons, type ReviewSignals } from "@/lib/method/progression";
import { RULES } from "@/lib/method/rules";
import { agendaRows, collect, dateLabel, muscleReading, number, today, value } from "./readings";
import { Reading, useRead, useReadingFocus, type Scope } from "./controls";
import css from "./profile.module.css";

const muscles = MUSCLES.map(m => m.id === "pectoral" ? {...m, label:"Pecho"} : m);
const reservationLabels = {active:"En curso", pending:"Por confirmar", conflict:"Conflicto"};
const statusLabels = {available:"Disponible", completed:"Cita cerrada", voided:"Anulada", incomplete:"Registro incompleto"};

function shift(date: string, days: number) {
  const d = new Date(date + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

async function volume({records, valid, state, seen}: Scope, end: string) {
  const period = trainingWindows([], end);
  const from = period.lastSeven.from;
  const to = shift(period.agenda.monday, 6);
  const [current, rows] = await Promise.all([
    value(records.currentPlan()),
    collect(cursor => records.history({from, to, cursor}), valid),
  ]);
  if (!valid()) throw new Error();
  const plan = current.data;
  const appointments = agendaRows(current);
  const agenda = appointments.filter(o => weekFromInput(o.date) === period.agenda.monday);
  const reads = seen.effective(rows, state).filter(row => {
    const id = row.data?.closure.start.occurrenceId;
    return !id || !appointments.some(o => o.id === id && o.status === "voided");
  });
  const incomplete = reads.some(row => row.state === "incomplete") ||
    appointments.some(o => o.status === "incomplete" && (o.date >= from && o.date <= to ||
      reads.some(row => row.data?.closure.start.occurrenceId === o.id)));
  return { plan, frequency:plan?.weeklyFrequency, agenda, target:plannedMap(plan?.days ?? []),
    windows:trainingWindows(reads, end), incomplete };
}

function Avatar({actual, planned, mode, selected, select, list, setList}: {
  actual: MuscleMap; planned: MuscleMap; mode: "Realizada" | "Planificada";
  selected: MuscleId; select: (id: MuscleId) => void;
  list: boolean; setList: (shown: boolean) => void;
}) {
  const map = mode === "Realizada" ? actual : planned;
  const current = muscles.find(m => m.id === selected)!;
  const byVariant = Object.entries(map.byVariant).flatMap(([variant, item]) => {
    const sets = volumeDisplay(item.twelfths[selected]).sets;
    return sets === null ? [] : [exerciseById(variant)?.name + " · " + number(sets)];
  });
  return <>
    <p>El color indica volumen, no recuperación</p>
    <button type="button" aria-expanded={list} onClick={() => setList(!list)}>
      {list ? "Volver al mapa" : "Ver todos los músculos"}
    </button>
    {list ? <ul className={css.tiles}>{muscles.map(({id, label}) =>
      <li key={id} className={css.stack}>
        <button type="button" aria-pressed={id === selected} onClick={() => select(id)}>
          {label} · {muscleReading(id, actual, planned).text}
        </button>
      </li>)}</ul> :
      <div className={css.figures} aria-hidden="true">
        {(["front","back"] as const).map(view =>
          <svg key={view} viewBox={VIEW_BOX}>
            <Silhouette className={css.shape} />
            {ZONES[view].map(zone => {
              const reading = muscleReading(zone.id, actual, planned);
              const shown = mode === "Realizada" ? reading.made : reading.target;
              return <g key={zone.id} className={css.zone} data-selected={zone.id === selected}
                data-level={shown.intensity} onClick={() => select(zone.id)}>
                <title>{muscles.find(m => m.id === zone.id)?.label} · {reading.text}</title>
                <path d={zone.d} />
                {zone.mirror && <path d={zone.d} transform={MIRROR} />}
              </g>;
            })}
          </svg>)}
      </div>}
    <div role="status" aria-atomic="true">
      <h3>{current.label} · {muscleReading(selected, actual, planned).text}</h3>
      <p className={css.muted}>{mode} · {byVariant.join(" · ") || "Sin aportes clasificados"}</p>
    </div>
    <p className={css.muted}>Series equivalentes. El reparto entre músculos es provisional. La escala llega a {RULES["volume.weeklySets"].value.max} series.</p>
  </>;
}

export function Volume() {
  const restore = useReadingFocus();
  const [list, setList] = useState(false);
  const [end, setEnd] = useState(today);
  const [selected, select] = useState<MuscleId>("pectoral");
  const [mode, change] = useState<"Realizada" | "Planificada">("Realizada");
  const query = useRead(useCallback((scope: Scope) => volume(scope, end), [end]), true, "agenda");
  const data = query.data;
  const period = data?.windows;
  const recent = period?.frequency[selected]?.at(-1);
  const expected = data && number(data.target.physicalSets) +
    (data.target.physicalSets === 1 ? " serie prevista" : " series previstas");
  return <div className={css.stack}>
    <div className={css.row}>
      <button type="button" onClick={() => setEnd(shift(end, -7))}>Semana anterior</button>
      <button type="button" onClick={() => setEnd(today())}>Hoy</button>
      <button type="button" onClick={() => setEnd(shift(end, 7))}>Semana siguiente</button>
    </div>
    {(!data || !period) ? <Reading {...query} message="No se ha podido comprobar la agenda y la carga. Tu registro se conserva." /> :
      <section className={css.panel} ref={restore}>
        <h3>Agenda · Semana del {dateLabel(period.agenda.monday)}</h3>
        {!data.incomplete && <p>{number(period.agenda.physicalSets)}
          {period.agenda.physicalSets === 1 ? " serie realizada" : " series realizadas"}</p>}
        {data.agenda.map(({day,date,id,status,reservation}) => <p key={id}>
          {day.weekday == null ? "Fecha sugerida · " : "Fecha fija · "}{dateLabel(date, false)} · {day.name}
          {(status !== "available" || !reservation) && " · " + statusLabels[status]}
          {reservation && " · " + reservationLabels[reservation]}
        </p>)}
        {!data.plan ? <p>Sin plan previsto</p> : data.frequency == null ?
          <p>{expected} al hacer la rutina una vez. Objetivo semanal sin determinar.</p> :
          <p>Objetivo semanal · {data.frequency} {data.frequency === 1 ? "sesión" : "sesiones"} · {expected}</p>}
        <h3>Últimos siete días</h3>
        <p>Del {dateLabel(period.lastSeven.from, false)} al {dateLabel(end)}
          {!data.incomplete && " · " + period.lastSeven.physicalSets +
            (period.lastSeven.physicalSets === 1 ? " serie física" : " series físicas")}</p>
        {data.incomplete ? <p>Falta parte de este registro. Revisa el historial antes de comparar el volumen.</p> :
          <>
            <div className={css.row} role="group" aria-label="Volumen muscular">
              {(["Realizada", "Planificada"] as const).map(option =>
                <button key={option} type="button" aria-pressed={mode === option} onClick={() => change(option)}>{option}</button>)}
            </div>
            <p className={css.muted}>Realizada en los últimos siete días
              {data.plan && (data.frequency == null ? " · Planificada para una ejecución de la rutina" : " · Planificada por semana")}
            </p>
            <Avatar actual={period.lastSeven} planned={data.target} mode={mode} selected={selected}
              select={select} list={list} setList={setList}/>
            {recent && <p>{recent.hoursSincePrevious !== null
              ? number(recent.hoursSincePrevious) + " h entre los dos últimos estímulos relevantes de estos días"
              : "Sin intervalo preciso entre estímulos relevantes en estos días"}</p>}
          </>}
      </section>}
  </div>;
}

async function review({records, valid, state, seen}: Scope) {
  const to = today();
  const [current, rows] = await Promise.all([
    value(records.currentPlan()),
    collect(cursor => records.history({from:shift(to, 1 - 7 * RULES["review.blockWeeks"].value), to, cursor}), valid),
  ]);
  if (!valid()) throw new Error();
  const plan = current.data;
  if (!plan) return {sessions:[] as ReturnType<Scope["seen"]["effective"]>};
  const sessions = seen.effective(rows, state).filter(r => r.state === "completed" &&
    r.data.closure.start.origin.kind === "routine" && r.data.closure.start.origin.plan.planId === plan.plan.planId);
  return {sessions, plan, elapsedWeeks:(Date.now() - Date.parse(plan.acceptedAt)) / 604800000};
}

export function Review() {
  const {go, state} = useMethod();
  const query = useRead(review, true, "agenda");
  const [signals, set] = useState<ReviewSignals>({});
  if (!query.data) return <Reading {...query}/>;
  if (!query.data.plan) return <p>Aún no hay una rutina que revisar.</p>;
  const reasons = reviewReasons({...query.data, ...signals, requested:true});
  return <div className={css.panel}>
    <p>Comprueba cómo te ha ido con esta rutina durante las últimas cuatro semanas. Tus respuestas aquí no cambian el plan.</p>
    <label>Cómo te has sentido
      <select value={signals.fatigue ?? ""} onChange={e => set({...signals, fatigue:e.target.value as ReviewSignals["fatigue"]})}>
        <option value="">Sin indicar</option><option value="difficult_day">Un día difícil</option>
        <option value="local">Fatiga en una zona</option><option value="general">Fatiga general</option>
      </select>
    </label>
    <label className={css.check}><input type="checkbox" checked={!!signals.techniqueConcern}
      onChange={e => set({...signals, techniqueConcern:e.target.checked})}/>Quiero revisar mi técnica</label>
    <label className={css.check}><input type="checkbox" checked={!!signals.reportedPlateau}
      onChange={e => set({...signals, reportedPlateau:e.target.checked})}/>Llevo tres sesiones comparables sin mejorar</label>
    <ul className={css.list} role="status">{reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>
    {state.writable && <button type="button" onClick={() => go("Plan", "plan-revision")}>Revisar rutina en Plan</button>}
  </div>;
}
