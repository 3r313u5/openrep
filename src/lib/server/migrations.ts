// Esquema SQL versionado. ensureSchema es idempotente y seguro con varias réplicas arrancando a la vez.
import type { SqlExecutor } from "./db.ts";

interface Migration { id: string; statements: string[] }
const MIGRATIONS: Migration[] = [{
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
