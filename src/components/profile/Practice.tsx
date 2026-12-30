import { useState } from "react";
import { useMethod } from "@/components/navigation/MethodContext";
import type { Preferences } from "@/lib/method-client/types";
import { value } from "./readings";
import { Status, Title, useAction, useBack, type Back } from "./controls";
import css from "./profile.module.css";

const choices = [
  ["achievements", "Mostrar logros"],
  ["challenges", "Mostrar desafíos"],
  ["practice", "Practicar el RIR"],
] as const;

export function PreferencesPanel() {
  const {client, state} = useMethod();
  const action = useAction();
  const [message, set] = useState("");
  function change(key: keyof Preferences) {
    if (!state.writable || action.busy) return;
    void action.run(async valid => {
      const current = client.getSnapshot();
      if (!current.writable || current !== state) return;
      const next = {...current.preferences, [key]: !current.preferences[key]};
      await value(client.preferences(next));
      if (valid() && client.getSnapshot().preferences[key] === next[key]) set("Preferencias guardadas");
    }, "No se ha podido guardar esta preferencia.");
  }
  return <section className={css.panel}>
    <h3>Preferencias en este navegador</h3>
    <p className={css.muted}>Puedes cambiar cada opción por separado. Tu nivel y tu historial se conservan.</p>
    {choices.map(([key,label]) => <label key={key} className={css.check}>
      <input type="checkbox" checked={state.preferences[key]} disabled={!state.writable} aria-disabled={action.busy}
        onChange={() => change(key)} />{label}
    </label>)}
    <Status>{action.busy ? "Guardando…" : action.error || message}</Status>
  </section>;
}

export function Practice({bindBack, close}: Back & {close: (activated: boolean) => void}) {
  const {client, state} = useMethod();
  const action = useAction();
  const [answer, choose] = useState<string>();
  useBack(bindBack, () => close(false));
  function activate() {
    void action.run(async valid => {
      const current = client.getSnapshot();
      if (!current.writable || current !== state) return;
      await value(client.preferences({...current.preferences, practice:true}));
      if (valid() && client.getSnapshot().preferences.practice) close(true);
    }, "No se ha podido activar la práctica.");
  }
  return <section className={css.panel}>
    <Title>Repeticiones en reserva</Title>
    <p>Al terminar una serie, piensa cuántas repeticiones más podrías hacer con la misma técnica. Ese margen es tu RIR.</p>
    <p>Ensaya aquí. Si pudieras hacer dos más, ¿qué elegirías?</p>
    <div role="group" aria-label="Ensayo de RIR" className={css.row}>
      {["0","1","2","3","4 o más","No lo sé"].map(option =>
        <button type="button" key={option} aria-pressed={answer === option} onClick={() => choose(option)}>{option}</button>)}
    </div>
    <Status>{answer && (answer === "2" ? "Exacto. Dos más equivale a RIR 2." : "En este caso quedarían dos. Puedes omitir la pregunta si tienes dudas.")}</Status>
    <p>Al practicar, la pregunta llega después de registrar la serie. Es opcional y no cambia tu nivel.</p>
    <button type="button" onClick={() => close(false)}>{state.preferences.practice ? "Volver" : "Ahora no"}</button>
    {action.error && <p role="alert">{action.error}</p>}
    {state.writable && (!state.preferences.practice || action.busy) &&
      <button type="button" className={css.primary} aria-disabled={action.busy} onClick={activate}>
        {action.busy ? "Activando…" : "Activar la práctica"}
      </button>}
  </section>;
}
