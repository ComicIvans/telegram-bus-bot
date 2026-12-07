import type { Database } from './database.ts';
import { DAY_CODES, type DayCode } from '../time.ts';
import { normalizeLine, type TimeSlot } from '../validation.ts';
import { compareLines } from '../transit/lines.ts';
import type { TrackedBus } from '../notifications/logic.ts';

export interface Subscription {
  id: number;
  userId: number;
  chatId: number;
  stopId: string;
  line: string;
  days: DayCode[];
  timeSlots: TimeSlot[];
  /** Fecha YYYY-MM-DD (incluida) hasta la que está en pausa, o null. */
  pausedUntil: string | null;
}

export interface KnownStop {
  id: string;
  name: string;
  lines: string[];
}

export interface FavoriteStop {
  stopId: string;
  name: string | null;
}

interface SubscriptionRow {
  id: number;
  user_id: number;
  chat_id: number;
  stop_id: string;
  line: string;
  days: string;
  time_slots: string;
  paused_until: string | null;
}

/** Una fila con JSON corrupto no se descarta en silencio: se informa. */
export class InvalidRowError extends Error {
  override name = 'InvalidRowError';
}

function parseJsonArray(value: string, what: string, id: number): unknown[] {
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed;
  } catch {
    // se informa abajo
  }
  throw new InvalidRowError(`La suscripción ${id} tiene ${what} no válidos.`);
}

function toSubscription(row: SubscriptionRow): Subscription {
  const days = parseJsonArray(row.days, 'días', row.id).filter(
    (d): d is DayCode =>
      typeof d === 'string' && (DAY_CODES as readonly string[]).includes(d),
  );
  const timeSlots = parseJsonArray(row.time_slots, 'franjas', row.id).filter(
    (s): s is TimeSlot =>
      typeof s === 'object' &&
      s !== null &&
      typeof (s as TimeSlot).from === 'string' &&
      typeof (s as TimeSlot).to === 'string' &&
      /^\d{2}:\d{2}$/.test((s as TimeSlot).from) &&
      /^\d{2}:\d{2}$/.test((s as TimeSlot).to),
  );
  return {
    id: row.id,
    userId: row.user_id,
    chatId: row.chat_id,
    stopId: row.stop_id,
    line: row.line,
    days,
    timeSlots,
    pausedUntil: row.paused_until,
  };
}

function parseLines(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) {
      const lines = parsed
        .filter((l): l is string => typeof l === 'string')
        .map(normalizeLine)
        .filter(Boolean);
      return [...new Set(lines)].sort(compareLines);
    }
  } catch {
    // datos antiguos o corruptos: se ignoran
  }
  return [];
}

export type Repo = ReturnType<typeof createRepo>;

export function createRepo(db: Database) {
  const nowIso = () => new Date().toISOString();

  function getStop(id: string): KnownStop | null {
    const row = db
      .prepare('SELECT id, name, lines FROM stops WHERE id = ?')
      .get(id) as { id: string; name: string; lines: string } | undefined;
    return row
      ? { id: row.id, name: row.name, lines: parseLines(row.lines) }
      : null;
  }

  function findActiveSubscription(
    userId: number,
    stopId: string,
    line: string,
  ): Subscription | null {
    const row = db
      .prepare(
        'SELECT * FROM subscriptions WHERE user_id = ? AND stop_id = ? AND line = ? AND active = 1',
      )
      .get(userId, stopId, line) as SubscriptionRow | undefined;
    return row ? toSubscription(row) : null;
  }

  return {
    // --- Paradas conocidas -------------------------------------------------

    getStop,

    /** Guarda el nombre de una parada y añade líneas vistas en ella. */
    saveStop(id: string, name: string, lines: readonly string[] = []): void {
      const existing = getStop(id);
      const merged = [...new Set([...(existing?.lines ?? []), ...lines])]
        .map(normalizeLine)
        .filter(Boolean)
        .sort(compareLines);
      db.prepare(
        `INSERT INTO stops (id, name, lines, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           name = excluded.name, lines = excluded.lines, updated_at = excluded.updated_at`,
      ).run(id, name || existing?.name || id, JSON.stringify(merged), nowIso());
    },

    // --- Paradas favoritas (consultadas por cada usuario) ------------------

    recordStopQuery(userId: number, stopId: string): void {
      db.prepare(
        `INSERT INTO user_stops (user_id, stop_id, last_queried_at) VALUES (?, ?, ?)
         ON CONFLICT (user_id, stop_id) DO UPDATE SET
           last_queried_at = excluded.last_queried_at,
           query_count = query_count + 1`,
      ).run(userId, stopId, nowIso());
    },

    listFavoriteStops(userId: number, limit = 10): FavoriteStop[] {
      const rows = db
        .prepare(
          `SELECT us.stop_id AS stopId, s.name AS name
           FROM user_stops us LEFT JOIN stops s ON s.id = us.stop_id
           WHERE us.user_id = ?
           ORDER BY us.last_queried_at DESC
           LIMIT ?`,
        )
        .all(userId, limit) as unknown as FavoriteStop[];
      return rows.map((r) => ({ stopId: r.stopId, name: r.name }));
    },

    removeFavoriteStop(userId: number, stopId: string): boolean {
      const result = db
        .prepare('DELETE FROM user_stops WHERE user_id = ? AND stop_id = ?')
        .run(userId, stopId);
      return Number(result.changes) > 0;
    },

    // --- Suscripciones -----------------------------------------------------

    getSubscription(id: number): Subscription | null {
      const row = db
        .prepare('SELECT * FROM subscriptions WHERE id = ? AND active = 1')
        .get(id) as SubscriptionRow | undefined;
      return row ? toSubscription(row) : null;
    },

    findActiveSubscription,

    /**
     * Crea la suscripción o, si ya existe una igual (usuario, parada y línea),
     * actualiza sus días y franjas.
     */
    upsertSubscription(input: {
      userId: number;
      chatId: number;
      stopId: string;
      line: string;
      days: readonly DayCode[];
      timeSlots: readonly TimeSlot[];
    }): { subscription: Subscription; created: boolean } {
      const existing = findActiveSubscription(
        input.userId,
        input.stopId,
        input.line,
      );
      if (existing) {
        db.prepare(
          'UPDATE subscriptions SET days = ?, time_slots = ?, chat_id = ? WHERE id = ?',
        ).run(
          JSON.stringify(input.days),
          JSON.stringify(input.timeSlots),
          input.chatId,
          existing.id,
        );
      } else {
        db.prepare(
          `INSERT INTO subscriptions (user_id, chat_id, stop_id, line, days, time_slots)
           VALUES (?, ?, ?, ?, ?, ?)`,
        ).run(
          input.userId,
          input.chatId,
          input.stopId,
          input.line,
          JSON.stringify(input.days),
          JSON.stringify(input.timeSlots),
        );
      }
      const subscription = findActiveSubscription(
        input.userId,
        input.stopId,
        input.line,
      );
      if (!subscription) throw new Error('No se pudo guardar la suscripción.');
      return { subscription, created: !existing };
    },

    listUserSubscriptions(userId: number): Subscription[] {
      const rows = db
        .prepare(
          'SELECT * FROM subscriptions WHERE user_id = ? AND active = 1 ORDER BY stop_id, line',
        )
        .all(userId) as unknown as SubscriptionRow[];
      return rows.map(toSubscription);
    },

    /**
     * Todas las suscripciones activas. Las filas corruptas se devuelven aparte
     * para que quien llame pueda registrarlas sin que bloqueen al resto.
     */
    listActiveSubscriptions(): {
      subscriptions: Subscription[];
      invalid: InvalidRowError[];
    } {
      const rows = db
        .prepare('SELECT * FROM subscriptions WHERE active = 1')
        .all() as unknown as SubscriptionRow[];
      const subscriptions: Subscription[] = [];
      const invalid: InvalidRowError[] = [];
      for (const row of rows) {
        try {
          subscriptions.push(toSubscription(row));
        } catch (error) {
          if (error instanceof InvalidRowError) invalid.push(error);
          else throw error;
        }
      }
      return { subscriptions, invalid };
    },

    /** Da de baja una suscripción si pertenece al usuario. */
    deactivateSubscription(id: number, userId: number): boolean {
      const result = db
        .prepare(
          'UPDATE subscriptions SET active = 0 WHERE id = ? AND user_id = ? AND active = 1',
        )
        .run(id, userId);
      return Number(result.changes) > 0;
    },

    /**
     * Pausa una suscripción del usuario hasta `date` (incluido), sin acortar
     * una pausa más larga que ya tuviera. Devuelve false si no es suya o ya
     * no existe.
     */
    pauseSubscription(id: number, userId: number, date: string): boolean {
      const result = db
        .prepare(
          `UPDATE subscriptions
           SET paused_until = CASE
             WHEN paused_until IS NOT NULL AND paused_until > ? THEN paused_until
             ELSE ?
           END
           WHERE id = ? AND user_id = ? AND active = 1`,
        )
        .run(date, date, id, userId);
      return Number(result.changes) > 0;
    },

    /**
     * Pausa hasta `date` (incluido) todas las suscripciones del usuario, sin
     * acortar las que ya estaban pausadas hasta más tarde. Con null, las
     * reanuda todas.
     */
    setPausedUntil(userId: number, date: string | null): number {
      const result =
        date === null
          ? db
              .prepare(
                'UPDATE subscriptions SET paused_until = NULL WHERE user_id = ? AND active = 1',
              )
              .run(userId)
          : db
              .prepare(
                `UPDATE subscriptions
                 SET paused_until = CASE
                   WHEN paused_until IS NOT NULL AND paused_until > ? THEN paused_until
                   ELSE ?
                 END
                 WHERE user_id = ? AND active = 1`,
              )
              .run(date, date, userId);
      return Number(result.changes);
    },

    // --- Avisos enviados ---------------------------------------------------

    /**
     * Autobuses de la suscripción de los que ya se avisó y que aún no han
     * pasado (llegada estimada >= `sinceEpochMin`).
     */
    listTrackedBuses(
      subscriptionId: number,
      sinceEpochMin: number,
    ): TrackedBus[] {
      const rows = db
        .prepare(
          `SELECT id, arrival_epoch_min, threshold FROM sent_notifications
           WHERE subscription_id = ? AND arrival_epoch_min >= ?
           ORDER BY arrival_epoch_min`,
        )
        .all(subscriptionId, sinceEpochMin) as unknown as {
        id: number;
        arrival_epoch_min: number;
        threshold: number;
      }[];
      return rows.map((row) => ({
        id: Number(row.id),
        arrivalEpochMin: Number(row.arrival_epoch_min),
        threshold: Number(row.threshold),
      }));
    },

    /** Apunta un autobús nuevo del que se acaba de avisar. */
    trackBus(
      subscriptionId: number,
      arrivalEpochMin: number,
      threshold: number,
      date: string,
    ): void {
      db.prepare(
        `INSERT INTO sent_notifications
           (subscription_id, arrival_epoch_min, threshold, date)
         VALUES (?, ?, ?, ?)`,
      ).run(subscriptionId, arrivalEpochMin, threshold, date);
    },

    /** Actualiza la llegada estimada (y, si se avisó, el umbral) de un autobús. */
    updateTrackedBus(
      id: number,
      arrivalEpochMin: number,
      threshold: number,
      date: string,
    ): void {
      db.prepare(
        `UPDATE sent_notifications
         SET arrival_epoch_min = ?, threshold = ?, date = ?
         WHERE id = ?`,
      ).run(arrivalEpochMin, threshold, date, id);
    },

    /** Borra el historial de avisos anterior a `date` (YYYY-MM-DD). */
    pruneNotifications(beforeDate: string): number {
      const result = db
        .prepare('DELETE FROM sent_notifications WHERE date < ?')
        .run(beforeDate);
      return Number(result.changes);
    },

    // --- Estado interno ----------------------------------------------------

    getState(key: string): string | null {
      const row = db
        .prepare('SELECT value FROM app_state WHERE key = ?')
        .get(key) as { value: string } | undefined;
      return row?.value ?? null;
    },

    setState(key: string, value: string): void {
      db.prepare(
        `INSERT INTO app_state (key, value) VALUES (?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      ).run(key, value);
    },

    /** Chats a los que avisar de problemas generales (p. ej. web caída). */
    listActiveChatIds(): number[] {
      const rows = db
        .prepare(
          'SELECT DISTINCT chat_id AS chatId FROM subscriptions WHERE active = 1',
        )
        .all() as unknown as { chatId: number }[];
      return rows.map((r) => r.chatId);
    },
  };
}
