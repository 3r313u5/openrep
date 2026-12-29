import type { Occurrence, PlanVersion } from "../method/contracts.ts";
import { RULES } from "../method/rules.ts";
import { prepareOccurrence } from "../method/session.ts";
import { monday, weekFromInput } from "../training-model.ts";
import type { SqlExecutor } from "./db.ts";
import { missing } from "./method-access.ts";
import { readDocument } from "./method-documents.ts";

// Un bloque de agenda con repeticiones semanales. La fecha es editable, la clave de la
// repetición es (titular, plan, día estable, ciclo). Las versiones conservan sus propios enlaces.
const cycles = RULES["review.blockWeeks"].value;

export async function schedulePlan(db: SqlExecutor, user: string, version: PlanVersion) {
  const { planId, version: v } = version.plan;
  const schedule = (await readDocument(db, user, "interview", "self")).data?.answers.schedule;
  const weekdays = schedule?.state === "answered" && schedule.value.kind === "fixed_days"
    ? [...schedule.value.weekdays].sort((a, b) => a - b) : [];
  const week = monday(new Date(version.acceptedAt));
  const [last] = await db.query<{ first: number; last: number; starts: string; ends: string }>(
    `SELECT min(cycle) AS first, max(cycle) AS last, min(scheduled_on)::text AS starts, max(scheduled_on)::text AS ends
       FROM method_occurrences WHERE user_id = $1 AND plan_id = $2 AND version < $3
       GROUP BY version ORDER BY version DESC LIMIT 1`, [user, planId, v]);
  // Conservar el bloque durante la edición. Al programar un bloque ya agotado se asignan
  // ciclos nuevos. Una lectura nunca genera días pendientes ni avanza la agenda.
  const continuing = last && last.ends >= week;
  const first = continuing ? last.first : last ? last.last + 1 : 0;
  const anchor = continuing ? weekFromInput(last.starts) : week;
  const days = version.days.map((d, index) => ({ day_id: d.dayId, offset_days: (weekdays[index] ?? (index % 7) + 1) - 1 }));
  const args = [user, planId, JSON.stringify(days), first, cycles, v, anchor];
  const rows = `SELECT d.day_id,d.offset_days,i AS step
     FROM jsonb_to_recordset($3::jsonb) d(day_id text, offset_days int) CROSS JOIN generate_series(0,$5::int-1) i`;
  await db.query(`INSERT INTO method_agenda(user_id,plan_id,day_id,cycle)
    SELECT $1,$2,day_id,$4::int+step FROM (${rows}) AS slots
    ON CONFLICT (user_id,plan_id,day_id,cycle) DO NOTHING`, args.slice(0, 5));
  await db.query(`INSERT INTO method_occurrences(user_id,plan_id,day_id,cycle,version,scheduled_on)
    SELECT $1,$2,day_id,$4::int+step,$6,$7::date+(7*step+offset_days) FROM (${rows}) AS slots`, args);
  // Contrastar dentro de la transacción todas las citas preparadas antes de publicar el puntero.
  await occurrences(db, user, version);
}

const agenda = `FROM method_occurrences o JOIN method_agenda a USING (user_id,plan_id,day_id,cycle)
  WHERE o.user_id = $1 AND o.plan_id = $2 AND o.version = $3`;

export async function occurrences(db: SqlExecutor, user: string, version: PlanVersion): Promise<Occurrence[]> {
  const { plan } = version;
  const rows = await db.query<{ occurrenceId: string; dayId: string; date: string }>(
    `SELECT a.occurrence_id AS "occurrenceId", o.day_id AS "dayId", o.scheduled_on::text AS date
     ${agenda} ORDER BY o.scheduled_on, o.day_id, o.cycle`, [user, plan.planId, plan.version]);
  if (rows.length !== version.days.length * cycles) {
    throw new Error("Agenda incompleta");
  }
  return rows.map(row => prepareOccurrence(row.occurrenceId, version, row.dayId, row.date));
}

export async function requireOccurrence(db: SqlExecutor, user: string, version: PlanVersion, dayId: string, id: string) {
  const rows = await db.query(`SELECT 1 ${agenda} AND o.day_id=$4 AND a.occurrence_id=$5`,
    [user, version.plan.planId, version.plan.version, dayId, id]);
  if (!rows.length) missing();
}
