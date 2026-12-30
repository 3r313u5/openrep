import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useMethod } from "@/components/navigation/MethodContext";
import { HEAD, SILHOUETTE_HALF, ZONES } from "@/components/body-map-paths";
import { actualMap, sessionTimes, sessionTotals, volumeDisplay, type MuscleMap } from "@/lib/method/metrics";
import { number, seriesText, totalText, type Completed } from "./readings";
import { Status, Title, useAction, useBack, type Back } from "./controls";
import css from "./profile.module.css";

function drawAvatar(ctx: CanvasRenderingContext2D, map: MuscleMap, top: number) {
  const scale = {unset:"#362e49", zero:"#625978", 1:"#7162bf", 2:"#9284ff", 3:"#56a7fc", 4:"#39cecc", 5:"#88f1cb"};
  for (const [index,view] of (["front","back"] as const).entries()) {
    ctx.save();
    ctx.translate(100 + index * 340, top);
    ctx.scale(1.3,1.3);
    ctx.fillStyle = "#49405c";
    ctx.beginPath();
    ctx.ellipse(HEAD.cx, HEAD.cy, HEAD.rx, HEAD.ry, 0, 0, 2 * Math.PI);
    ctx.fill();
    for (const mirror of [false,true]) {
      ctx.save();
      if (mirror) {
        ctx.translate(2 * HEAD.cx,0);
        ctx.scale(-1,1);
      }
      ctx.fillStyle = "#49405c";
      ctx.fill(new Path2D(SILHOUETTE_HALF));
      for (const zone of ZONES[view]) {
        if (mirror && !zone.mirror) continue;
        ctx.fillStyle = scale[volumeDisplay(map.twelfths[zone.id]).intensity];
        ctx.fill(new Path2D(zone.d));
      }
      ctx.restore();
    }
    ctx.restore();
  }
}

function paint(canvas: HTMLCanvasElement, lines: string[], avatar: MuscleMap | null) {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error();
  canvas.width = 800;
  canvas.height = 198 + lines.length * 94 + (avatar ? 608 : 0);
  ctx.fillStyle = "#201831";
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.fillStyle = "#c5a5ff";
  ctx.fillRect(50,50,12,46);
  ctx.font = "700 40px system-ui";
  ctx.fillText("Set2Sweat",86,88);
  lines.forEach((line,i) => {
    ctx.font = i === 0 ? "700 54px system-ui" : "500 40px system-ui";
    ctx.fillStyle = i === 0 ? "#ffffff" : "#dfd2f6";
    ctx.fillText(line,50,197 + i * 94,700);
  });
  if (avatar) drawAvatar(ctx, avatar, 142 + lines.length * 94);
}

function png(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve,reject) => {
    canvas.toBlob(file => file?.size && file.type === "image/png" ? resolve(file) : reject(new Error()), "image/png");
  });
}

export function Card({read, count, name, selected, set, close, bindBack}: Back & {
  read: Completed; count?: number; name: string; selected: string[]; set: (fields: string[]) => void; close: () => void;
}) {
  const {client,state} = useMethod();
  const totals = sessionTotals(read.data);
  const kg = totalText(totals);
  const [status, say] = useState("");
  const canvas = useRef<HTMLCanvasElement>(null);
  const series = useRef<HTMLInputElement>(null);
  const action = useAction();
  const avatar = useMemo(() => selected.includes("Avatar muscular") ? actualMap([read]) : null, [read,selected]);
  const options = [
    ["Series", seriesText(totals) + (totals.compliance && totals.extras ? " · " + totals.extras + " extra" : "")],
    ["Duración", number(Math.round(sessionTimes(read.data).totalSec)) + " s de sesión"],
    ["Carga", kg && kg + " · " + totals.tonnageCoverage.counted + " de " + totals.workSets + " series"],
    ["Constancia", count === undefined ? null : number(count) + (count === 1 ? " día de entreno" : " días de entreno")],
    ["Sesión", name],
    ["Avatar muscular", totals.workSets ? "Volumen muscular" : null],
  ] as const;
  const lines = options.flatMap(([label, text]) => selected.includes(label) && text ? [text] : []);
  const description = lines.join("\n");
  useBack(bindBack, close);
  useLayoutEffect(() => {
    if (!canvas.current) return;
    try {
      paint(canvas.current, description.split("\n"), avatar);
    } catch {
      canvas.current.width = 0;
    }
  }, [description, avatar]);
  function save() {
    void action.run(async valid => {
      if (!description) {
        series.current?.focus();
        action.setError("Elige al menos un dato para la tarjeta.");
        return;
      }
      if (!canvas.current?.width) throw new Error();
      const file = await png(canvas.current);
      if (!valid() || client.getSnapshot() !== state) return;
      const link = document.createElement("a");
      const url = URL.createObjectURL(file);
      try {
        link.href = url;
        link.download = "Set2Sweat.png";
        link.click();
        say("Imagen preparada para guardar");
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    }, "No se ha podido guardar la imagen. Se conserva tu selección.");
  }
  return <section className={css.panel}>
    <Title>Tarjeta privada</Title>
    <p>Se guarda en tu dispositivo. No se publica</p>
    <button type="button" onClick={close}>Volver al resumen</button>
    <div className={css.tiles}>{options.map(([label,text]) => text && <label key={label} className={css.check}>
      <input type="checkbox" ref={label === "Series" ? series : undefined}
        checked={selected.includes(label)} aria-disabled={action.busy} onChange={() => {
        if (action.busy) return;
        action.setError("");
        say("");
        set(selected.includes(label) ? selected.filter(field => field !== label) : [...selected,label]);
      }}/>{label}
    </label>)}</div>
    {description ? <canvas className={css.image} role="img" aria-label={"Vista previa · " + lines.join(" · ")} ref={canvas}/>
      : !action.error && <p>Elige al menos un dato para la tarjeta.</p>}
    <Status>{action.error || status}</Status>
    <button type="button" className={css.primary} aria-disabled={action.busy} onClick={save}>
      {action.busy ? "Preparando imagen…" : "Guardar imagen"}
    </button>
  </section>;
}
