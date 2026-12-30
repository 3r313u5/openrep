import { useLayoutEffect, useRef, useState } from "react";
import type { InterviewAnswers, PlanDay, PlanDraft, PlanSlot, TimeBudget } from "@/lib/method/contracts";
import { WEEKDAYS } from "@/lib/method/contracts";
import { scheduleConflict } from "@/lib/method/agenda";
import { blankDay, copyDay, dayTiming, editDay, editSlot, planRestrictions, removeSlots, reorderSlots,
  type PersonalTiming } from "@/lib/method/plan";
import { LIVE_LIMITS as limits } from "@/lib/live-session";
import { budgetText, exerciseName, groups, moveBlock, positionName, setCounts, weekdays } from "./model";
import { ExerciseForm, GroupForm, slotText } from "./Exercises";
import { Action, type BindBack, focusField, Sheet, useBack } from "./ui";
import { BudgetFields, parseBudget, PersonalPace, timeInput, Timing } from "./Timing";
import s from "./Method.module.css";

type Modal = "time" | "rename" | "group" | { replace?: boolean; rows: PlanSlot[] };
type Props = {
  draft: PlanDraft;
  advanced: boolean;
  answers: InterviewAnswers;
  update: (next: PlanDraft) => void;
  save: () => void;
  preview: () => void;
  back: () => void;
  bindBack?: BindBack;
  saving: boolean;
  notice: React.ReactNode;
  dayId?: string;
  select: (id: string) => void;
  timing: PersonalTiming;
  setTiming: (next: PersonalTiming) => void;
};

function TimeEditor({ budget, save, cancel }: {
  budget?: TimeBudget | null; save: (budget: TimeBudget) => void; cancel: () => void;
}) {
  const [values, set] = useState(timeInput(budget));
  const [error, setError] = useState("");
  return <form className={s.stack} onSubmit={e => {
    e.preventDefault();
    const result = parseBudget(values);
    if (result.budget) save(result.budget);
    else {
      focusField(e.currentTarget, result.field);
      setError(result.message);
    }
  }}>
    <BudgetFields value={values} update={set}/>
    <p>Este cambio solo afecta a la rutina. Tu preferencia del perfil se conserva.</p>
    <p role="status">{error}</p>
    <Action onClick={cancel}>Cancelar</Action><Action type="submit" primary>Aplicar al borrador</Action>
  </form>;
}

export function Editor({ draft, advanced, answers, update, save, preview, back, bindBack, saving,
  dayId, select, timing, setTiming, notice }: Props) {
  const [modal, setModal] = useState<Modal>();
  const [message, setMessage] = useState("");
  const [undo, setUndo] = useState<{ day: PlanDay; slot: string }>();
  const focus = useRef<string>(undefined);
  const [removedDay, setRemovedDay] = useState<{ value: PlanDraft; id: string }>();
  const root = useRef<HTMLDivElement>(null);
  const moveButton = useRef<"up" | "down" | null>(null);
  const day = draft.days.find(d => d.dayId === dayId) ?? draft.days[0];
  const blocks = day ? groups(day) : [];
  const conflict = scheduleConflict(draft);
  const issues = planRestrictions(draft, answers);
  const close = () => setModal(undefined);
  useBack(bindBack, modal ? undefined : back);
  useLayoutEffect(() => {
    // Los avisos de límite y de guardado crecen por encima del control que los originó.
    const current = document.activeElement;
    if (!saving && current?.matches("[data-add], [data-save]") && root.current?.contains(current)) {
      current.scrollIntoView({ block: "nearest", behavior: "instant" });
    }
  }, [message, saving]);
  useLayoutEffect(() => {
    if (!focus.current || modal) return;
    const node = Array.from(root.current!.querySelectorAll<HTMLElement>("[data-block]"))
      .find(el => el.dataset.block === focus.current);
    focus.current = undefined;
    const button = moveButton.current && node?.parentElement?.querySelector<HTMLElement>(`[data-move="${moveButton.current}"]`);
    moveButton.current = null;
    (button || node || root.current?.querySelector<HTMLElement>("[data-add]"))?.focus();
  });

  function change(next: PlanDay, id?: string, notice?: string) {
    update(editDay(draft, next));
    select(next.dayId);
    setUndo(undefined);
    setMessage(notice ?? "Cambio en la edición. Aún no se ha guardado.");
    setRemovedDay(undefined);
    focus.current = id ? groups(next).find(block => block.some(slot => slot.slotId === id))?.[0].slotId ?? "add" : undefined;
    close();
  }
  function moveDay(step: number) {
    const days = [...draft.days];
    const index = days.indexOf(day);
    const target = index + step;
    if (target < 0 || target >= days.length) return;
    days.splice(target, 0, ...days.splice(index, 1));
    update({ ...draft, days });
    setRemovedDay(undefined);
    setMessage(day.name + ", " + (target + 1) + " de " + days.length);
  }

  function addDay(copy: boolean) {
    if (draft.days.length >= 7) {
      setMessage("Ya tienes siete días. Quita uno para dejar sitio en la semana.");
      return;
    }
    const id = crypto.randomUUID();
    const next = copy ? copyDay(day, id, day.name + " · copia") : blankDay(id, "Día " + (draft.days.length + 1), null);
    change(next, "add", copy ? "Copia independiente creada." : "Día en blanco añadido.");
  }
  function move(id: string, to?: string, button?: "up" | "down") {
    if (!to || id === to) return;
    const next = moveBlock(day, id, to);
    if (day === next) return;
    moveButton.current = button ?? null;
    const result = groups(next);
    const index = result.findIndex(block => block.some(slot => slot.slotId === id));
    change(next, id, exerciseName(result[index][0].variant) + ", " + (index + 1) + " de " + result.length);
  }
  function remove(rows: PlanSlot[]) {
    const next = removeSlots(day, rows.map(slot => slot.slotId));
    const i = day.slots.indexOf(rows[0]);
    const neighbor = next.slots[Math.min(i, next.slots.length - 1)];
    change(next, neighbor?.slotId ?? "add", "Se ha quitado " + exerciseName(rows[0].variant) + ".");
    setUndo({ day, slot: rows[0].slotId });
  }
  function addSet(block: PlanSlot[]) {
    const last = block.at(-1)!;
    const slot = { ...last, slotId: crypto.randomUUID(), ordinal: Math.max(...day.slots.map(row => row.ordinal)) + 1 };
    try {
      const ids = day.slots.map(s => s.slotId);
      ids.splice(ids.indexOf(last.slotId) + 1, 0, slot.slotId);
      change(reorderSlots(editSlot(day, slot), ids), slot.slotId, "Serie añadida.");
    } catch { setMessage("Se admiten hasta " + limits.setsPerExerciseMax + " series por ejercicio."); }
  }

  return <div ref={root} className={s.stack}>
    <h2 tabIndex={-1}>Editar rutina</h2>
    <div className={s.group}>
      <p>{budgetText(draft.timeBudget)}</p>
      <Action onClick={() => setModal("time")}>Cambiar duración</Action>
      <label>Frecuencia semanal
        <select value={draft.weeklyFrequency ?? ""} onChange={event => {
          update({ ...draft, weeklyFrequency: Number(event.target.value) || null });
          setMessage("Frecuencia actualizada en el borrador.");
        }}>
          <option value="">Sin fijar</option>
          {WEEKDAYS.map(n => <option value={n} key={n}>{n}</option>)}
        </select>
      </label>
      {draft.days.length > 1 && <div className={s.row}>{draft.days.map(row => <Action key={row.dayId}
        aria-pressed={row === day} onClick={() => { select(row.dayId); setMessage(row.name); }}>
        {row === day ? "✓ " : ""}{row.name}</Action>)}</div>}
      <div className={s.row}>
        <Action onClick={() => addDay(false)}>Añadir día</Action>
        {day && <Action onClick={() => addDay(true)}>Copiar día</Action>}
      </div>
    </div>
    {issues.map(issue => <p key={issue} className={s.alert}>{issue}</p>)}
    {day && <>
      <div className={s.row}>
        <h3>{day.name}</h3>
        <Action onClick={() => setModal("rename")}>Cambiar nombre</Action>
      </div>
      <label>Día de la semana
        <select value={day.weekday ?? ""} onChange={event => change({ ...day,
          weekday: WEEKDAYS.find(n => n === Number(event.target.value)) ?? null })}>
          <option value="">Flexible</option>
          {WEEKDAYS.map(n => <option value={n} key={n}>{weekdays[n - 1]}</option>)}
        </select>
      </label>
      {conflict && <p className={s.alert}>{conflict} Puedes guardar el borrador y corregir el día.</p>}
      {draft.days.length > 1 && <div className={s.row}>
        <Action aria-disabled={day === draft.days[0]} onClick={() => moveDay(-1)}>Subir día</Action>
        <Action aria-disabled={day === draft.days.at(-1)} onClick={() => moveDay(1)}>Bajar día</Action>
        <Action onClick={() => {
          const index = draft.days.indexOf(day);
          const days = draft.days.filter(row => row.dayId !== day.dayId);
          const neighbor = days[Math.min(index, days.length - 1)];
          setRemovedDay({ value: draft, id: day.dayId });
          update({ ...draft, days });
          select(neighbor.dayId);
          focus.current = "add";
          setMessage(day.name + " se ha quitado del borrador.");
        }}>Quitar día</Action>
      </div>}
      {removedDay && <Action onClick={() => {
        update({ ...draft, days: removedDay.value.days });
        select(removedDay.id);
        setRemovedDay(undefined);
        focus.current = "add";
        setMessage("Día recuperado.");
      }}>Deshacer retirada del día</Action>}
      {!blocks.length && <p>Añade el primer ejercicio</p>}
      <ol className={s.stack}>
        {blocks.map((block, index) => {
          const first = block[0], id = first.slotId, name = exerciseName(first.variant);
          return <li className={s.panel} key={id} onDragOver={e => e.preventDefault()}
            onDrop={e => { e.preventDefault(); move(e.dataTransfer.getData("application/x-method-slot"), id); }}>
            <h4 tabIndex={-1} data-block={id} draggable className={s.drag}
              onDragStart={e => { e.dataTransfer.setData("application/x-method-slot", id); e.dataTransfer.effectAllowed = "move"; }}>
              <span aria-hidden="true">⠿ </span>{name}</h4>
            <div className={s.row}>
              <Action data-move="up" aria-label={"Subir " + name} aria-disabled={!index}
                onClick={() => move(id, blocks[index - 1]?.[0].slotId, "up")}>Subir</Action>
              <Action data-move="down" aria-label={"Bajar " + name} aria-disabled={index === blocks.length - 1}
                onClick={() => move(id, blocks[index + 1]?.[0].slotId, "down")}>Bajar</Action>
            </div>
            <details>
              <summary>{setCounts(block)} · Editar</summary>
              <div className={s.group}>
                {block.map(slot => {
                  const label = positionName(day, slot).toLowerCase();
                  return <div key={slot.slotId} className={s.line}>
                    <p>{slotText(slot, day)}</p>
                    <div className={s.row}>
                      <Action aria-label={"Editar " + label + " · " + name}
                        onClick={() => setModal({ rows: [slot] })}>Editar {label}</Action>
                      <Action aria-label={"Quitar " + label + " · " + name}
                        onClick={() => remove([slot])}>Quitar {label}</Action>
                    </div>
                  </div>;
                })}
                <Action onClick={() => addSet(block)}>Añadir serie</Action>
              </div>
            </details>
            <div className={s.row}>
              <Action onClick={() => setModal({ replace: true, rows: block })}>Sustituir</Action>
              <Action className={s.danger} aria-label={"Quitar " + name} onClick={() => remove(block)}>Quitar</Action>
            </div>
          </li>;
        })}
      </ol>
      <p role="status" className={s.status}>{message}</p>
      {undo?.day.dayId === day.dayId && <Action onClick={() => change(undo.day, undo.slot, "Ejercicio recuperado.")}>Deshacer</Action>}
      <Action data-add onClick={() => {
        if (new Set(day.slots.map(row => row.variant)).size >= limits.planMax) {
          setMessage("Se admiten hasta " + limits.planMax + " ejercicios por día.");
        } else setModal({ rows: [] });
      }}>Añadir ejercicio</Action>
      {advanced && day.slots.length > 1 && <Action onClick={() => setModal("group")}>Agrupar series</Action>}
      {day.slots.length > 0 && <Timing value={dayTiming(day, draft.timeBudget ?? null, timing)} budget={draft.timeBudget}/>}
    </>}
    <PersonalPace timing={timing} update={setTiming}/>
    {notice}
    <div className={s.row}>
      <Action onClick={back}>Atrás</Action><Action data-save waiting={saving && "Guardando…"}
        onClick={() => { setMessage(""); save(); }}>Guardar borrador</Action>
    </div>
    <Action primary onClick={preview}>Previsualizar</Action>
    {modal && <Sheet title={modal === "time" ? "Tiempo de la rutina" : modal === "group" ? "Agrupar series" :
      modal === "rename" ? "Cambiar nombre" : modal.replace ? "Sustituir ejercicio" : modal.rows.length ?
        "Editar " + positionName(day, modal.rows[0]).toLowerCase() : "Añadir ejercicio"} close={close} bindBack={bindBack}>
      {modal === "time" ? <TimeEditor budget={draft.timeBudget} save={timeBudget => {
        update({ ...draft, timeBudget }); close(); setMessage("Duración actualizada.");
      }} cancel={close}/> : modal === "rename" ? <form className={s.stack} onSubmit={e => {
        e.preventDefault();
        const name = String(new FormData(e.currentTarget).get("name")).trim();
        if (!name) return focusField(e.currentTarget, "name");
        change({ ...day, name });
      }}>
        <label>Nombre del día<input name="name" defaultValue={day.name} required/></label>
        <Action onClick={close}>Cancelar</Action><Action type="submit" primary>Aplicar nombre</Action>
      </form> : modal === "group" ? <GroupForm day={day} update={change} cancel={close}/> :
        <ExerciseForm day={day} edit={{ ...modal, variant: modal.rows[0]?.variant }}
          answers={answers} advanced={advanced} update={change} cancel={close}/>}
    </Sheet>}
  </div>;
}
