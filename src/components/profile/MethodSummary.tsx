"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useMethod } from "@/components/navigation/MethodContext";
import type { Operation } from "@/lib/method-client/types";
import { RULES } from "@/lib/method/rules";
import { Card } from "./Card";
import { Practice } from "./Practice";
import { PositionText, Totals } from "./SessionDetails";
import { sessionWhen, summaryOperation, value } from "./readings";
import { Reading, Title, Visit, useBack, useRead, type Back, type Scope } from "./controls";
import css from "./profile.module.css";

type Props = Back & {opId: string; onDone: () => void};

async function summary({records, valid, state, seen}: Scope, opId: string) {
  const op = summaryOperation(state, opId);
  if (!op) return null;
  const [detail, habit, profile] = await Promise.all([
    value(records.session(op.resourceId)),
    records.habit(),
    records.profile(),
  ]);
  if (!valid() || detail.sessionId !== op.resourceId) throw new Error();
  const [read] = seen.effective([detail], state);
  if (read.state === "voided") return null;
  if (read.state !== "completed") throw new Error();
  const {origin} = read.data.closure.start;
  let name = "Sesión libre";
  if (origin.kind === "routine") {
    const version = await records.version(origin.plan);
    const day = version.ok && version.value.data?.plan.planId === origin.plan.planId &&
      version.value.data.plan.version === origin.plan.version
      ? version.value.data.days.find(d => d.dayId === origin.dayId)?.name : undefined;
    name = day ? "Rutina · " + day : "Rutina";
  }
  return {read, name, count:habit.ok ? habit.value.count : undefined,
    level:profile.ok ? profile.value.data?.level : undefined,
    cause:habit.ok && habit.value.rirInvitationOpId === op.opId};
}

function Detail({read, advanced, bindBack, close}: Back & {
  read: NonNullable<Awaited<ReturnType<typeof summary>>>["read"]; advanced: boolean; close: () => void;
}) {
  useBack(bindBack, close);
  return <section className={css.panel}>
    <Title>Series de la sesión</Title>
    <button type="button" onClick={close}>Volver al resumen</button>
    <ul className={css.list}>
      {read.data.closure.positions.map(row => <li key={row.positionId}>
        <PositionText session={read.data} position={row} advanced={advanced}/>
      </li>)}
    </ul>
  </section>;
}

type Step = "detail" | "card" | "practice";
function Confirmed({operation, onDone, bindBack}: Omit<Props,"opId"> & {operation: Operation}) {
  const {state} = useMethod();
  const {opId} = operation;
  const query = useRead(useCallback((scope: Scope) => summary(scope, opId), [opId]));
  const [step, open] = useState<Step>();
  const [fields, selectFields] = useState<string[]>([]);
  const [activated, mark] = useState(false);
  const [initial] = useState(state.preferences);
  const opener = useRef<Step | undefined>(undefined);
  const buttons = useRef<HTMLDivElement>(null);
  const data = query.data;
  const {achievements, challenges, practice} = state.preferences;
  const milestone = !!(data?.cause && data.read.rev === 1 && operation.milestone && achievements && initial.achievements);
  const invite = milestone && operation.inviteRir && data?.level === "beginner" && challenges &&
    initial.challenges && !initial.practice && !practice && state.writable;

  function close(active = false) {
    opener.current = step;
    open(undefined);
    mark(active || activated);
  }

  useLayoutEffect(() => {
    if (step || !opener.current || !data) return;
    const target = buttons.current?.querySelector<HTMLElement>('[data-return="' + opener.current + '"]');
    (target ?? buttons.current?.querySelector("button"))?.focus();
    opener.current = undefined;
  }, [step, data]);
  useEffect(() => {
    if (data === null) onDone();
  }, [data, onDone]);

  if (step === "practice") return <Practice close={close} bindBack={bindBack}/>;
  if (!data) return <div className={css.stack}>
    <Reading {...query} message="No se ha podido comprobar el cierre vigente." pending="Comprobando la sesión…"/>
    <button type="button" onClick={onDone}>Volver a Hoy</button>
  </div>;
  const {read, name, count} = data;
  if (step === "card") return <Card read={read} name={name} count={count} selected={fields}
    set={selectFields} close={() => close()} bindBack={bindBack}/>;
  if (step === "detail") return <Detail read={read} advanced={data.level === "advanced"} close={() => close()} bindBack={bindBack}/>;
  return <section className={css.panel} ref={buttons}>
    <h2 tabIndex={-1}>{state.guest ? "Sesión guardada en este navegador" : "Sesión guardada"}</h2>
    <p>{name} · {sessionWhen(read)}</p>
    <Totals session={read.data}/>
    {milestone && <h3>Llevas {RULES["rir.invitation"].value.day} días de entreno</h3>}
    {activated && practice ? <p tabIndex={-1} data-return="practice">Práctica activada</p> : invite && <>
      <p>¿Cuántas repeticiones más podrías haber hecho? Aprende a estimarlo. Es opcional y no cambia tu nivel</p>
      <button type="button" data-return="practice" onClick={() => open("practice")}>Ver el reto</button>
    </>}
    <div className={css.row}>
      {!!read.data.closure.positions.length && <button type="button" data-return="detail" onClick={() => open("detail")}>Ver series</button>}
      <button type="button" data-return="card" onClick={() => {
        selectFields(["Series"]);
        open("card");
      }}>Tarjeta privada</button>
    </div>
    <button type="button" className={css.primary} onClick={onDone}>Listo</button>
  </section>;
}

export function MethodSummary({opId, onDone, bindBack}: Props) {
  const {state, client, view} = useMethod();
  const operation = summaryOperation(state, opId);
  const live = client.current() && view === "Sesión";
  const exited = useRef(false);
  useEffect(() => {
    if (live && state.status === "ready" && !operation && !state.active && !exited.current) {
      exited.current = true;
      onDone();
    }
  }, [live, state, operation, onDone]);
  if (!live || state.active) return null;
  if (state.status === "blocked") return <div className={css.stack}>
    <Reading failed retry={() => void client.refresh()} message="No se ha podido comprobar la sesión."/>
    <button type="button" onClick={onDone}>Volver a Hoy</button>
  </div>;
  if (!operation || !client.records) return null;
  return <Visit key={opId}>
    <div className={css.root + " " + css.stack}><Confirmed operation={operation} onDone={onDone} bindBack={bindBack}/></div>
  </Visit>;
}
