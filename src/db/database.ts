import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DAY_CODES } from '../time.ts';

export type Database = DatabaseSync;

function tableExists(db: Database, name: string): boolean {
  // Comparación exacta: "Stops" (Sequelize) no es "stops" (esquema nuevo).
  const row = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name);
  return row !== undefined;
}

function count(db: Database, sql: string): number {
  const row = db.prepare(sql).get() as { n: number } | undefined;
  return Number(row?.n ?? 0);
}

/**
 * Migraciones en orden. Cada una se ejecuta una sola vez dentro de una
 * transacción, y la versión se guarda en PRAGMA user_version. Lo que merezca
 * contarse en el registro se añade a `notes`.
 */
const MIGRATIONS: ReadonlyArray<(db: Database, notes: string[]) => void> = [
  // 1. Esquema inicial. Si existe la base de datos de la versión anterior
  //    (tablas de Sequelize), se importan sus datos y se borran sus tablas.
  (db, notes) => {
    const legacy = {
      stops: tableExists(db, 'Stops'),
      subscriptions: tableExists(db, 'Subscriptions'),
      notifications: tableExists(db, 'DailyNotifications'),
    };
    // Los nombres no distinguen mayúsculas: hay que apartar las tablas viejas
    // antes de crear las nuevas.
    if (legacy.stops) db.exec('ALTER TABLE Stops RENAME TO legacy_stops');
    if (legacy.subscriptions) {
      db.exec('ALTER TABLE Subscriptions RENAME TO legacy_subscriptions');
    }

    db.exec(`
      CREATE TABLE stops (
        id TEXT PRIMARY KEY CHECK (id <> ''),
        name TEXT NOT NULL CHECK (name <> ''),
        lines TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE subscriptions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        chat_id INTEGER NOT NULL,
        stop_id TEXT NOT NULL CHECK (stop_id <> ''),
        line TEXT NOT NULL CHECK (line <> ''),
        days TEXT NOT NULL,
        time_slots TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        paused_until TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE UNIQUE INDEX subscriptions_unique_active
        ON subscriptions (user_id, stop_id, line) WHERE active = 1;
      CREATE INDEX subscriptions_user ON subscriptions (user_id, active);

      CREATE TABLE sent_notifications (
        subscription_id INTEGER NOT NULL
          REFERENCES subscriptions (id) ON DELETE CASCADE,
        threshold INTEGER NOT NULL,
        arrival_epoch_min INTEGER NOT NULL,
        date TEXT NOT NULL,
        sent_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (subscription_id, threshold, arrival_epoch_min)
      );
      CREATE INDEX sent_notifications_date ON sent_notifications (date);

      CREATE TABLE user_stops (
        user_id INTEGER NOT NULL,
        stop_id TEXT NOT NULL,
        last_queried_at TEXT NOT NULL,
        query_count INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (user_id, stop_id)
      );

      CREATE TABLE app_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    if (legacy.stops) {
      db.exec(`
        INSERT OR IGNORE INTO stops (id, name, lines, updated_at)
        SELECT TRIM(id), TRIM(name), COALESCE(lines, '[]'), COALESCE(updatedAt, datetime('now'))
        FROM legacy_stops
        WHERE TRIM(COALESCE(id, '')) <> '' AND TRIM(COALESCE(name, '')) <> '';
        DROP TABLE legacy_stops;
      `);
    }
    if (legacy.subscriptions) {
      const total = count(db, 'SELECT COUNT(*) AS n FROM legacy_subscriptions');
      // La versión anterior no evitaba duplicados: si hay varias activas para
      // la misma parada y línea, se queda la última que se modificó.
      db.exec(`
        INSERT OR IGNORE INTO subscriptions
          (user_id, chat_id, stop_id, line, days, time_slots, active, created_at)
        SELECT userId, chatId, TRIM(stopId), UPPER(REPLACE(TRIM(line), ' ', '')),
               days, timeSlots, COALESCE(active, 1), COALESCE(createdAt, datetime('now'))
        FROM legacy_subscriptions
        WHERE TRIM(COALESCE(stopId, '')) <> '' AND TRIM(COALESCE(line, '')) <> ''
        ORDER BY COALESCE(updatedAt, createdAt) DESC, id DESC;
        DROP TABLE legacy_subscriptions;
      `);
      const imported = count(db, 'SELECT COUNT(*) AS n FROM subscriptions');
      notes.push(
        `Suscripciones importadas de la versión anterior: ${imported} de ${total}` +
          (imported < total
            ? ' (el resto no tenían parada o línea, o eran duplicadas)'
            : ''),
      );
    }
    // El historial de avisos antiguo no es compatible con la nueva lógica.
    if (legacy.notifications) db.exec('DROP TABLE DailyNotifications');
  },

  // 2. Historial de avisos por autobús (en lugar de por umbral). Solo guarda
  //    los avisos de los últimos días para no repetirlos: se puede rehacer.
  (db) => {
    db.exec(`
      DROP TABLE sent_notifications;
      -- Un registro por autobús avisado: su llegada estimada (que se va
      -- actualizando) y el menor umbral del que ya se avisó.
      CREATE TABLE sent_notifications (
        id INTEGER PRIMARY KEY,
        subscription_id INTEGER NOT NULL
          REFERENCES subscriptions (id) ON DELETE CASCADE,
        arrival_epoch_min INTEGER NOT NULL,
        threshold INTEGER NOT NULL,
        date TEXT NOT NULL
      );
      CREATE INDEX sent_notifications_bus
        ON sent_notifications (subscription_id, arrival_epoch_min);
      CREATE INDEX sent_notifications_date ON sent_notifications (date);
    `);
  },

  // 3. Franjas por día y varias suscripciones por parada y línea. Los días y
  //    las franjas (que valían para todos esos días) pasan a un único horario
  //    semanal: {"L": [{"from": "07:30", "to": "08:30"}], ...}.
  (db, notes) => {
    db.exec(`
      DROP INDEX IF EXISTS subscriptions_unique_active;
      ALTER TABLE subscriptions ADD COLUMN schedule TEXT NOT NULL DEFAULT '{}';
    `);
    const rows = db
      .prepare('SELECT id, days, time_slots, active FROM subscriptions')
      .all() as unknown as {
      id: number;
      days: string;
      time_slots: string;
      active: number;
    }[];
    const save = db.prepare(
      'UPDATE subscriptions SET schedule = ? WHERE id = ?',
    );
    const deactivate = db.prepare(
      'UPDATE subscriptions SET active = 0 WHERE id = ?',
    );
    const broken: number[] = [];
    for (const row of rows) {
      const schedule = legacySchedule(row.days, row.time_slots);
      if (schedule) {
        save.run(JSON.stringify(schedule), row.id);
      } else if (row.active) {
        // Sin días o sin franjas válidos nunca avisaba: se da de baja.
        deactivate.run(row.id);
        broken.push(row.id);
      }
    }
    db.exec(`
      ALTER TABLE subscriptions DROP COLUMN days;
      ALTER TABLE subscriptions DROP COLUMN time_slots;
    `);
    if (broken.length > 0) {
      notes.push(
        `Suscripciones dadas de baja por no tener días o franjas válidos: ${broken.join(', ')}`,
      );
    }
  },

  // 4. Avisos temporales: una sola franja (la de los próximos minutos) que
  //    caduca en el minuto absoluto `expires_at`. NULL = aviso de siempre.
  (db) => {
    db.exec('ALTER TABLE subscriptions ADD COLUMN expires_at INTEGER');
  },
];

const SLOT_TIME = /^\d{2}:\d{2}$/;

/**
 * Horario semanal a partir de los días y franjas de antes de la migración 3,
 * o null si no hay ningún día o ninguna franja que sirva.
 */
function legacySchedule(
  daysJson: string,
  slotsJson: string,
): Record<string, { from: string; to: string }[]> | null {
  let parsed: [unknown, unknown];
  try {
    parsed = [JSON.parse(daysJson), JSON.parse(slotsJson)];
  } catch {
    return null;
  }
  const [days, slots] = parsed;
  if (!Array.isArray(days) || !Array.isArray(slots)) return null;
  const validSlots = slots
    .filter(
      (s): s is { from: string; to: string } =>
        typeof s === 'object' &&
        s !== null &&
        typeof (s as { from?: unknown }).from === 'string' &&
        typeof (s as { to?: unknown }).to === 'string' &&
        SLOT_TIME.test((s as { from: string }).from) &&
        SLOT_TIME.test((s as { to: string }).to),
    )
    .map((s) => ({ from: s.from, to: s.to }));
  const validDays = DAY_CODES.filter((d) => days.includes(d));
  if (validSlots.length === 0 || validDays.length === 0) return null;
  return Object.fromEntries(validDays.map((d) => [d, validSlots]));
}

export const SCHEMA_VERSION = MIGRATIONS.length;

function userVersion(db: Database): number {
  const row = db.prepare('PRAGMA user_version').get() as
    { user_version: number } | undefined;
  return row?.user_version ?? 0;
}

/**
 * Aplica las migraciones pendientes. Devuelve la versión inicial; las notas de
 * las migraciones se añaden a `notes`.
 */
export function migrate(db: Database, notes: string[] = []): number {
  const initial = userVersion(db);
  if (initial > MIGRATIONS.length) {
    throw new Error(
      `La base de datos es de una versión más nueva (${initial}) que este código (${MIGRATIONS.length}).`,
    );
  }
  for (let version = initial; version < MIGRATIONS.length; version++) {
    db.exec('BEGIN IMMEDIATE');
    try {
      MIGRATIONS[version]?.(db, notes);
      db.exec(`PRAGMA user_version = ${version + 1}`);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return initial;
}

/**
 * Abre (o crea) la base de datos y la migra. Antes de migrar una base de datos
 * existente guarda una copia de seguridad junto a ella.
 */
export function openDatabase(file: string): {
  db: Database;
  backupPath: string | null;
  notes: string[];
} {
  const inMemory = file === ':memory:';
  if (!inMemory) mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  if (!inMemory) db.exec('PRAGMA journal_mode = WAL');

  let backupPath: string | null = null;
  const version = userVersion(db);
  const hasTables =
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' LIMIT 1")
      .get() !== undefined;
  if (!inMemory && hasTables && version < SCHEMA_VERSION) {
    backupPath = `${file}.bak-v${version}`;
    if (!existsSync(backupPath)) {
      db.prepare('VACUUM INTO ?').run(backupPath);
    }
  }

  const notes: string[] = [];
  migrate(db, notes);
  return { db, backupPath, notes };
}
