import { useState } from "react";
import type { TimeBudget } from "@/lib/method/contracts";
import { dayTiming, type PersonalTiming, usefulMinutes } from "@/lib/method/time";
import { validBudget } from "@/lib/method/validation";
import { budgetText } from "./model";
import { Action, focusField, numberOf } from "./ui";
import s from "./Method.module.css";

const timingLabels = {
  warmupSec: "Calentamiento general al empezar",
  warmupSetSec: "Cada serie de aproximación",
  workSetSec: "Cada serie de trabajo por repeticiones",
  stationChangeSec: "Cada cambio de ejercicio",
  openRestSec: "Cada descanso sin duración fijada",
};
type Pace = keyof PersonalTiming;
const fields = Object.keys(timingLabels) as Pace[];

export function durationText(seconds: number) {
  if (seconds < 60) return seconds + " s";
  const rest = seconds % 60;
  return Math.floor(seconds / 60) + " min" + (rest ? " " + rest + " s" : "");
}

type Duration = ReturnType<typeof dayTiming>;

export function TimeSummary({ values, budget }: { values: Duration[]; budget?: TimeBudget | null }) {
  const [first] = values;
  if (!first) return null;
  const available = first.usefulMinutes;
  const unknown = values.some(v => v.missing.length);
  const estimate = values.length === 1 && first.estimatedSec;
  return <div className={s.group}>
    <p className={s.accent}>{available === null ? budgetText(budget) : available + " min disponibles"}
      {unknown ? " · Falta conocer tu ritmo" : estimate ? " · Duración orientativa de " + durationText(estimate) : null}</p>
    {values.every(v => v.fit === "fits") && <p>Encaja con los tiempos que has indicado.</p>}
  </div>;
}

export function Timing({ value: v, budget, detailOnly }: {
  value: Duration; budget?: TimeBudget | null; detailOnly?: boolean;
}) {
  function part(key: Pace) {
    const known = v.parts[key === "openRestSec" ? "restSec" : key];
    if (!v.missing.includes(key)) return known ? durationText(known) : "Sin tiempo añadido";
    return known ? durationText(known) + " conocidos, falta una parte" : "Por estimar";
  }
  return <div className={s.group}>
    {!detailOnly && <TimeSummary values={[v]} budget={budget}/>}
    {!detailOnly && v.fit === "over" && <p className={s.alert}>Supera el tiempo disponible.</p>}
    <details><summary>Desglose del tiempo</summary>
      {budget && <p>{budgetText(budget)}</p>}
      {v.minimumSec > 0 && <strong>{v.estimatedSec === null ? "Mínimo conocido" : "Duración orientativa"} · {durationText(v.minimumSec)}</strong>}
      {v.missing.length > 0 && <p className={s.muted}>Falta estimar {v.missing.map(key =>
        timingLabels[key].toLocaleLowerCase("es")).join(", ")}.</p>}
      {v.fit === "unknown" && v.maxMarginSec !== null &&
        <p>Margen máximo pendiente de repartir · {durationText(v.maxMarginSec)}</p>}
      <p>Calentamiento · {part("warmupSec")}<br/>Aproximaciones · {part("warmupSetSec")}<br/>
        Trabajo · {part("workSetSec")}<br/>Cambios · {part("stationChangeSec")}<br/>
        Descansos · {part("openRestSec")}</p>
      <p className={s.muted}>Solo se suman los tiempos conocidos. Después de la última serie no se cuenta descanso.</p>
    </details>
  </div>;
}

export function PersonalPace({ timing, update }: { timing: PersonalTiming; update: (next: PersonalTiming) => void }) {
  const [error, setError] = useState("");
  return <details>
    <summary>Afinar tiempos en segundos</summary>
    <form className={s.group} onSubmit={event => {
      event.preventDefault();
      const form = event.currentTarget;
      const data = new FormData(form);
      const next: PersonalTiming = {};
      for (const key of fields) {
        const n = numberOf(String(data.get(key)));
        if (n === null) continue;
        if (!Number.isSafeInteger(n) || n < 0 || (!n && (key === "workSetSec" || key === "warmupSetSec"))) {
          focusField(form, key);
          setError("Usa segundos enteros. Cada serie debe durar al menos un segundo.");
          return;
        }
        next[key] = n;
      }
      setError("");
      update(next);
    }}>
      <p>Opcional. Deja en blanco lo que desconozcas. Estos tiempos solo afinan la estimación de esta visita.</p>
      {fields.map(key => <label key={key}>{timingLabels[key]} (s)
        <input name={key} inputMode="numeric" defaultValue={timing[key]} onChange={event =>
          event.target.removeAttribute("aria-invalid")} /></label>)}
      <p role="status">{error}</p>
      <Action type="submit">Actualizar estimación</Action>
    </form>
  </details>;
}

export interface TimeInput {
  total: string;
  includes: string;
  changing: string;
}

export function timeInput(budget?: TimeBudget | null): TimeInput {
  return {
    total: budget ? String(budget.declaredMinutes) : "",
    includes: budget?.changingRoomMinutes == null ? "" : budget.changingRoomMinutes ? "yes" : "no",
    changing: budget?.changingRoomMinutes ? String(budget.changingRoomMinutes) : "",
  };
}

export function parseBudget(time: TimeInput) {
  const total = numberOf(time.total);
  const changing = time.includes === "no" ? 0 : numberOf(time.changing);
  const budget = { declaredMinutes: total, changingRoomMinutes: changing };
  if (!total || !Number.isSafeInteger(total) || total < 0) return { field: "total", message: "Indica los minutos totales." };
  if (!time.includes) return { field: "includes", message: "Elige una opción para continuar" };
  if (changing === null || (time.includes === "yes" && !changing) || !validBudget(budget)) {
    return { field: "changing", message: "Indica los minutos de vestuario incluidos en el total." };
  }
  return { budget };
}

export function BudgetFields({ value, update }: { value: TimeInput; update: (v: TimeInput) => void }) {
  const parsed = parseBudget(value);
  return <div className={s.group}>
    <label>Minutos totales<input name="total" inputMode="numeric" value={value.total}
      onChange={e => update({ ...value, total: e.target.value })}/></label>
    <fieldset className={s.group}><legend>¿Has incluido el vestuario?</legend>
      <div className={s.row}>{["yes", "no"].map(choice => <label className={s.choice} key={choice}>
        <input type="radio" name="includes" checked={value.includes === choice}
          onChange={() => update({ ...value, includes: choice })}/>{choice === "yes" ? "Sí" : "No"}</label>)}</div>
    </fieldset>
    {value.includes === "yes" && <label>Minutos de vestuario<input name="changing" inputMode="numeric" value={value.changing}
      onChange={e => update({ ...value, changing: e.target.value })}/></label>}
    {parsed.budget && <strong className={s.accent}>{usefulMinutes(parsed.budget)} minutos útiles</strong>}
  </div>;
}
