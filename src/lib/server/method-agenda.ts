import { materializeAgenda, scheduleConflict } from "../method/agenda.ts";
import type { AgendaInput } from "../method/agenda.ts";
import type { PlanAgenda, PlanVersion } from "../method/contracts.ts";
import { RULES } from "../method/rules.ts";
import { prepareOccurrence } from "../method/session.ts";
import { habitDateAt } from "../method/validation.ts";
import type { SqlExecutor } from "./db.ts";
import { conflict, missing } from "./method-access.ts";
import { occurrenceStates } from "./method-reader.ts";

const cycles = RULES["review.blockWeeks"].value;

export function requireSchedule(plan: AgendaInput) {
  if (scheduleConflict(plan)) conflict("revision_conflict");
}

// Limitar el tratamiento de RangeError al cálculo de Dominio. Un fallo SQL se propaga.
export function scheduleChange<T>(calculate: () => T): T {
  try { return calculate(); }
  catch (error) {
    if (error instanceof RangeError) conflict("revision_conflict");
    throw error;
  }
}

// La primera versión de cada bloque fija su ancla y reserva una serie de ciclos
// disjunta. Restaurar una versión antigua no vuelve a su bloque anterior.
async function blockAt(db: SqlExecutor, user: string, planId: string, version: number) {
  const [block] = await db.query<{ first: number; anchor: string }>(
    `SELECT first_cycle AS first, anchor_date::text AS anchor FROM method_blocks
     WHERE user_id = $1 AND plan_id = $2 AND first_version <= $3 ORDER BY first_version DESC LIMIT 1`,
    [user, planId, version]);
  if (!block) throw new Error("Bloque de agenda ausente");
  return block;
}

async function newBlockDate(db: SqlExecutor, user: string, acceptedAt: string) {
  // La cuenta ya está bloqueada. Una zona ausente o inválida usa el calendario por defecto de Dominio.
  const [account] = await db.query<{ default_zone: string | null }>(
    `SELECT default_zone FROM users WHERE id = $1`, [user]);
  if (!account) missing();
  return habitDateAt(acceptedAt, account.default_zone ?? undefined) ?? habitDateAt(acceptedAt);
}

export async function schedulePlan(db: SqlExecutor, user: string, version: PlanVersion, renew: boolean) {
  const { planId, version: v } = version.plan;
  const previous = v > 1 ? await blockAt(db, user, planId, v - 1) : null;
  const first = (previous?.first ?? 0) + (renew ? cycles : 0);
  const anchor = previous && !renew ? previous.anchor : await newBlockDate(db, user, version.acceptedAt);
  if (!anchor) conflict("revision_conflict");
  if (!previous || renew) {
    await db.query(`INSERT INTO method_blocks(user_id,plan_id,first_version,first_cycle,anchor_date)
      VALUES ($1,$2,$3,$4,$5)`, [user, planId, v, first, anchor]);
  }
  const dates = scheduleChange(() => materializeAgenda(anchor, version));
  // Una misma clave estable reutiliza el ID incluso si cambian fecha, orden o versión.
  const args = [user, planId, first, JSON.stringify(dates)];
  const slots = `FROM jsonb_to_recordset($4::jsonb) d("dayId" text, cycle int, date date)`;
  await db.query(`INSERT INTO method_agenda(user_id,plan_id,day_id,cycle)
    SELECT $1,$2,"dayId",$3::int+cycle ${slots}
    ON CONFLICT (user_id,plan_id,day_id,cycle) DO NOTHING`, args);
  await db.query(`INSERT INTO method_occurrences(user_id,plan_id,day_id,cycle,version,scheduled_on)
    SELECT $1,$2,"dayId",$3::int+cycle,$5,date ${slots}`, [...args, v]);
  await snapshot(db, user, version);
}

async function snapshot(db: SqlExecutor, user: string, version: PlanVersion) {
  const { planId, version: v } = version.plan;
  const { first, anchor } = await blockAt(db, user, planId, v);
  const rows = await db.query<{ occurrenceId: string; dayId: string; date: string; cycle: number }>(
    `SELECT a.occurrence_id AS "occurrenceId", o.day_id AS "dayId", o.scheduled_on::text AS date, o.cycle
     FROM method_occurrences o JOIN method_agenda a USING (user_id,plan_id,day_id,cycle)
     WHERE o.user_id = $1 AND o.plan_id = $2 AND o.version = $3
     ORDER BY o.scheduled_on, o.day_id, o.cycle`, [user, planId, v]);
  // El contraste entre estados y citas no detecta una ausencia común. Cada par (día, ciclo)
  // del bloque debe aparecer una sola vez, aunque se haya movido la fecha de la cita.
  const expected = new Map(version.days.map(day =>
    [day.dayId, new Set(Array.from({ length: cycles }, (_, i) => first + i))]));
  if (!rows.length || rows.length !== version.days.length * cycles ||
      rows.some(row => !expected.get(row.dayId)?.delete(row.cycle)) ||
      new Set(rows.map(r => r.occurrenceId)).size !== rows.length) {
    throw new Error("Agenda incompleta");
  }
  const occurrences = rows.map(row => prepareOccurrence(row.occurrenceId, version, row.dayId, row.date));
  return { anchor, occurrences };
}

export async function readAgenda(db: SqlExecutor, user: string, version: PlanVersion) {
  const { anchor, occurrences } = await snapshot(db, user, version);
  const ids = occurrences.map(o => o.occurrenceId);
  const agenda: PlanAgenda = { anchorDate: anchor, states: await occurrenceStates(db, user, ids) };
  return { occurrences, agenda };
}

export async function requireOccurrence(db: SqlExecutor, user: string, version: PlanVersion, dayId: string, id: string) {
  const { occurrences } = await snapshot(db, user, version);
  if (!occurrences.some(o => o.dayId === dayId && o.occurrenceId === id)) missing();
}
