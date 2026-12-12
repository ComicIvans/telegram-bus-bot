import type { Database } from './database.ts';
import { DAY_CODES, epochMinute } from '../time.ts';
import {
  normalizeLine,
  scheduleDays,
  type TimeSlot,
  type WeekSchedule,
} from '../validation.ts';
import { compareLines } from '../transit/lines.ts';
import type { TrackedBus } from '../notifications/logic.ts';

export interface Subscription {
  id: number;
  userId: number;
  chatId: number;
  stopId: string;
  line: string;
  /** Franjas de cada día de la semana. */
  schedule: WeekSchedule;
  /** Fecha YYYY-MM-DD (incluida) hasta la que está en pausa, o null. */
  pausedUntil: string | null;
  /**
   * Solo en los avisos temporales: minuto absoluto en que caducan. Su horario
   * es una única franja, la de los minutos que se vigilan.
   */
  expiresAt: number | null;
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
  schedule: string;
  paused_until: string | null;
  expires_at: number | null;
}

/** Una fila con JSON corrupto no se descarta en silencio: se informa. */
export class InvalidRowError extends Error {
  override name = 'InvalidRowError';
}

const SLOT_TIME = /^\d{2}:\d{2}$/;

function isTimeSlot(value: unknown): value is TimeSlot {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as TimeSlot).from === 'string' &&
    typeof (value as TimeSlot).to === 'string' &&
    SLOT_TIME.test((value as TimeSlot).from) &&
    SLOT_TIME.test((value as TimeSlot).to)
  );
}

/**
 * Lee el horario guardado. Las franjas mal formadas se ignoran; si no queda
 * ningún día con franjas, la fila se da por corrupta.
 */
function parseSchedule(value: string, id: number): WeekSchedule {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    parsed = null;
  }
  const schedule: WeekSchedule = {};
  if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
    const raw = parsed as Record<string, unknown>;
    for (const day of DAY_CODES) {
      const slots = raw[day];
      if (!Array.isArray(slots)) continue;
      const valid = slots
        .filter(isTimeSlot)
        .map((s) => ({ from: s.from, to: s.to }));
      if (valid.length > 0) schedule[day] = valid;
    }
  }
  if (scheduleDays(schedule).length === 0) {
    throw new InvalidRowError(
      `La suscripción ${id} no tiene un horario válido.`,
    );
  }
  return schedule;
}

function toSubscription(row: SubscriptionRow): Subscription {
  return {
    id: row.id,
    userId: row.user_id,
    chatId: row.chat_id,
    stopId: row.stop_id,
    line: row.line,
    schedule: parseSchedule(row.schedule, row.id),
    pausedUntil: row.paused_until,
    expiresAt: row.expires_at === null ? null : Number(row.expires_at),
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

  function getSubscription(id: number): Subscription | null {
    const row = db
      .prepare('SELECT * FROM subscriptions WHERE id = ? AND active = 1')
      .get(id) as SubscriptionRow | undefined;
    return row ? toSubscription(row) : null;
  }

  const nowMinute = () => epochMinute(new Date());

  /** Da de baja los avisos temporales del usuario para esa parada y línea. */
  function cancelTemporaryFor(group: {
    userId: number;
    stopId: string;
    line: string;
  }): number {
    const result = db
      .prepare(
        `UPDATE subscriptions SET active = 0
         WHERE user_id = ? AND stop_id = ? AND line = ? AND active = 1
           AND expires_at IS NOT NULL`,
      )
      .run(group.userId, group.stopId, group.line);
    return Number(result.changes);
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

    getSubscription,

    /**
     * Cuántos avisos activos (sin contar los temporales) tiene el usuario para
     * esta parada y línea.
     */
    countSubscriptions(userId: number, stopId: string, line: string): number {
      const row = db
        .prepare(
          'SELECT COUNT(*) AS n FROM subscriptions WHERE user_id = ? AND stop_id = ? AND line = ? AND active = 1 AND expires_at IS NULL',
        )
        .get(userId, stopId, line) as { n: number } | undefined;
      return Number(row?.n ?? 0);
    },

    /**
     * Crea una suscripción. Puede haber varias para la misma parada y línea
     * (por ejemplo, para pausarlas o borrarlas por separado); el comprobador
     * no avisa dos veces del mismo autobús.
     */
    createSubscription(input: {
      userId: number;
      chatId: number;
      stopId: string;
      line: string;
      schedule: WeekSchedule;
      /** Solo para los avisos temporales (ver Subscription.expiresAt). */
      expiresAt?: number;
    }): Subscription {
      const result = db
        .prepare(
          `INSERT INTO subscriptions (user_id, chat_id, stop_id, line, schedule, expires_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.userId,
          input.chatId,
          input.stopId,
          input.line,
          JSON.stringify(input.schedule),
          input.expiresAt ?? null,
        );
      const subscription = getSubscription(Number(result.lastInsertRowid));
      if (!subscription) throw new Error('No se pudo guardar la suscripción.');
      return subscription;
    },

    /**
     * Cambia el horario de una suscripción del usuario (y el chat al que
     * avisar). Devuelve null si no es suya, ya no existe o es temporal.
     */
    updateSchedule(
      id: number,
      userId: number,
      chatId: number,
      schedule: WeekSchedule,
    ): Subscription | null {
      const result = db
        .prepare(
          'UPDATE subscriptions SET schedule = ?, chat_id = ? WHERE id = ? AND user_id = ? AND active = 1 AND expires_at IS NULL',
        )
        .run(JSON.stringify(schedule), chatId, id, userId);
      return Number(result.changes) > 0 ? getSubscription(id) : null;
    },

    /** Avisos activos del usuario, sin los temporales ya caducados. */
    listUserSubscriptions(
      userId: number,
      nowEpochMin = nowMinute(),
    ): Subscription[] {
      const rows = db
        .prepare(
          `SELECT * FROM subscriptions
           WHERE user_id = ? AND active = 1 AND (expires_at IS NULL OR expires_at > ?)
           ORDER BY stop_id, line, id`,
        )
        .all(userId, nowEpochMin) as unknown as SubscriptionRow[];
      return rows.map(toSubscription);
    },

    /**
     * Todas las suscripciones activas, sin los avisos temporales ya
     * caducados. Las filas corruptas se devuelven aparte para que quien llame
     * pueda registrarlas sin que bloqueen al resto.
     */
    listActiveSubscriptions(nowEpochMin = nowMinute()): {
      subscriptions: Subscription[];
      invalid: InvalidRowError[];
    } {
      const rows = db
        .prepare(
          'SELECT * FROM subscriptions WHERE active = 1 AND (expires_at IS NULL OR expires_at > ?)',
        )
        .all(nowEpochMin) as unknown as SubscriptionRow[];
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

    /**
     * Da de baja los avisos temporales que ya han caducado. Devuelve cuántos.
     */
    expireSubscriptions(nowEpochMin: number): number {
      const result = db
        .prepare(
          'UPDATE subscriptions SET active = 0 WHERE active = 1 AND expires_at IS NOT NULL AND expires_at <= ?',
        )
        .run(nowEpochMin);
      return Number(result.changes);
    },

    /**
     * Crea un aviso temporal y da de baja los temporales que el usuario
     * tuviera para la misma parada y línea: el nuevo los sustituye.
     */
    createTemporarySubscription(input: {
      userId: number;
      chatId: number;
      stopId: string;
      line: string;
      schedule: WeekSchedule;
      expiresAt: number;
    }): Subscription {
      db.exec('BEGIN IMMEDIATE');
      try {
        cancelTemporaryFor(input);
        const result = db
          .prepare(
            `INSERT INTO subscriptions (user_id, chat_id, stop_id, line, schedule, expires_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(
            input.userId,
            input.chatId,
            input.stopId,
            input.line,
            JSON.stringify(input.schedule),
            input.expiresAt,
          );
        db.exec('COMMIT');
        const subscription = getSubscription(Number(result.lastInsertRowid));
        if (!subscription) throw new Error('No se pudo guardar el aviso.');
        return subscription;
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK');
        throw error;
      }
    },

    cancelTemporaryFor,

    /** Da de baja un aviso temporal si pertenece al usuario. */
    cancelTemporarySubscription(id: number, userId: number): boolean {
      const result = db
        .prepare(
          'UPDATE subscriptions SET active = 0 WHERE id = ? AND user_id = ? AND active = 1 AND expires_at IS NOT NULL',
        )
        .run(id, userId);
      return Number(result.changes) > 0;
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
     * Pausa hasta `date` (incluido) la suscripción y las demás del usuario
     * para la misma parada y línea, sin acortar una pausa más larga que ya
     * tuvieran: el botón «No avisar más hoy» vale para esa línea en esa
     * parada. Los avisos temporales no se pausan: se cancelan aparte.
     * Devuelve false si no es suya o no queda ninguna activa.
     */
    pauseSubscription(id: number, userId: number, date: string): boolean {
      const result = db
        .prepare(
          `UPDATE subscriptions
           SET paused_until = CASE
             WHEN paused_until IS NOT NULL AND paused_until > ? THEN paused_until
             ELSE ?
           END
           WHERE user_id = ? AND active = 1 AND expires_at IS NULL
             AND (stop_id, line) = (
               SELECT stop_id, line FROM subscriptions WHERE id = ? AND user_id = ?
             )`,
        )
        .run(date, date, userId, id, userId);
      return Number(result.changes) > 0;
    },

    /**
     * Pausa hasta `date` (incluido) todas las suscripciones del usuario
     * (salvo los avisos temporales), sin acortar las que ya estaban pausadas
     * hasta más tarde. Con null, las reanuda todas.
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
                 WHERE user_id = ? AND active = 1 AND expires_at IS NULL`,
              )
              .run(date, date, userId);
      return Number(result.changes);
    },

    // --- Avisos enviados ---------------------------------------------------

    /**
     * Autobuses de los que ya se avisó a este usuario en este chat, de esta
     * línea en esta parada, y que aún no han pasado (llegada estimada >=
     * `sinceEpochMin`). Cuenta los de todas sus suscripciones, también las
     * borradas, para no avisar dos veces del mismo autobús.
     */
    listTrackedBuses(
      group: { userId: number; chatId: number; stopId: string; line: string },
      sinceEpochMin: number,
    ): TrackedBus[] {
      const rows = db
        .prepare(
          `SELECT n.id, n.arrival_epoch_min, n.threshold
           FROM sent_notifications n
           JOIN subscriptions s ON s.id = n.subscription_id
           WHERE s.user_id = ? AND s.chat_id = ? AND s.stop_id = ? AND s.line = ?
             AND n.arrival_epoch_min >= ?
           ORDER BY n.arrival_epoch_min`,
        )
        .all(
          group.userId,
          group.chatId,
          group.stopId,
          group.line,
          sinceEpochMin,
        ) as unknown as {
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
