"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useMethod } from "@/components/navigation/MethodContext";
import { Reading, Title, Visit, useBack, useRead, type Back, type Scope } from "./controls";
import { dateLabel, number, value } from "./readings";
import { PreferencesPanel, Practice } from "./Practice";
import { History } from "./History";
import { Records } from "./Records";
import { Review, Volume } from "./Volume";
import css from "./profile.module.css";

async function overview({records, valid, state, seen}: Scope) {
  const [profile, habit, page] = await Promise.all([
    value(records.profile()), value(records.habit()), value(records.history()),
  ]);
  if (!valid()) throw new Error();
  const rows = seen.effective(page.items, state);
  const incomplete = rows.some(row => row.state === "incomplete");
  return {profile:profile.data, habit, incomplete, empty:!incomplete && !habit.count &&
    !page.nextCursor && !rows.some(row => row.state === "completed")};
}

function Overview() {
  const {state, go} = useMethod();
  const query = useRead(overview);
  if (!query.data) return <Reading {...query}/>;
  const {profile, habit, empty, incomplete} = query.data;
  const last = habit.dates.slice().sort().at(-1);
  return <section className={css.panel}>
    <h2>{state.guest ? "Perfil de invitado" : "Tu actividad"}</h2>
    {!incomplete && <div>
      <p className={css.value}>{number(habit.count)} {habit.count === 1 ? "día de entreno" : "días de entreno"}</p>
      {last && <p>Último día · {dateLabel(last)}</p>}
      <p className={css.muted}>Cada fecha de inicio cuenta una vez, aunque entrenes varias veces ese día.</p>
    </div>}
    {profile && <div>
      <p>{profile.level === "beginner" ? "Principiante" : "Avanzado"} · {profile.detail === "simple" ? "Vista sencilla" : "Vista detallada"}</p>
      {profile.timeBudget && <p>{profile.timeBudget.declaredMinutes} min disponibles
        {profile.timeBudget.changingRoomMinutes !== null && " · " + profile.timeBudget.changingRoomMinutes + " min de vestuario"}</p>}
      {!!profile.equipment?.length && <p>Material · {profile.equipment.map(item => item.replaceAll("_"," ")).join(", ")}</p>}
    </div>}
    {incomplete ? <>
      <p>Falta parte de este registro</p>
      <button className={css.primary} type="button" onClick={query.retry}>Recuperar</button>
    </> : empty && <>
      <p>Aún no hay sesiones guardadas</p>
      <button type="button" className={css.primary} onClick={() => go("Hoy")}>Ir a Hoy</button>
    </>}
  </section>;
}

const sections = ["Carga muscular", "Historial", "Ejercicios", "Referencias", "Medidas", "Revisión", "Reto de RIR", "Preferencias"] as const;
type Section = typeof sections[number];
type Props = Back & {settings?: ReactNode};

function Profile({settings, bindBack}: Props) {
  const [section, set] = useState<Section>();
  const [activated, mark] = useState(false);
  const opener = useRef<HTMLButtonElement | null>(null);
  const returnTo = useRef<number | null>(null);
  const {state} = useMethod();
  const close = () => set(undefined);
  useBack(section && section !== "Reto de RIR" ? bindBack : undefined, close);
  useLayoutEffect(() => {
    if (!section && opener.current && returnTo.current !== null) {
      opener.current.focus({preventScroll:true});
      window.scrollBy({top:opener.current.getBoundingClientRect().top - returnTo.current, behavior:"instant"});
      returnTo.current = null;
    }
  }, [section]);
  return <div className={css.root}>
    <div className={css.stack} hidden={!!section}>
      {!section && <Overview/>}
      <nav className={css.tiles} aria-label="Consultas y preferencias">
        {sections.map(label => <button key={label} type="button" onClick={e => {
          opener.current = e.currentTarget;
          returnTo.current = e.currentTarget.getBoundingClientRect().top;
          mark(false);
          set(label);
        }}>{label === "Reto de RIR" && activated && state.preferences.practice ? "Práctica activada" : label}</button>)}
      </nav>
    </div>
    {section === "Reto de RIR" ? <Practice bindBack={bindBack} close={active => {mark(active); close();}}/> :
      section && <section className={css.stack}>
        <Title>{section}</Title>
        <button type="button" onClick={close}>Volver al perfil</button>
        {section === "Carga muscular" && <Volume/>}
        {section === "Historial" && <History bindBack={bindBack}/>}
        {section === "Ejercicios" && <History bindBack={bindBack} timeline/>}
        {section === "Medidas" && <Records measure bindBack={bindBack}/>}
        {section === "Referencias" && <Records measure={false} bindBack={bindBack}/>}
        {section === "Revisión" && <Review/>}
        {section === "Preferencias" && <PreferencesPanel/>}
      </section>}
    {(!section || section === "Preferencias") && settings}
  </div>;
}

export function MethodProfileView(props: Props) {
  const {state, client, view, target, go} = useMethod();
  if (!client.current() || view !== "Perfil") return null;
  if (state.status === "loading") return <p>Cargando tu historial</p>;
  if (state.status === "blocked") return <div className={css.stack}>
    <Reading failed retry={() => void client.refresh()}/>
  </div>;
  if (!client.records || !state.readable) return <>{props.settings}</>;
  // Desde Hoy, P5 enfoca el destino y conserva la vuelta. Solo el detalle
  // y sus diálogos añaden capas internas a la pila de esta visita.
  return <Visit>{target === "perfil-historial" ?
    <section className={css.root + " " + css.stack}>
      <h2 id="perfil-historial" tabIndex={-1}>Historial</h2>
      <button type="button" onClick={() => go("Perfil")}>Volver al perfil</button>
      <History bindBack={props.bindBack}/>
    </section> : <Profile {...props}/>}</Visit>;
}
