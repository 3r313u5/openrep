"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useMethod } from "@/components/navigation/MethodContext";
import { useGestureLayout } from "@/components/use-gesture-layout";
import { Reading, Title, Visit, useBack, useRead, type Back, type Scope } from "./controls";
import { dateLabel, number, value } from "./readings";
import { PreferencesPanel, Practice } from "./Practice";
import { ProfileSettings } from "./ProfileSettings";
import { History } from "./History";
import { Records } from "./Records";
import { Review, Volume, useVolume } from "./Volume";
import css from "./profile.module.css";

const profileRead = ({records}: Scope) => value(records.profile());
const habitRead = ({records}: Scope) => value(records.habit());
function useProfile(ready: boolean) {
  return useRead(profileRead, ready, "visit");
}
const sections = ["Historial", "Ejercicios", "Referencias", "Medidas", "Revisar mi rutina"] as const;
type Section = typeof sections[number] | "Ajustes";
type Props = Back & {settings?: ReactNode};

function Settings({settings, bindBack, profile, close}: Props & {
  profile: ReturnType<typeof useProfile>;
  close: () => void;
}) {
  const {state} = useMethod();
  const [practice, open] = useState(false);
  const [activated, mark] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const top = useRef<number | null>(null);
  const {held, onPointerDownCapture} = useGestureLayout();
  // Solo una espera ya visible puede aplazar la aparición de ambos paneles.
  const read = held && !practice && !profile.data?.deleted ? undefined : profile.data;
  const waiting = !practice && state.status === "ready" && state.readable && !profile.failed && !read;
  const data = read?.data;
  useLayoutEffect(() => {
    if (!practice && top.current !== null && opener.current) {
      opener.current.focus({preventScroll:true});
      window.scrollBy({top:opener.current.getBoundingClientRect().top - top.current, behavior:"instant"});
      top.current = null;
    }
  }, [practice]);
  return <>
    <div hidden={practice} onPointerDownCapture={waiting ? onPointerDownCapture : undefined}>
      <section className={css.stack}>
        <Title>Ajustes</Title>
        <button type="button" onClick={close}>Volver al perfil</button>
        <ProfileSettings {...profile} data={read} bindBack={bindBack}/>
        {data && (data.timeBudget || !!data.equipment?.length) && <div className={css.panel}>
            {data.timeBudget && <p>{data.timeBudget.declaredMinutes} min disponibles
              {data.timeBudget.changingRoomMinutes !== null && " · " + data.timeBudget.changingRoomMinutes + " min de vestuario"}</p>}
            {!!data.equipment?.length && <p>Material · {data.equipment.map(item => item.replaceAll("_"," ")).join(", ")}</p>}
          </div>}
        <PreferencesPanel/>
        <button ref={opener} type="button" onClick={e => {
          top.current = e.currentTarget.getBoundingClientRect().top;
          open(true);
        }}>{activated && state.preferences.practice ? "Práctica activada" : "Reto de RIR"}</button>
      </section>
      {settings}
    </div>
    {practice && <Practice bindBack={bindBack} close={active => {mark(active); open(false);}}/>}
  </>;
}

function Profile({settings, bindBack}: Props) {
  const [section, set] = useState<Section>();
  const origin = useRef<{button: HTMLButtonElement; top: number} | null>(null);
  const {state, client} = useMethod();
  const ready = state.status === "ready" && state.readable && !!client.records;
  const profile = useProfile(ready);
  const habit = useRead(habitRead, ready);
  const volume = useVolume(ready, section === "Historial" || section === "Ejercicios" || section === "Revisar mi rutina");
  const last = habit.data?.dates.slice().sort().at(-1);
  const level = profile.data?.data?.level;
  const incomplete = volume.incomplete;
  const empty = !incomplete && habit.data?.count === 0 && !!volume.history.data &&
    !volume.history.data.some(row => row.state === "completed");
  const open = (next: Section, button: HTMLButtonElement) => {
    origin.current = {button, top:button.getBoundingClientRect().top};
    set(next);
  };
  const close = () => set(undefined);
  useBack(section ? bindBack : undefined, close);
  useLayoutEffect(() => {
    if (!section && origin.current) {
      const {button, top} = origin.current;
      const field = button.isConnected ? button : document.getElementById("perfil-titulo");
      if (field) {
        field.focus({preventScroll:true});
        window.scrollBy({top:field.getBoundingClientRect().top - top, behavior:"instant"});
      }
      origin.current = null;
    }
  }, [section]);
  return <div className={css.root}>
    <div className={css.stack + " " + css.home} hidden={!!section}>
      <header className={css.heading}>
        <div>
          <h2 id="perfil-titulo" data-view-title tabIndex={-1}>Perfil</h2>
          <p>{state.guest ? "Invitado" : "Cuenta"}{level && (level === "beginner" ? " · Principiante" : " · Avanzado")}</p>
        </div>
        <button type="button" onClick={e => open("Ajustes", e.currentTarget)}>Ajustes</button>
      </header>
      {state.status === "blocked" ? <Reading failed retry={() => void client.refresh()}/> : <>
        <Volume data={volume} bindBack={bindBack} empty={empty} detailed={profile.data?.data?.detail === "detailed"}
          recover={button => open("Historial", button)}/>
        <nav className={css.links} aria-label="Consultas">
          {sections.map(label => <button key={label} type="button" aria-label={label}
            aria-describedby={label === "Historial" ? "perfil-habito" : undefined}
            onClick={e => open(label, e.currentTarget)}>
            {label}{label === "Medidas" && <span>Opcionales</span>}
            {label === "Historial" && <span id="perfil-habito">
              {incomplete ? "Registros por recuperar" : volume.history.data && habit.data && <>
                <span>{number(habit.data.count)} {habit.data.count === 1 ? "día de entreno" : "días de entreno"}</span>
                {last && <span>Último día · {dateLabel(last)}</span>}
              </>}
            </span>}
          </button>)}
        </nav>
        {habit.failed && <Reading {...habit} message="No se han podido comprobar los días de entreno."/>}
      </>}
    </div>
    {section === "Ajustes" ? <Settings settings={settings} bindBack={bindBack} profile={profile} close={close}/> :
      section && <section className={css.stack}>
        <Title>{section}</Title>
        <button type="button" onClick={close}>Volver al perfil</button>
        {section === "Historial" && <History bindBack={bindBack} advanced={level === "advanced"}/>}
        {section === "Ejercicios" && <History bindBack={bindBack} advanced={level === "advanced"} timeline/>}
        {section === "Medidas" && <Records measure bindBack={bindBack}/>}
        {section === "Referencias" && <Records measure={false} bindBack={bindBack}/>}
        {section === "Revisar mi rutina" && <Review schedule={volume.schedule}/>}
      </section>}
  </div>;
}

export function MethodProfileView(props: Props) {
  const {state, client, view, target, go} = useMethod();
  if (!client.current() || view !== "Perfil") return null;
  if (state.status === "ready" && (!client.records || !state.readable)) return <>{props.settings}</>;
  // Desde Hoy, P5 enfoca el destino y conserva la vuelta. Solo el detalle
  // y sus diálogos añaden capas internas a la pila de esta visita.
  return <Visit>{target === "perfil-historial" ?
    <section className={css.root + " " + css.stack}>
      <h2 id="perfil-historial" tabIndex={-1}>Historial</h2>
      <button type="button" onClick={() => go("Perfil")}>Volver al perfil</button>
      {state.status === "ready" ? <History bindBack={props.bindBack}/> :
        <Reading failed={state.status === "blocked"} retry={() => void client.refresh()}/>}
    </section> : <Profile {...props}/>}</Visit>;
}
