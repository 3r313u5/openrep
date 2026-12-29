/**
 * Set2Sweat · contrato del calendario del plan (paquete P0).
 *
 * Fija con ejemplos ficticios la forma de lo que comparten Dominio, el servidor y el cliente para
 * conservar y renovar el calendario: el indicador de renovación de una aceptación, la frecuencia
 * semanal y el día de la semana del plan, y la lectura del plan vigente con su agenda.
 *
 * Hay dos clases de comprobación y no se confunden:
 *
 *   · Las aserciones se ejecutan con `node --test`.
 *   · Las líneas marcadas con `@ts-expect-error` las comprueba el compilador. Solo cuentan cuando
 *     pasa `tsc`, que falla si alguna deja de ser un error. Al ejecutarse no demuestran nada.
 *
 * Aquí no se prueba el transporte, el reparto de fechas, ningún validador ni la transacción que
 * renueva: son de Dominio, del servidor y del cliente. Las ayudas de contraste de esta prueba no
 * son su lógica. Los días van sin posiciones porque no intervienen. Todo va agrupado bajo «P0 ·»,
 * como los casos de referencia.
 */

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  CATALOG_VERSION,
  METHOD_CONTRACT_VERSION,
  NEW_RESOURCE_REV,
  OCCURRENCE_STATUSES,
  OPERATION_KINDS,
  WEEKDAYS,
} from "./contracts.ts";
import type {
  CurrentPlanRead,
  Occurrence,
  OccurrenceState,
  OperationData,
  PlanAcceptance,
  PlanAgenda,
  PlanDay,
  PlanDraft,
  PlanRef,
  PlanVersion,
  ResourceRead,
  Weekday,
} from "./contracts.ts";
import { RULES_VERSION } from "./rules.ts";

// ───────────────────────────── Ejemplos ficticios ─────────────────────────────

/** Pide al compilador que compruebe `value` contra `T` y lo devuelve tal cual. */
const typed = <T>(value: T): T => value;

const PLAN_ID = "plan-ficticio-calendario";
const planRef: PlanRef = { planId: PLAN_ID, version: 2 };

/** Un día de plan sin posiciones: aquí solo cuentan `dayId` y `weekday`. */
const day = (dayId: string, calendar: Pick<PlanDay, "weekday"> = {}): PlanDay => ({
  dayId,
  name: `Día ${dayId}`,
  slots: [],
  ...calendar,
});

/** Un borrador con la forma anterior a este contrato: sin frecuencia y sin día de la semana. */
const earlierDraft: PlanDraft = {
  planId: PLAN_ID,
  baseVersion: 1,
  origin: "manual",
  rulesVersion: RULES_VERSION,
  catalogVersion: CATALOG_VERSION,
  profileRev: null,
  reasons: [],
  days: [day("d-a")],
};

/** Una versión de ejemplo con el contenido de un borrador. No es la aceptación de Dominio. */
const versionFrom = ({ planId, baseVersion, ...content }: PlanDraft, version: number): PlanVersion => ({
  ...content,
  plan: { planId, version },
  parentVersion: baseVersion,
  acceptedAt: "2027-01-04T08:00:00.000Z",
});

const monday: Weekday = 1;
const acceptedVersion = versionFrom({ ...earlierDraft, weeklyFrequency: 1, days: [day("d-a", { weekday: monday })] }, 2);

/** Cuatro citas del mismo día del plan. Las fechas son atributos de ejemplo: aquí no se calculan. */
const occurrences: readonly Occurrence[] = [
  { occurrenceId: "cita-1", plan: planRef, dayId: "d-a", date: "2027-01-04" },
  { occurrenceId: "cita-2", plan: planRef, dayId: "d-a", date: "2027-01-11" },
  { occurrenceId: "cita-3", plan: planRef, dayId: "d-a", date: "2027-01-18" },
  { occurrenceId: "cita-4", plan: planRef, dayId: "d-a", date: "2027-01-25" },
];

/** Una cita en cada estado, a propósito en otro orden que las citas: las une `occurrenceId`. */
const agenda: PlanAgenda = {
  anchorDate: "2027-01-04",
  states: [
    { occurrenceId: "cita-3", status: "voided" },
    { occurrenceId: "cita-1", status: "completed" },
    { occurrenceId: "cita-4", status: "available" },
    { occurrenceId: "cita-2", status: "incomplete" },
  ],
};

/** La lectura con plan, que es la única que lleva citas y agenda. */
type ReadWithPlan = Extract<CurrentPlanRead, { data: PlanVersion }>;

const withPlan: ReadWithPlan = { rev: 3, data: acceptedVersion, occurrences, agenda };
const withoutPlan: CurrentPlanRead = { rev: NEW_RESOURCE_REV, data: null, occurrences: [], agenda: null };

// ───────────────────────────── Ayudas de contraste ─────────────────────────────

/** El dato tal como queda al pasar por JSON, que es como viaja y como se guarda. */
const throughJson = (value: unknown): Record<string, unknown> => JSON.parse(JSON.stringify(value));

/** Citas del ejemplo que se pueden empezar. No es la selección del cliente, que superpone más cosas. */
const startable = (read: CurrentPlanRead): string[] =>
  read.data
    ? read.agenda.states.filter((state) => state.status === "available").map((state) => state.occurrenceId)
    : [];

/** Una entrada, y solo una, por cada cita de la lectura. No es el validador de Dominio. */
const oneStatePerOccurrence = (read: ReadWithPlan): boolean => {
  const ids = read.agenda.states.map((state) => state.occurrenceId);
  return (
    ids.length === read.occurrences.length &&
    new Set(ids).size === ids.length &&
    read.occurrences.every((occurrence) => ids.includes(occurrence.occurrenceId))
  );
};

// ───────────────────────────── Comprobaciones ─────────────────────────────

describe("P0 · calendario del plan", () => {
  test("una aceptación tiene tres formas válidas y solo `renewBlock: true` renueva", () => {
    const keep: PlanAcceptance = { action: "accept", baseVersion: 2, draftRev: 5 };
    const renew: PlanAcceptance = { action: "accept", baseVersion: 2, draftRev: 5, renewBlock: true };
    const restore: PlanAcceptance = { action: "restore", baseVersion: 2, restoreVersion: 1 };

    // El indicador se lee igual en las tres, sin mirar antes la acción.
    assert.deepEqual(
      [keep, renew, restore].map((acceptance) => acceptance.renewBlock === true),
      [false, true, false],
    );

    // Editar y renovar con los mismos valores y revisiones se distinguen solo por el indicador.
    const { renewBlock, ...sameAsEditing } = renew;
    assert.equal(renewBlock, true);
    assert.deepEqual(sameAsEditing, keep);
    assert.notDeepEqual(renew, keep);

    // No renovar es no enviar el indicador: tampoco aparece en el cuerpo.
    assert.equal("renewBlock" in keep, false);
    assert.equal("renewBlock" in throughJson(keep), false);
    assert.equal(throughJson(renew).renewBlock, true);

    // Las tres son el dato de la misma operación, que es la única que renueva.
    typed<OperationData["POST /plans/{planId}/versions"]>(keep);
    typed<OperationData["POST /plans/{planId}/versions"]>(renew);
    typed<OperationData["POST /plans/{planId}/versions"]>(restore);
    assert.equal(OPERATION_KINDS.includes("POST /plans/{planId}/versions"), true);
    assert.equal(OPERATION_KINDS.some((kind) => /renew|continue|block/i.test(kind)), false);

    // @ts-expect-error no renovar es no enviar el indicador: `false` no existe
    typed<PlanAcceptance>({ action: "accept", baseVersion: 2, draftRev: 5, renewBlock: false });
    const computedFlag = { action: "accept" as const, baseVersion: 2, draftRev: 5, renewBlock: Boolean(renewBlock) };
    // @ts-expect-error tampoco vale un booleano calculado: solo el literal `true`
    typed<PlanAcceptance>(computedFlag);
    // @ts-expect-error no hay acción «continue»: renovar es una aceptación
    typed<PlanAcceptance>({ action: "continue", baseVersion: 2, draftRev: 5 });
    // @ts-expect-error el borrador no lleva el indicador: renovar solo viaja en la aceptación
    typed<OperationData["PUT /plans/{planId}/draft"]>({ ...earlierDraft, renewBlock: true });
  });

  test("una restauración no puede marcar renovación", () => {
    const restore: PlanAcceptance = { action: "restore", baseVersion: 2, restoreVersion: 1 };
    assert.deepEqual(Object.keys(restore).sort(), ["action", "baseVersion", "restoreVersion"]);
    assert.equal(restore.renewBlock, undefined);

    // @ts-expect-error una restauración no admite `renewBlock`
    typed<PlanAcceptance>({ action: "restore", baseVersion: 2, restoreVersion: 1, renewBlock: true });
    const restoreWithFlag = { ...restore, renewBlock: true as const };
    // @ts-expect-error tampoco si llega en una variable: en una restauración el indicador no admite valor
    typed<PlanAcceptance>(restoreWithFlag);
    // @ts-expect-error una restauración no se apoya en una revisión del borrador
    typed<PlanAcceptance>({ action: "restore", baseVersion: 2, restoreVersion: 1, draftRev: 5 });
  });

  test("frecuencia sin fijar y frecuencia uno son datos distintos con un solo día flexible", () => {
    const flexibleDay = day("d-a", { weekday: null });
    const repeatRoutine: PlanDraft = { ...earlierDraft, weeklyFrequency: null, days: [flexibleDay] };
    const weeklyFlexible: PlanDraft = { ...earlierDraft, weeklyFrequency: 1, days: [flexibleDay] };

    // Mismo plan, un único día y el mismo día flexible: solo cambia la frecuencia.
    const { weeklyFrequency: notSet, ...repeatRest } = repeatRoutine;
    const { weeklyFrequency: oncePerWeek, ...weeklyRest } = weeklyFlexible;
    assert.equal(repeatRoutine.days.length, 1);
    assert.deepEqual(repeatRest, weeklyRest);
    assert.equal(notSet, null);
    assert.equal(oncePerWeek, 1);
    assert.notDeepEqual(repeatRoutine, weeklyFlexible);

    // El `null` explícito se conserva al pasar por JSON: no se confunde con que falte el campo.
    assert.equal(throughJson(repeatRoutine).weeklyFrequency, null);
    assert.equal("weeklyFrequency" in throughJson(repeatRoutine), true);
    assert.equal(throughJson(weeklyFlexible).weeklyFrequency, 1);

    // La frecuencia y el día viajan igual en la versión aceptada.
    const accepted = versionFrom(weeklyFlexible, 2);
    assert.equal(accepted.weeklyFrequency, 1);
    assert.equal(accepted.days[0].weekday, null);

    // @ts-expect-error la frecuencia es un número o `null`, no un texto
    typed<PlanDraft>({ ...earlierDraft, weeklyFrequency: "1" });
  });

  test("que falte un campo no es lo mismo que `null`: un borrador anterior sigue siendo válido", () => {
    // Tres situaciones distintas del mismo campo: falta, `null` y un valor.
    const cleared: PlanDraft = { ...earlierDraft, weeklyFrequency: null };
    const declared: PlanDraft = { ...earlierDraft, weeklyFrequency: 3 };
    assert.equal("weeklyFrequency" in earlierDraft, false);
    assert.equal("weeklyFrequency" in throughJson(earlierDraft), false);
    assert.equal(cleared.weeklyFrequency, null);
    assert.equal(declared.weeklyFrequency, 3);

    assert.equal("weekday" in earlierDraft.days[0], false);
    assert.equal(day("d-flexible", { weekday: null }).weekday, null);
    assert.equal(day("d-lunes", { weekday: monday }).weekday, 1);

    // Las formas anteriores siguen compilando sin tocarlas: borrador, versión y aceptación.
    const earlierVersion = versionFrom(earlierDraft, 1);
    assert.equal("weeklyFrequency" in earlierVersion, false);
    assert.equal("timeBudget" in earlierVersion, false);
    typed<PlanAcceptance>({ action: "accept", baseVersion: 1, draftRev: 1 });
  });

  test("el día de la semana va de 1 (lunes) a 7 (domingo), o `null` si el día es flexible", () => {
    assert.deepEqual(WEEKDAYS, [1, 2, 3, 4, 5, 6, 7]);
    const fixedDays = WEEKDAYS.map((weekday) => day(`d-${weekday}`, { weekday }));
    assert.deepEqual(
      fixedDays.map((fixed) => fixed.weekday),
      [1, 2, 3, 4, 5, 6, 7],
    );

    // @ts-expect-error el domingo es 7, no 0
    day("d-cero", { weekday: 0 });
    // @ts-expect-error no hay octavo día
    day("d-ocho", { weekday: 8 });
    // @ts-expect-error el día es un número, no su nombre
    day("d-texto", { weekday: "lunes" });
  });

  test("sin plan no hay citas ni agenda, y con plan la agenda no puede faltar", () => {
    assert.deepEqual(withoutPlan, { rev: 0, data: null, occurrences: [], agenda: null });
    assert.deepEqual(Object.keys(withoutPlan).sort(), ["agenda", "data", "occurrences", "rev"]);
    assert.deepEqual(Object.keys(withPlan).sort(), ["agenda", "data", "occurrences", "rev"]);
    assert.deepEqual(startable(withoutPlan), []);

    // La frecuencia y el día se leen en el plan de la lectura. La agenda no los repite.
    assert.equal(withPlan.data.weeklyFrequency, 1);
    assert.equal(withPlan.data.days[0].weekday, 1);
    assert.deepEqual(Object.keys(withPlan.agenda).sort(), ["anchorDate", "states"]);

    // Las dos situaciones son la lectura del plan vigente y siguen siendo una lectura de recurso.
    typed<CurrentPlanRead>(withPlan);
    typed<ResourceRead<PlanVersion>>(withPlan);
    typed<ResourceRead<PlanVersion>>(withoutPlan);

    // @ts-expect-error sin plan no hay agenda
    typed<CurrentPlanRead>({ rev: NEW_RESOURCE_REV, data: null, occurrences: [], agenda });
    // @ts-expect-error sin plan no hay citas
    typed<CurrentPlanRead>({ rev: NEW_RESOURCE_REV, data: null, occurrences, agenda: null });
    // @ts-expect-error con plan la agenda no puede faltar
    typed<CurrentPlanRead>({ rev: 3, data: acceptedVersion, occurrences });
    // @ts-expect-error con plan la agenda no es `null`
    typed<CurrentPlanRead>({ rev: 3, data: acceptedVersion, occurrences, agenda: null });
    // @ts-expect-error la agenda no repite lo que ya fija la versión
    typed<PlanAgenda>({ anchorDate: "2027-01-04", states: [], weeklyFrequency: 1 });
  });

  test("cada cita tiene uno de los cuatro estados y solo `available` permite empezarla", () => {
    assert.deepEqual(OCCURRENCE_STATUSES, ["available", "completed", "voided", "incomplete"]);

    // El ejemplo trae los cuatro, uno por cita, y cada entrada solo lleva identidad y estado.
    assert.deepEqual(agenda.states.map((state) => state.status).sort(), [...OCCURRENCE_STATUSES].sort());
    for (const status of OCCURRENCE_STATUSES) {
      const state: OccurrenceState = { occurrenceId: `cita-${status}`, status };
      assert.deepEqual(Object.keys(state).sort(), ["occurrenceId", "status"]);
    }
    assert.equal(oneStatePerOccurrence(withPlan), true);

    // Una cita cerrada (también con cero series), anulada o incompleta no se vuelve a empezar.
    assert.deepEqual(startable(withPlan), ["cita-4"]);

    // La cita no cambia: su estado va en la agenda.
    assert.deepEqual(Object.keys(occurrences[0]).sort(), ["date", "dayId", "occurrenceId", "plan"]);

    // @ts-expect-error la cita no lleva estado: va en la agenda
    typed<Occurrence>({ occurrenceId: "cita-1", plan: planRef, dayId: "d-a", date: "2027-01-04", status: "available" });
    // @ts-expect-error el estado es uno de los cuatro
    typed<OccurrenceState>({ occurrenceId: "cita-1", status: "pending" });
    // @ts-expect-error el estado se une por identidad, no por posición ni por fecha
    typed<OccurrenceState>({ date: "2027-01-04", status: "available" });
  });

  test("lo que el tipo no impide queda para los validadores, que aquí no se prueban", () => {
    const [first, ...others] = agenda.states;
    const repeated: PlanAgenda = { ...agenda, states: [...agenda.states, first] };
    const missing: PlanAgenda = { ...agenda, states: others };
    const repeatedInPlace: PlanAgenda = { ...agenda, states: [...others, others[0]] };
    const foreign: PlanAgenda = {
      ...agenda,
      states: [...others, { occurrenceId: "cita-de-otro-bloque", status: "available" }],
    };

    // Las cuatro compilan como lectura. Que no cuadran solo se ve comparando identidades.
    for (const incoherent of [repeated, missing, repeatedInPlace, foreign]) {
      const read: ReadWithPlan = { ...withPlan, agenda: incoherent };
      assert.equal(oneStatePerOccurrence(read), false);
    }

    // También compilan una frecuencia fuera de 1 a 7 y renovar en la primera aceptación. Las
    // rechazan el validador de Dominio y el servidor.
    typed<PlanDraft>({ ...earlierDraft, weeklyFrequency: 8 });
    typed<PlanDraft>({ ...earlierDraft, weeklyFrequency: 1.5 });
    typed<PlanAcceptance>({ action: "accept", baseVersion: 0, draftRev: 1, renewBlock: true });
  });

  test("el contrato sigue en la versión 3, con sus trece operaciones y sin agenda en las demás lecturas", () => {
    assert.equal(METHOD_CONTRACT_VERSION, 3);
    assert.equal(OPERATION_KINDS.length, 13);

    typed<ResourceRead<PlanDraft>>({ rev: 4, data: earlierDraft });
    typed<ResourceRead<PlanVersion>>({ rev: NEW_RESOURCE_REV, data: null });
    // @ts-expect-error las demás lecturas no llevan agenda
    typed<ResourceRead<PlanDraft>>({ rev: 4, data: earlierDraft, agenda: null });
  });
});
