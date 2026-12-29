import { useState } from "react";
import { useMethod } from "@/components/navigation/MethodContext";
import type { SessionPosition } from "@/lib/method/contracts";
import { exerciseHistory } from "@/lib/method/metrics";
import { exerciseById } from "@/lib/training-exercises";
import { Technique } from "./Technique";
import { figuresText } from "./method-session";
import { useVisit } from "./use-method-draft";

const cues = {
  empuje_horizontal: ["Apoya bien los pies y mantén los hombros estables.", "Empuja al frente y vuelve con control."],
  empuje_vertical: ["Coloca las manos a ambos lados de los hombros.", "Empuja hacia arriba sin arquear el tronco."],
  tiron_horizontal: ["Mantén el torso estable y alarga los brazos.", "Lleva los codos hacia atrás y vuelve despacio."],
  tiron_vertical: ["Empieza con un agarre cómodo y los hombros estables.", "Acerca los codos al cuerpo sin balancearte."],
  rodilla: ["Apoya bien los pies.", "Flexiona y extiende las piernas siguiendo la dirección de los pies."],
  cadera: ["Mantén el tronco estable.", "Mueve la cadera sin perder el apoyo ni forzar la espalda."],
  aislamiento: ["Busca un apoyo estable.", "Mueve la zona que trabajas sin tomar impulso con el torso."],
  core: ["Estabiliza la pelvis y el tronco.", "Mantén el abdomen activo sin contener la respiración."],
};

export function MethodGuide({ row }: { row: SessionPosition }) {
  const [setup, movement] = cues[exerciseById(row.variant)!.pattern];
  return (
    <div className="ms-stack ms-guide">
      <Technique exerciseId={row.variant} stillWhenReduced />
      <h3>Colocación</h3><p>{setup}</p>
      <h3>Ejecución</h3><p>{movement}</p>
      <p>Consejo · Prueba el recorrido sin carga antes de ajustar el peso.</p>
    </div>
  );
}

export function PreviousMark({ row }: { row: SessionPosition }) {
  const { client } = useMethod();
  const visit = useVisit(client);
  const [message, setMessage] = useState("");
  async function read() {
    const current = visit();
    const result = await client.records?.history({ variantId: row.variant });
    if (!current() || !client.getSnapshot().readable) return;
    if (!result?.ok) {
      if (result?.reason !== "stale") setMessage("No se pudieron consultar las marcas.");
      return;
    }
    const last = exerciseHistory(result.value.items).find(group => group.variant === row.variant &&
      group.unit === row.unit && group.loadMode === row.loadMode)?.lastMark;
    setMessage(last ? `${last.date} · ${figuresText({ ...row, done: last.done })}` : "Sin marca en las sesiones recientes");
  }
  return <>
    <button type="button" onClick={read}>Marcas anteriores</button>
    <p role="status">{message}</p>
  </>;
}
