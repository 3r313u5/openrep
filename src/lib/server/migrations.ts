// Esquema SQL versionado. ensureSchema es idempotente y seguro con varias réplicas arrancando a la vez.
import type { SqlExecutor } from "./db.ts";
import { resolveHistoricalMilestones } from "./method-reader.ts";

interface Migration { id: string; statements: string[] }
export const MIGRATIONS: readonly Migration[] = [{
  id: "001_phase1_foundation",
  statements: [
    `CREATE TABLE users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      display_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('user','developer')),
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      default_zone TEXT NOT NULL DEFAULT 'Europe/Madrid',
      theme TEXT NOT NULL DEFAULT 'dark',
      ai_quota_tier TEXT NOT NULL CHECK (ai_quota_tier IN ('demo','standard','developer','unlimited')),
      weekly_ai_limit INTEGER NOT NULL CHECK (weekly_ai_limit >= 0),
      weekly_voice_limit INTEGER NOT NULL CHECK (weekly_voice_limit >= 0),
      created_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL
    )`,
    `CREATE TABLE user_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT UNIQUE NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      last_seen_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL
    )`,
    `CREATE INDEX user_sessions_user_idx ON user_sessions (user_id)`,
    // Una fila por semana guardada. Sin ella, una semana vaciada a propósito («Empezar en blanco»)
    // no se distinguiría de una semana que nunca se tocó.
    `CREATE TABLE training_weeks (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      week_monday TEXT NOT NULL CHECK (week_monday ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
      created_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL,
      PRIMARY KEY (user_id, week_monday)
    )`,
    // null !== 0: «sin dato» es la ausencia de fila; una fila con 0 es descanso explícito.
    `CREATE TABLE weekly_muscle_overrides (
      user_id TEXT NOT NULL,
      week_monday TEXT NOT NULL,
      muscle_id TEXT NOT NULL,
      direct_sets NUMERIC(5,1) NOT NULL CHECK (direct_sets >= 0 AND direct_sets <= 100),
      PRIMARY KEY (user_id, week_monday, muscle_id),
      FOREIGN KEY (user_id, week_monday) REFERENCES training_weeks(user_id, week_monday) ON DELETE CASCADE
    )`,
    // Cada pilar guarda valor actual y meta por separado: cualquiera de los dos puede faltar (NULL).
    `CREATE TABLE health_pillars_weekly (
      user_id TEXT NOT NULL,
      week_monday TEXT NOT NULL,
      pillar_id TEXT NOT NULL,
      current_value SMALLINT CHECK (current_value BETWEEN 0 AND 10),
      target_value SMALLINT CHECK (target_value BETWEEN 0 AND 10),
      PRIMARY KEY (user_id, week_monday, pillar_id),
      CHECK (current_value IS NOT NULL OR target_value IS NOT NULL),
      FOREIGN KEY (user_id, week_monday) REFERENCES training_weeks(user_id, week_monday) ON DELETE CASCADE
    )`,
    // Registro semanal por ejercicio. Por ejercicio no existe el cero: sin fila es «sin registrar».
    `CREATE TABLE weekly_exercise_sets (
      user_id TEXT NOT NULL,
      week_monday TEXT NOT NULL,
      exercise_id TEXT NOT NULL,
      sets INTEGER NOT NULL CHECK (sets BETWEEN 1 AND 60),
      PRIMARY KEY (user_id, week_monday, exercise_id),
      FOREIGN KEY (user_id, week_monday) REFERENCES training_weeks(user_id, week_monday) ON DELETE CASCADE
    )`,
    `CREATE TABLE quota_usage_weekly (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      week_monday TEXT NOT NULL,
      ai_requests INTEGER NOT NULL DEFAULT 0,
      voice_requests INTEGER NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL,
      PRIMARY KEY (user_id, week_monday)
    )`,
    `CREATE TABLE feature_flags (
      key TEXT PRIMARY KEY,
      description TEXT NOT NULL,
      enabled_global BOOLEAN NOT NULL DEFAULT FALSE,
      enabled_for_developers BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMPTZ NOT NULL
    )`,
  ],
}, {
  // Sesiones en vivo: cada sesión terminada es un registro propio, identificado por el UUID que crea
  // el cliente. El mapa las suma al leer; ningún flujo de sesiones toca las tablas de semanas.
  id: "002_live_sessions",
  statements: [
    `CREATE TABLE workout_sessions (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      id TEXT NOT NULL CHECK (id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
      week_monday TEXT NOT NULL CHECK (week_monday ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
      started_at TIMESTAMPTZ NOT NULL,
      completed_at TIMESTAMPTZ NOT NULL CHECK (completed_at >= started_at),
      status TEXT NOT NULL CHECK (status IN ('completed','voided')),
      plan_json JSONB NOT NULL,
      content_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL,
      PRIMARY KEY (user_id, id)
    )`,
    `CREATE INDEX workout_sessions_week_idx ON workout_sessions (user_id, week_monday)`,
    `CREATE INDEX workout_sessions_recent_idx ON workout_sessions (user_id, completed_at DESC)`,
    // null !== 0: NULL = sin dato; 0 kg y RIR 0 son explícitos. No hay serie con 0 repeticiones.
    `CREATE TABLE workout_sets (
      user_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      position SMALLINT NOT NULL CHECK (position >= 0 AND position < 300),
      exercise_id TEXT NOT NULL,
      reps SMALLINT CHECK (reps BETWEEN 1 AND 30),
      weight_kg NUMERIC(6,2) CHECK (weight_kg >= 0 AND weight_kg <= 1000),
      rir NUMERIC(3,1) CHECK (rir >= 0 AND rir <= 10),
      source TEXT NOT NULL CHECK (source IN ('tap','plan')),
      completed_at TIMESTAMPTZ NOT NULL,
      PRIMARY KEY (user_id, session_id, position),
      FOREIGN KEY (user_id, session_id) REFERENCES workout_sessions(user_id, id) ON DELETE CASCADE
    )`,
  ],
}, {
  id: "003_method",
  statements: [
    // Instalar el lector no habilita escritores. No hay un interruptor de administración web.
    `CREATE TABLE method_policy (
      singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
      readable BOOLEAN NOT NULL DEFAULT TRUE,
      enabled BOOLEAN NOT NULL DEFAULT FALSE CHECK (NOT enabled OR readable)
    )`,
    `INSERT INTO method_policy DEFAULT VALUES`,
    `CREATE TABLE method_accounts (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      dedup_scope TEXT CHECK (length(dedup_scope) BETWEEN 1 AND 120),
      receipt_count INTEGER NOT NULL DEFAULT 0 CHECK (receipt_count >= 0),
      cut BIGINT NOT NULL DEFAULT 0
    )`,
    `CREATE TABLE method_receipts (
      user_id TEXT NOT NULL REFERENCES method_accounts(user_id) ON DELETE CASCADE,
      op_id TEXT NOT NULL, kind TEXT NOT NULL, resource_id TEXT NOT NULL,
      applied_rev INTEGER NOT NULL CHECK (applied_rev > 0),
      fingerprint TEXT NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
      PRIMARY KEY (user_id, op_id)
    )`,
    `CREATE TABLE method_milestones (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      op_id TEXT, FOREIGN KEY (user_id, op_id) REFERENCES method_receipts(user_id, op_id)
    )`,
    `CREATE TABLE method_sources (
      user_id TEXT NOT NULL REFERENCES method_accounts(user_id) ON DELETE CASCADE,
      kind TEXT NOT NULL, origin_id TEXT NOT NULL, source_id TEXT NOT NULL, resource_id TEXT NOT NULL,
      PRIMARY KEY (user_id, kind, origin_id, source_id),
      UNIQUE (user_id, kind, resource_id)
    )`,
    `CREATE TABLE method_documents (
      user_id TEXT NOT NULL REFERENCES method_accounts(user_id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('profile','interview','draft','references','measures')),
      id TEXT NOT NULL, rev INTEGER NOT NULL CHECK (rev > 0), data JSONB,
      PRIMARY KEY (user_id, kind, id),
      CHECK (data IS NOT NULL OR kind IN ('references','measures'))
    )`,
    `CREATE TABLE method_versions (
      user_id TEXT NOT NULL REFERENCES method_accounts(user_id) ON DELETE CASCADE,
      plan_id TEXT NOT NULL, version INTEGER NOT NULL CHECK (version > 0), data JSONB NOT NULL,
      PRIMARY KEY (user_id, plan_id, version)
    )`,
    `CREATE TABLE method_agenda (
      user_id TEXT NOT NULL REFERENCES method_accounts(user_id) ON DELETE CASCADE,
      plan_id TEXT NOT NULL, day_id TEXT NOT NULL, cycle INTEGER NOT NULL CHECK (cycle >= 0),
      occurrence_id TEXT NOT NULL DEFAULT gen_random_uuid()::text,
      PRIMARY KEY (user_id, plan_id, day_id, cycle), UNIQUE (user_id, occurrence_id)
    )`,
    `CREATE TABLE method_occurrences (
      user_id TEXT NOT NULL, plan_id TEXT NOT NULL, version INTEGER NOT NULL,
      day_id TEXT NOT NULL, cycle INTEGER NOT NULL, scheduled_on DATE NOT NULL,
      PRIMARY KEY (user_id, plan_id, version, day_id, cycle),
      FOREIGN KEY (user_id, plan_id, version) REFERENCES method_versions ON DELETE CASCADE,
      FOREIGN KEY (user_id, plan_id, day_id, cycle) REFERENCES method_agenda ON DELETE CASCADE
    )`,
    `CREATE TABLE method_current (
      user_id TEXT PRIMARY KEY, rev INTEGER NOT NULL CHECK (rev > 0),
      plan_id TEXT NOT NULL, version INTEGER NOT NULL,
      FOREIGN KEY (user_id, plan_id, version) REFERENCES method_versions ON DELETE CASCADE
    )`,
    `CREATE TABLE method_proposals (
      user_id TEXT NOT NULL, plan_id TEXT NOT NULL, version INTEGER NOT NULL,
      id TEXT NOT NULL, rev INTEGER NOT NULL CHECK (rev IN (1,2)),
      pointer_rev INTEGER NOT NULL, review JSONB NOT NULL, proposal JSONB NOT NULL,
      PRIMARY KEY (user_id, id),
      FOREIGN KEY (user_id, plan_id, version) REFERENCES method_versions ON DELETE CASCADE
    )`,
    // La baja suma una revisión a la del último contenido, también para los originales de 002.
    `ALTER TABLE workout_sessions ADD COLUMN method_origin BOOLEAN NOT NULL DEFAULT FALSE`,
    `CREATE TABLE method_sessions (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      id TEXT NOT NULL, week_monday TEXT NOT NULL, started_at TIMESTAMPTZ NOT NULL, completed_at TIMESTAMPTZ NOT NULL,
      method_origin BOOLEAN NOT NULL, occurrence_id TEXT, habit_date TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('completed','voided')),
      content_rev INTEGER NOT NULL DEFAULT 1 CHECK (content_rev > 0),
      PRIMARY KEY (user_id, id), CHECK (method_origin OR occurrence_id IS NULL),
      FOREIGN KEY (user_id, occurrence_id) REFERENCES method_agenda(user_id, occurrence_id)
    )`,
    // La cabecera común incluye vacíos e isometrías, sin fabricarles una sesión en 002.
    `INSERT INTO method_sessions (user_id,id,week_monday,started_at,completed_at,method_origin,habit_date,status)
       SELECT user_id,id,week_monday,started_at,completed_at,FALSE,
              to_char(started_at AT TIME ZONE 'Europe/Madrid','YYYY-MM-DD'),status FROM workout_sessions`,
    `CREATE FUNCTION index_legacy_session() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         INSERT INTO method_sessions (user_id,id,week_monday,started_at,completed_at,method_origin,habit_date,status)
           VALUES (NEW.user_id,NEW.id,NEW.week_monday,NEW.started_at,NEW.completed_at,FALSE,
                   to_char(NEW.started_at AT TIME ZONE 'Europe/Madrid','YYYY-MM-DD'),NEW.status);
         RETURN NEW;
       END $$`,
    `CREATE TRIGGER index_legacy_session AFTER INSERT ON workout_sessions
       FOR EACH ROW WHEN (NOT NEW.method_origin) EXECUTE FUNCTION index_legacy_session()`,
    `CREATE UNIQUE INDEX workout_occurrence_idx ON method_sessions(user_id, occurrence_id)
       WHERE occurrence_id IS NOT NULL AND status = 'completed'`,
    `CREATE INDEX workout_history_idx ON method_sessions(user_id, started_at DESC, id)`,
    `CREATE INDEX method_week_idx ON method_sessions(user_id, week_monday)`,
    `CREATE TABLE method_closures (
      user_id TEXT NOT NULL, session_id TEXT NOT NULL, original JSONB NOT NULL,
      PRIMARY KEY (user_id, session_id),
      FOREIGN KEY (user_id, session_id) REFERENCES method_sessions ON DELETE CASCADE
    )`,
    `CREATE TABLE method_corrections (
      user_id TEXT NOT NULL, session_id TEXT NOT NULL, rev INTEGER NOT NULL CHECK (rev > 1),
      correction JSONB NOT NULL,
      PRIMARY KEY (user_id, session_id, rev),
      FOREIGN KEY (user_id, session_id) REFERENCES method_sessions ON DELETE CASCADE
    )`,
  ],
}, {
  id: "004_agenda",
  statements: [
    // También las bajas y los cierres sin detalle consumen la cita. La creación del índice
    // falla y revierte toda la actualización si 003 ya contiene dos ocupantes históricos.
    `CREATE UNIQUE INDEX method_occupied_idx ON method_sessions(user_id, occurrence_id)
       WHERE occurrence_id IS NOT NULL`,
    `CREATE TABLE method_blocks (
      user_id TEXT NOT NULL, plan_id TEXT NOT NULL,
      first_version INTEGER NOT NULL, first_cycle INTEGER NOT NULL CHECK (first_cycle >= 0),
      anchor_date DATE NOT NULL,
      PRIMARY KEY (user_id, plan_id, first_version),
      UNIQUE (user_id, plan_id, first_cycle),
      FOREIGN KEY (user_id, plan_id, first_version) REFERENCES method_versions ON DELETE CASCADE
    )`,
    // Solo 003 usaba lunes ISO y cuatro ciclos numerados desde cero. La clave única
    // impide elegir una de dos anclas contradictorias. Ninguna instantánea se reescribe.
    `INSERT INTO method_blocks (user_id,plan_id,first_version,first_cycle,anchor_date)
       SELECT user_id,plan_id,min(version),cycle - cycle % 4,
              date_trunc('week',scheduled_on::timestamp)::date - 7 * (cycle % 4)
       FROM method_occurrences GROUP BY 1,2,4,5`,
  ],
}];

// Interruptores de lo que llega en fases posteriores. Hoy no encienden nada: existen para que
// el Panel Dev ya pueda prepararlos.
export const INITIAL_FLAGS = [
  { key: "ai_adaptations", description: "Adaptaciones de sesión con IA (cuota semanal en la cuenta gratuita).", enabledGlobal: false, enabledForDevelopers: true },
  { key: "interview_ai", description: "Entrevista personalizada de 9 bloques.", enabledGlobal: false, enabledForDevelopers: true },
  { key: "coach_voice", description: "Coach en tiempo real por voz o texto.", enabledGlobal: false, enabledForDevelopers: true },
  { key: "nutrition_ai", description: "Planificador nutricional con IA.", enabledGlobal: false, enabledForDevelopers: true },
  { key: "timetuck_bridge", description: "Puente para enviar las sesiones a TimeTuck.", enabledGlobal: false, enabledForDevelopers: true },
  { key: "health_connector_beta", description: "Conector de salud (Oura, Fitbit e ingesta móvil).", enabledGlobal: false, enabledForDevelopers: false },
] as const;

// Clave fija del bloqueo consultivo de migraciones de OpenRep (distinta de la de TimeTuck).
const MIGRATION_LOCK = 673_904_118;

async function migrate(db: SqlExecutor) {
  await db.transaction(async tx => {
    // Variante transaccional de pg_advisory_lock: se libera sola al terminar la transacción,
    // así que no puede quedar retenida en una conexión devuelta al pool.
    await tx.query(`SELECT pg_advisory_xact_lock(${MIGRATION_LOCK})`);
    await tx.query(`CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL)`);
    const applied = new Set((await tx.query<{ id: string }>(`SELECT id FROM schema_migrations`)).map(row => row.id));
    for (const migration of MIGRATIONS) {
      if (applied.has(migration.id)) continue;
      for (const statement of migration.statements) await tx.query(statement);
      if (migration.id === "003_method") await resolveHistoricalMilestones(tx);
      await tx.query(`INSERT INTO schema_migrations (id, applied_at) VALUES ($1, now())`, [migration.id]);
    }
    for (const flag of INITIAL_FLAGS) {
      await tx.query(
        `INSERT INTO feature_flags (key, description, enabled_global, enabled_for_developers, updated_at)
         VALUES ($1, $2, $3, $4, now()) ON CONFLICT (key) DO NOTHING`,
        [flag.key, flag.description, flag.enabledGlobal, flag.enabledForDevelopers]);
    }
  });
}

// Las llamadas concurrentes de una misma instancia esperan a la ejecución en curso.
const running = new WeakMap<SqlExecutor, Promise<void>>();
export function ensureSchema(db: SqlExecutor): Promise<void> {
  const previous = running.get(db) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(() => migrate(db));
  running.set(db, next);
  return next;
}
