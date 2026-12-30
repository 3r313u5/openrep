import assert from "node:assert/strict";
import { test } from "node:test";
import { effectiveSession, projectV1 } from "../../lib/method/history.ts";
import { actualMap, exerciseHistory, muscleMap, sessionTotals } from "../../lib/method/metrics.ts";
import { acceptDraft, blankDay, editSlot, manualPlan } from "../../lib/method/plan.ts";
import { materializeAgenda } from "../../lib/method/agenda.ts";
import { addPosition, closeSession, registerSet, startSession } from "../../lib/method/session.ts";
import { REFERENCE_CASES as rc } from "../../lib/method/reference-cases.fixtures.ts";
import type { MethodState, Operation } from "../../lib/method-client/types.ts";
import { agendaRows, breakdown, completionText, first, leadingMuscle, muscleReading, Observed, pageAt, positionName, seriesText, sessionWhen, summaryOperation, totalText } from "./readings.ts";

const partial = rc.partialClosure.input;
const sessionId = partial.start.sessionId;
const current = effectiveSession({provenance:"method", sessionId, rev:1, closure:partial});
const op: Operation = {kind:"POST /closures", opId:"close", rev:1, resourceId:sessionId, state:"local", canRetry:false, current};
const state: MethodState = {
  status:"ready", agendaRevision:0, activityRevision:0, guest:true, readable:true, writable:true, active:null, summaries:[op],
  pending:[], preferences:{achievements:true, challenges:true, practice:false},
};

test("P8 · T-03 y RC-06. La corrección prevalece sobre la proyección y la lectura anterior", () => {
  const seen = new Observed();
  const legacy = effectiveSession({sessionId, rev:1, provenance:"legacy", v1:{...projectV1(partial)!, status:"completed"}});
  const corrected = effectiveSession({sessionId, rev:2, provenance:"method", closure:partial,
    corrections:[rc.correction.input.correction]});
  const rows = seen.effective([legacy, current, corrected, current], state);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].state, "completed");
  const totals = sessionTotals(rows[0].data);
  assert.equal(totalText(totals), "625 kg");
  assert.equal(seriesText(totals), "1 de 10 series");
  assert.equal(actualMap(rows).physicalSets, 1);
  assert.equal(exerciseHistory(rows)[0].series.length, 1);
  assert.equal(seen.effective([current], state)[0].state, "incomplete");
  seen.observe({sessionId, rev:3, state:"voided"});
  assert.equal(seen.effective([corrected], state)[0].state, "voided");
});

test("P8 · T-ISO, T-CERO y RC-19. Cero, tiempo y ausencia de tonelaje se muestran por separado", () => {
  for (const [closure, expected] of [[rc.timedPlanks.input, null], [rc.zeroKgStaysZero.input, "0 kg"], [rc.emptyClosure.input,null]] as const) {
    const totals = sessionTotals({closure, provenance:"method"});
    assert.equal(totalText(totals), expected);
    if (totals.workSeconds) assert.match(seriesText(totals), /60 s de trabajo/);
  }
});

test("P8 · La fecha y hora pertenecen a la zona de inicio y el legado no aporta hora", () => {
  const startedAt = "2026-12-30T00:12:34Z";
  const draft = startSession({sessionId, startedAt, startZone:"America/New_York"});
  const closure = closeSession(draft, {closedAt:startedAt, confirmEmpty:true});
  const read = {sessionId, rev:1, state:"completed", data:{provenance:"method", closure}} as const;
  assert.equal(sessionWhen(read), "29 de diciembre de 2026 a las 19:12:34");
  assert.equal(sessionWhen({...read, data:{provenance:"legacy", closure}}), "29 de diciembre de 2026");
  assert.equal(sessionWhen({sessionId, rev:2, state:"voided", data:null}), undefined);
});

test("P8 · Una aproximación es una ejecución aunque el cierre no tenga trabajo", () => {
  const startedAt = "2026-12-29T12:00:00Z";
  let day = blankDay("dia", "Día 1", null);
  for (let ordinal = 1; ordinal <= 9; ordinal++) day = editSlot(day, {
    slotId:"s" + ordinal, ordinal, kind:ordinal === 1 ? "warmup" : "work",
    variant:"press_banca", unit:"reps", loadMode:"total",
    target:{weightKg:ordinal === 1 ? 20 : 60, reps:10, rir:null, seconds:null, restSec:90},
  });
  const plan = acceptDraft({...manualPlan("plan", 0, null), days:[day]}, 0, startedAt)!;
  const initial = startSession({sessionId, startedAt, plan, dayId:"dia"});
  const warm = registerSet(initial, "s1", startedAt, false);
  const read = (draft: typeof initial) => {
    const closure = closeSession(draft, {closedAt:startedAt, confirmEmpty:true});
    const session = {closure, provenance:"method"} as const;
    const totals = sessionTotals(session);
    return {session, totals, ...breakdown(session, totals)};
  };
  assert.deepEqual(read(initial).lines, ["0 de 8 series de trabajo", "Cierre vacío"]);
  const only = read(warm);
  assert.deepEqual(only.lines, ["0 de 8 series de trabajo", "1 aproximación hecha"]);
  assert.equal(only.onlyWarmups, true);
  assert.equal(totalText(only.totals), null);
  const mixed = read(registerSet(warm, "s2", startedAt, false));
  assert.deepEqual(mixed.lines, ["1 de 8 series de trabajo", "1 aproximación hecha"]);
  assert.equal(mixed.onlyWarmups, false);
  assert.equal(totalText(mixed.totals), "600 kg");
  assert.equal(completionText(mixed.totals), "13 %");
  assert.equal(completionText({...mixed.totals, compliance:{done:200, planned:201}}), "Más del 99 %");
  const [first, second] = mixed.session.closure.positions;
  assert.equal(positionName(mixed.session, first), "Aproximación 1");
  assert.equal(positionName(mixed.session, second), "Serie 1");
  assert.equal(positionName({...mixed.session, provenance:"legacy"}, second), "Serie");
  const extra = {...day.slots[1], slotId:"added"};
  const free = read(registerSet(addPosition(startSession({sessionId, startedAt}), extra), "added", startedAt, false));
  const added = read(registerSet(addPosition(warm, extra), "added", startedAt, false));
  const [ordinary] = free.session.closure.positions;
  assert.equal(positionName(free.session, ordinary), "Serie 1");
  assert.equal(positionName(added.session, added.session.closure.positions.at(-1)!), "Extra 1");
  assert.equal(positionName({...free.session, provenance:"legacy"}, ordinary), "Serie");
  assert.equal(positionName(free.session, {...ordinary, positionId:"unknown"}), "Serie");
});

test("P8 · T-REG. Unidades, valores nulos y escala fija del mapa", () => {
  const six = muscleMap(["press_banca","press_banca","press_banca","press_banca","extension_triceps_polea","extension_triceps_polea"]);
  assert.equal(leadingMuscle(six), "triceps");
  assert.equal(six.physicalSets,6);
  assert.equal(six.twelfths.pectoral,48);
  assert.equal(six.twelfths.triceps,48);
  const none = muscleMap([]);
  const press = (n: number) => muscleMap(Array.from({length:n}, () => "press_banca" as const));
  assert.equal(muscleReading("pectoral", none, press(6), "same").text, "0 hechas de 6 previstas");
  assert.match(muscleReading("pectoral", none, none, "same").text, /Sin datos/);
  assert.match(muscleReading("gemelos", six, six, "same").text, /Sin clasificar/);
  assert.equal(leadingMuscle(press(1)), "pectoral");
  assert.equal(leadingMuscle(none, press(6)), "triceps");
  assert.equal(muscleReading("pectoral", press(1), press(6), "routine").text, "1 hecha en 7 días · 6 previstas en la rutina");
  assert.equal(muscleReading("pectoral", press(1), press(6), "week").text, "1 hecha en 7 días · 6 previstas por semana");
  assert.equal(muscleReading("gemelos", six, six, "routine").text, "Sin clasificar");
  assert.equal(muscleReading("pectoral", undefined, press(6), "routine").text, "6 previstas en la rutina");
  assert.equal(muscleReading("pectoral", press(1), undefined, "routine").text, "1 hecha en 7 días");
  assert.notEqual(muscleReading("pectoral", press(5), none, "same").made.intensity,
    muscleReading("pectoral", press(16), none, "same").made.intensity);
});

test("P8 · El resumen solo acepta la operación vigente y el detalle del mismo recurso", () => {
  assert.equal(summaryOperation(state, "close"), op);
  assert.equal(summaryOperation(state, "other"), null);
  for (const change of [{state:"acknowledged"}, {state:"queued"}, {resourceId:"other"},
    {kind:"PUT /profile"}, {current:{sessionId, rev:3, state:"voided", data:null}},
    {current:{sessionId, rev:2, state:"incomplete", data:null}}] as const) {
    assert.equal(summaryOperation({...state, summaries:[{...op, ...change}]}, "close"), null);
  }
});

test("P8 · Una baja de medida impide recuperar el contenido de una página anterior", () => {
  const seen = new Observed();
  const stale = {measureId:"old", type:"arm", unit:"cm", measuredOn:"2026-03-03", origin:"manual", value:30} as const;
  seen.document("m:old", 2, false);
  assert.throws(() => seen.document("m:old", 1, true));
  assert.equal(seen.removed("m:old"), false);
  assert.deepEqual(seen.live([stale], true), [stale]);
  seen.document("m:old", 3, true);
  assert.equal(seen.removed("m:old"), true);
  assert.equal(seen.removed("r:old"), false);
  assert.throws(() => seen.document("m:old", 1, false));
  assert.deepEqual(seen.live([stale], true), []);
});

test("P8 · La fecha, la reserva y el estado de cada cita se leen por identidad", () => {
  const day = editSlot(blankDay("dia", "Torso", null), {
    slotId:"serie", ordinal:1, kind:"work", variant:"press_banca", unit:"reps", loadMode:"total",
    target:{weightKg:60, reps:10, rir:null, seconds:null, restSec:90},
  });
  const data = acceptDraft({...manualPlan("plan", 0, null), days:[day]}, 0, "2027-01-01T10:00:00Z")!;
  const anchorDate = "2027-01-01";
  const occurrences = materializeAgenda(anchorDate, data).map(({dayId, date, cycle}) =>
    ({dayId, date, occurrenceId:String(cycle), plan:data.plan})).reverse();
  const states = (["voided","incomplete","available","completed"] as const)
    .map((status,i) => ({occurrenceId:String(i), status}));
  const reservations = [{occurrenceId:"2", phase:"pending"}] as const;
  const current = {data, rev:1, occurrences, agenda:{anchorDate,states}, reservations};
  assert.deepEqual(agendaRows(current).map(row => [row.date, row.status, row.reservation]), [
    ["2027-01-01","voided",undefined], ["2027-01-08","incomplete",undefined],
    ["2027-01-15","available","pending"], ["2027-01-22","completed",undefined],
  ]);
  assert.throws(() => agendaRows({...current, agenda:{anchorDate, states:states.slice(1)}}));
  assert.throws(() => agendaRows({...current, reservations:[...reservations,...reservations]}));
  assert.throws(() => agendaRows({...current, reservations:[{occurrenceId:"otra",phase:"active"}]}));
  assert.deepEqual(agendaRows({rev:0,data:null,occurrences:[],agenda:null,reservations:[]}),[]);
});

test("P8 · Un cursor caducado reinicia sin mezclar páginas ni volver a intentar indefinidamente", async () => {
  const calls: (string | undefined)[] = [];
  const page = await pageAt(async cursor => {
    calls.push(cursor);
    if (cursor === "old") return {ok:false, reason:"conflict", code:"cursor_stale"};
    return {ok:true, value:{items:[cursor ?? "first"], nextCursor: cursor ? null : "new"}};
  }, {index:1, cursors:[undefined,"old"]}, () => true);
  assert.deepEqual(calls, ["old", undefined, "new"]);
  assert.deepEqual(page.items, ["new"]);
  await assert.rejects(() => pageAt(async () => ({ok:false,reason:"unavailable"}),first,()=>true));
});
