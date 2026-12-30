import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useMethod } from "@/components/navigation/MethodContext";
import { Silhouette } from "@/components/BodyMap";
import { MIRROR, VIEW_BOX, ZONES, type ZoneShape } from "@/components/body-map-paths";
import { INTENSITY_LEVELS, MUSCLES, weekFromInput, type MuscleId } from "@/lib/training-model";
import { exerciseById } from "@/lib/training-exercises";
import { plannedMap, trainingWindows, volumeDisplay, type MuscleMap } from "@/lib/method/metrics";
import { reviewReasons, type ReviewSignals } from "@/lib/method/progression";
import { RULES } from "@/lib/method/rules";
import { agendaRows, collect, dateLabel, leadingMuscle, muscleReading, number, today, value } from "./readings";
import { historyError, Reading, Sheet, useRead, type Back, type Scope } from "./controls";
import css from "./profile.module.css";

const muscles = MUSCLES.map(m => m.id === "pectoral" ? {...m, label:"Pecho"} : m);
const reservationLabels = {active:"En curso", pending:"Por confirmar", conflict:"Conflicto"};
const statusLabels = {available:"Disponible", completed:"Cita cerrada", voided:"Anulada", incomplete:"Registro incompleto"};

function Outline({zone}: {zone: ZoneShape}) {
  return <>
    <path d={zone.d}/>
    {zone.mirror && <path d={zone.d} transform={MIRROR}/>}
  </>;
}

function shift(date: string, days: number) {
  const d = new Date(date + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

async function calendar({records}: Scope) {
  const current = await value(records.currentPlan());
  const plan = current.data;
  return {plan, appointments:agendaRows(current), target:plan ? plannedMap(plan.days) : undefined};
}

async function activity({records, valid, state, seen}: Scope, end: string) {
  const period = trainingWindows([], end);
  const from = period.lastSeven.from;
  const to = shift(period.agenda.monday, 6);
  const rows = await collect(cursor => records.history({from, to, cursor}), valid);
  if (!valid()) throw new Error();
  return seen.effective(rows, state);
}

export function useVolume(ready: boolean, defer: boolean) {
  const [end, setEnd] = useState(today);
  const schedule = useRead(calendar, ready, "calendar");
  const history = useRead(useCallback((scope: Scope) => activity(scope, end), [end]), ready, "activity", defer);
  const data = useMemo(() => {
    const {plan, target, appointments = []} = schedule.data ?? {};
    const monday = weekFromInput(end);
    const agenda = appointments.filter(o => weekFromInput(o.date) === monday);
    const rows = history.data?.filter(row => {
      const id = row.data?.closure.start.occurrenceId;
      return !id || !appointments.some(o => o.id === id && o.status === "voided");
    });
    const windows = rows && trainingWindows(rows, end);
    const incomplete = rows?.some(row => row.state === "incomplete") ||
      (windows && appointments.some(o => o.status === "incomplete" &&
        (o.date >= windows.lastSeven.from && o.date <= shift(windows.agenda.monday, 6) ||
          rows?.some(row => row.data?.closure.start.occurrenceId === o.id))));
    return {plan, target, agenda, incomplete, windows:incomplete ? undefined : windows};
  }, [end, schedule.data, history.data]);
  return {end, setEnd, schedule, history, ...data};
}

type VolumeData = ReturnType<typeof useVolume>;
type Mode = "Realizada" | "Planificada";
type SheetName = "Series por músculo" | "Cómo se cuenta";

function Contributions({map, selected}: {map: MuscleMap; selected: MuscleId}) {
  return Object.entries(map.byVariant).map(([variant, item]) => {
    const sets = volumeDisplay(item.twelfths[selected]).sets;
    return sets === null ? null : <p key={variant}>{exerciseById(variant)?.name} · {number(sets)}</p>;
  });
}

function Explanation({data, mode, selected}: {data: VolumeData; mode: Mode; selected: MuscleId}) {
  const {end, setEnd, windows, plan, target, agenda, schedule, history} = data;
  const map = mode === "Realizada" ? windows?.lastSeven : target;
  const recent = windows?.frequency[selected]?.at(-1);
  const expected = target && number(target.physicalSets) +
    (target.physicalSets === 1 ? " serie prevista" : " series previstas");
  return <>
    <p>Contamos series equivalentes. Una serie física puede trabajar varios músculos.
      Las aportaciones indirectas son parciales y el reparto es provisional.</p>
    <p>Las aproximaciones no suman volumen.</p>
    <p>Cada fecha de inicio cuenta como un solo día de entreno, aunque guardes varias sesiones</p>
    {map && <div>
      <h3>{muscles.find(m => m.id === selected)?.label} · {mode}</h3>
      <Contributions map={map} selected={selected}/>
    </div>}
    <div className={css.row}>
      <button type="button" onClick={() => setEnd(shift(end, -7))}>Semana anterior</button>
      <button type="button" onClick={() => setEnd(today())}>Hoy</button>
      <button type="button" onClick={() => setEnd(shift(end, 7))}>Semana siguiente</button>
    </div>
    {data.incomplete ? <p>Falta parte de este registro</p> : !windows ? <Reading {...history}/> :
      <div role="status">
        <h3>Últimos siete días</h3>
        <p>Del {dateLabel(windows.lastSeven.from, false)} al {dateLabel(end)} · {windows.lastSeven.physicalSets}
          {windows.lastSeven.physicalSets === 1 ? " serie física" : " series físicas"}</p>
        {recent && <p>{recent.hoursSincePrevious !== null
          ? number(recent.hoursSincePrevious) + " h entre los dos últimos estímulos relevantes de estos días"
          : "Sin intervalo preciso entre estímulos relevantes en estos días"}</p>}
        <h3>Agenda · Semana del {dateLabel(windows.agenda.monday)}</h3>
        <p>{number(windows.agenda.physicalSets)}{windows.agenda.physicalSets === 1 ? " serie realizada" : " series realizadas"}</p>
      </div>}
    {!schedule.data ? <Reading {...schedule} pending="Consultando la rutina" message="No se ha podido comprobar la agenda."/> :
      !plan ? <p>Sin plan previsto</p> : <>
        {plan.weeklyFrequency == null ?
          <p>{expected} al hacer la rutina una vez. Objetivo semanal sin determinar.</p> :
          <p>Objetivo semanal · {plan.weeklyFrequency} {plan.weeklyFrequency === 1 ? "sesión" : "sesiones"} · {expected}</p>}
        {agenda.map(({day,date,id,status,reservation}) => <p key={id}>
          {day.weekday == null ? "Fecha sugerida · " : "Fecha fija · "}{dateLabel(date, false)} · {day.name}
          {(status !== "available" || !reservation) && " · " + statusLabels[status]}
          {reservation && " · " + reservationLabels[reservation]}
        </p>)}
      </>}
  </>;
}

export function Volume({data, bindBack, empty, detailed, recover}: Back & {
  data: VolumeData; empty: boolean; detailed: boolean; recover: (button: HTMLButtonElement) => void;
}) {
  const {go} = useMethod();
  const [sheet, show] = useState<SheetName>();
  const [choice, select] = useState<MuscleId>();
  const [mode, change] = useState<Mode>("Realizada");
  const [announcement, announce] = useState<"period" | "muscle">();
  const heading = useRef<HTMLHeadingElement>(null);
  const activeMode = useRef<HTMLButtonElement>(null);
  const focusReading = useRef(false);
  const hatch = useId();
  const {history, schedule, windows, target, plan, incomplete, end} = data;
  const actual = windows?.lastSeven;
  const performed = mode === "Realizada";
  const map = performed ? actual : target;
  const period = plan?.weeklyFrequency == null ? "routine" :
    actual && actual.from === windows?.agenda.monday && actual.from === weekFromInput(today()) ? "same" : "week";
  const periodLabel = performed ? (end === today() ? "Últimos 7 días" : "7 días hasta el " + dateLabel(end)) :
    !plan ? "Rutina" : period === "routine" ? "Una ejecución de la rutina" : "Semana de la rutina";
  const selected = choice ?? (map ? leadingMuscle(map, performed ? target : undefined) : muscles[0].id);
  // Solo fijar la selección inicial cuando hay una cifra o se ha resuelto la previsión.
  if (!choice && map && (map.physicalSets || schedule.data || schedule.failed)) select(selected);
  const index = muscles.findIndex(m => m.id === selected);
  const read = (id: MuscleId) => muscleReading(id, actual, target, period);
  function tone(id: MuscleId) {
    const reading = read(id);
    const {intensity} = performed ? reading.made : reading.target;
    return intensity === "unset" && map?.physicalSets ? "unclassified" : intensity;
  }
  const paint = (level: ReturnType<typeof tone>) => ({
    "data-level":level, fill:level === "unclassified" ? "url(#" + hatch + ")" : undefined,
  });
  const sample = (level: ReturnType<typeof tone>) => <svg aria-hidden="true" className={css.sample}>
    <rect width="100%" height="100%" {...paint(level)}/>
  </svg>;
  const currentTone = tone(selected);
  const label = (id: MuscleId) => muscles.find(m => m.id === id)!.label + " · " + read(id).text;
  const problem = performed ? history.failed : schedule.failed;
  const missing = !performed && schedule.data && !plan;
  const message = problem ? (performed ? historyError : "No se ha podido cargar tu rutina.") :
    performed && incomplete ? "Falta parte de este registro" : missing ? "Sin plan previsto" :
    !map ? (performed ? "Cargando tu historial" : "Consultando la rutina") : "";
  function pick(id: MuscleId) {
    select(id);
    announce("muscle");
  }
  useLayoutEffect(() => {
    if (!sheet && focusReading.current) {
      focusReading.current = false;
      heading.current?.focus();
    }
  }, [sheet]);
  return <section className={css.volume} aria-label="Volumen muscular">
    <div className={css.toggle} role="group" aria-label="Volumen muscular">
      {(["Realizada", "Planificada"] as const).map(option =>
        <button key={option} type="button" ref={mode === option ? activeMode : undefined}
          aria-label={option} aria-pressed={mode === option} onClick={() => {
          if (option !== mode) {
            change(option);
            announce("period");
          }
        }}>{option}</button>)}
    </div>
    <p className={css.period}>{periodLabel}</p>
    <div className={css.figures} aria-hidden="true">
      {(["front","back"] as const).map(view =>
        <figure key={view}>
          <svg viewBox={VIEW_BOX}>
            {view === "front" && <defs>
              <pattern id={hatch} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <rect width="6" height="6" fill="var(--zone-unset-bg)"/>
                <rect width="2" height="6" fill="var(--zone-unset-line)"/>
              </pattern>
            </defs>}
            <Silhouette className={css.shape}/>
            {/* El borde exterior va detrás de todos los rellenos para respetar las zonas pequeñas. */}
            {ZONES[view].map(zone => <g key={zone.id} className={css.halo} data-level={tone(zone.id)}
              data-active={!!map && zone.id === selected}>
              <Outline zone={zone}/>
            </g>)}
            {ZONES[view].map(zone => {
              return <g key={zone.id} className={css.zone} data-selected={!!map && zone.id === selected}
                {...paint(tone(zone.id))} onClick={() => {if (map) pick(zone.id);}}>
                {map && <title>{label(zone.id)}</title>}
                <Outline zone={zone}/>
              </g>;
            })}
            {map && ZONES[view].map(zone => zone.id === selected &&
              <g key={zone.id} className={css.selection} data-level={currentTone}>
                <Outline zone={zone}/>
                <g><Outline zone={zone}/></g>
              </g>)}
          </svg>
          <figcaption>{view === "front" ? "Frente" : "Espalda"}</figcaption>
        </figure>)}
    </div>
    <div className={css.muscle}>
      <button type="button" aria-label="Anterior" aria-disabled={!map}
        onClick={() => {if (map) pick(muscles[(index + muscles.length - 1) % muscles.length].id);}}>‹</button>
      <h3 tabIndex={-1} ref={heading}>{map ? <>
        {muscles[index].label}<span>{read(selected).text}</span>
      </> : <span role="status">{message}</span>}</h3>
      <button type="button" aria-label="Siguiente" aria-disabled={!map}
        onClick={() => {if (map) pick(muscles[(index + 1) % muscles.length].id);}}>›</button>
    </div>
    <span className={css.sr} role="status" aria-atomic="true">{map && announcement &&
      (announcement === "period" ? periodLabel : label(selected))}</span>
    {problem ? <button type="button" onClick={() => {
      activeMode.current?.focus();
      if (performed) history.retry();
      else schedule.retry();
    }}>Reintentar</button> :
      performed && incomplete ? <button type="button" onClick={e => recover(e.currentTarget)}>Recuperar</button> :
      missing ? <button type="button" onClick={() => go("Plan")}>Preparar rutina</button> :
      performed && actual && !actual.physicalSets && <div>
        <p>{empty ? "Aún no hay sesiones guardadas" : "Sin series de trabajo en estos 7 días"}</p>
        {empty && <button type="button" onClick={() => go("Hoy")}>Ir a Hoy</button>}
      </div>}
    <div className={css.scale} aria-hidden="true">
      {INTENSITY_LEVELS.map(level => <span key={level} data-current={currentTone === level}>{sample(level)}</span>)}
      <span>{RULES["volume.weeklySets"].value.max}+ series</span>
    </div>
    {typeof currentTone === "number" && <p>Nivel de volumen {currentTone} de {INTENSITY_LEVELS.length}</p>}
    <p className={css.muted}>El color indica volumen, no recuperación</p>
    <ul className={css.key}>
      <li>{sample("zero")}<span>0 series · Sin aporte de trabajo</span></li>
      <li>{sample("unclassified")}<span>Sin clasificar · No podemos atribuir el volumen a este músculo</span></li>
      <li>{sample("unset")}<span>Sin datos · Falta una referencia para mostrar la cifra</span></li>
    </ul>
    {detailed && map && map.twelfths[selected] !== null && <section className={css.panel}>
      <h3>Aporte a {muscles[index].label} · {periodLabel}</h3>
      <p className={css.muted}>Series equivalentes por ejercicio</p>
      <Contributions map={map} selected={selected}/>
    </section>}
    <button type="button" aria-haspopup="dialog" onClick={() => {announce(undefined); show("Series por músculo");}}>
      Ver todos los músculos
    </button>
    <button type="button" aria-haspopup="dialog" onClick={() => show("Cómo se cuenta")}>Cómo se cuenta</button>
    {sheet && <Sheet bindBack={bindBack} title={sheet} onClose={() => show(undefined)}>
      <button type="button" onClick={() => show(undefined)}>Volver al mapa</button>
      {sheet === "Cómo se cuenta" ? <Explanation data={data} mode={mode} selected={selected}/> : <>
        <p>{map ? periodLabel : message}</p>
        <ul className={css.tiles}>{muscles.map(({id, label: name}) =>
          <li key={id} className={css.stack}>
            <button type="button" aria-pressed={id === selected} aria-disabled={!map} onClick={() => {
              if (!map) return;
              focusReading.current = true;
              select(id);
              show(undefined);
            }}>{map ? label(id) : name}</button>
          </li>)}</ul>
      </>}
    </Sheet>}
  </section>;
}

async function review({records, valid, state, seen}: Scope, plan: NonNullable<VolumeData["plan"]>) {
  const to = today();
  const from = shift(to, 1 - 7 * RULES["review.blockWeeks"].value);
  const rows = await collect(cursor => records.history({from, to, cursor}), valid);
  if (!valid()) throw new Error();
  const sessions = seen.effective(rows, state).filter(r => r.state === "completed" &&
    r.data.closure.start.origin.kind === "routine" && r.data.closure.start.origin.plan.planId === plan.plan.planId);
  return {sessions, plan, elapsedWeeks:(Date.now() - Date.parse(plan.acceptedAt)) / 604800000};
}

export function Review({schedule}: Pick<VolumeData, "schedule">) {
  const {go, state} = useMethod();
  const plan = schedule.data?.plan;
  const query = useRead(useCallback((scope: Scope) => review(scope, plan!), [plan]), !!plan);
  const [signals, set] = useState<ReviewSignals>({});
  if (!schedule.data) return <Reading {...schedule} pending="Consultando la rutina" message="No se ha podido cargar tu rutina."/>;
  if (!plan) return <p>Aún no hay una rutina que revisar.</p>;
  if (!query.data) return <Reading {...query}/>;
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
