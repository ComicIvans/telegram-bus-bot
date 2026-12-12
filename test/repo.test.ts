import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate, SCHEMA_VERSION } from '../src/db/database.ts';
import { createRepo } from '../src/db/repo.ts';
import { memoryRepo } from './helpers.ts';

/** Esquema exacto que creaba Sequelize en la versión anterior del bot. */
const LEGACY_SCHEMA = `
CREATE TABLE \`Stops\` (\`id\` VARCHAR(255) PRIMARY KEY, \`name\` VARCHAR(255) NOT NULL, \`lines\` TEXT NOT NULL, \`createdAt\` DATETIME NOT NULL, \`updatedAt\` DATETIME NOT NULL);
CREATE TABLE \`Subscriptions\` (\`id\` INTEGER PRIMARY KEY AUTOINCREMENT, \`userId\` INTEGER NOT NULL, \`chatId\` INTEGER NOT NULL, \`stopId\` VARCHAR(255) NOT NULL, \`line\` VARCHAR(255) NOT NULL, \`active\` TINYINT(1) DEFAULT 1, \`days\` TEXT NOT NULL DEFAULT '[]', \`timeSlots\` TEXT NOT NULL DEFAULT '[]', \`createdAt\` DATETIME NOT NULL, \`updatedAt\` DATETIME NOT NULL);
CREATE TABLE \`DailyNotifications\` (\`id\` INTEGER PRIMARY KEY AUTOINCREMENT, \`subscriptionId\` INTEGER NOT NULL, \`date\` VARCHAR(255) NOT NULL, \`threshold\` INTEGER NOT NULL, \`createdAt\` DATETIME NOT NULL, \`updatedAt\` DATETIME NOT NULL);
`;

/** Tabla de suscripciones de las versiones 1 y 2 del esquema. */
const V2_SUBSCRIPTIONS = `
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
`;

describe('migraciones', () => {
  it('crea el esquema en una base de datos vacía', () => {
    const db = new DatabaseSync(':memory:');
    assert.equal(migrate(db), 0);
    const version = db.prepare('PRAGMA user_version').get() as {
      user_version: number;
    };
    assert.equal(version.user_version, SCHEMA_VERSION);
    // Ejecutarlas otra vez no hace nada.
    assert.equal(migrate(db), SCHEMA_VERSION);
  });

  it('rehace el historial de avisos de una base de datos de la versión 1', () => {
    const db = new DatabaseSync(':memory:');
    migrate(db);
    // Tablas tal y como las creaba la versión 1 del esquema.
    db.exec(`
      DROP TABLE sent_notifications;
      DROP TABLE subscriptions;
      ${V2_SUBSCRIPTIONS}
      CREATE TABLE sent_notifications (
        subscription_id INTEGER NOT NULL,
        threshold INTEGER NOT NULL,
        arrival_epoch_min INTEGER NOT NULL,
        date TEXT NOT NULL,
        sent_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (subscription_id, threshold, arrival_epoch_min)
      );
      INSERT INTO sent_notifications VALUES (1, 15, 1000, '2026-12-07', '');
      PRAGMA user_version = 1;
    `);
    assert.equal(migrate(db), 1);
    const repo = createRepo(db);
    const subscription = repo.createSubscription({
      userId: 1,
      chatId: 1,
      stopId: '1512',
      line: '4',
      schedule: { L: [{ from: '07:30', to: '08:30' }] },
    });
    assert.deepEqual(repo.listTrackedBuses(subscription, 0), []);
    repo.trackBus(subscription.id, 1000, 15, '2026-12-07');
    assert.equal(repo.listTrackedBuses(subscription, 0).length, 1);
  });

  it('pasa los días y franjas de la versión 2 a un horario por día', () => {
    const db = new DatabaseSync(':memory:');
    // Esquema de la versión 2: subscriptions con días y franjas comunes.
    db.exec(`
      ${V2_SUBSCRIPTIONS}
      CREATE TABLE sent_notifications (
        id INTEGER PRIMARY KEY,
        subscription_id INTEGER NOT NULL
          REFERENCES subscriptions (id) ON DELETE CASCADE,
        arrival_epoch_min INTEGER NOT NULL,
        threshold INTEGER NOT NULL,
        date TEXT NOT NULL
      );
      CREATE TABLE stops (id TEXT PRIMARY KEY, name TEXT NOT NULL, lines TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL DEFAULT (datetime('now')));
      CREATE TABLE user_stops (user_id INTEGER NOT NULL, stop_id TEXT NOT NULL, last_queried_at TEXT NOT NULL, query_count INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (user_id, stop_id));
      CREATE TABLE app_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO subscriptions (user_id, chat_id, stop_id, line, days, time_slots, paused_until)
        VALUES (1, 1, '1512', '4', '["L","X"]', '[{"from":"07:30","to":"08:30"},{"from":"14:00","to":"15:00"}]', '2026-12-07');
      INSERT INTO subscriptions (user_id, chat_id, stop_id, line, days, time_slots)
        VALUES (1, 1, '1512', 'C30', 'no-json', '[]');
      INSERT INTO sent_notifications (subscription_id, arrival_epoch_min, threshold, date)
        VALUES (1, 1000, 15, '2026-12-07');
      PRAGMA user_version = 2;
    `);
    const notes: string[] = [];
    assert.equal(migrate(db, notes), 2);
    const repo = createRepo(db);
    const { subscriptions, invalid } = repo.listActiveSubscriptions();
    assert.equal(invalid.length, 0);
    assert.equal(subscriptions.length, 1);
    const slots = [
      { from: '07:30', to: '08:30' },
      { from: '14:00', to: '15:00' },
    ];
    assert.deepEqual(subscriptions[0]?.schedule, { L: slots, X: slots });
    assert.equal(subscriptions[0]?.pausedUntil, '2026-12-07');
    // La rota se da de baja y se cuenta en las notas.
    assert.match(notes.join(' '), /dadas de baja.*: 2/);
    // El historial de avisos se conserva.
    assert.equal(repo.listTrackedBuses(subscriptions[0], 0).length, 1);
    // Ya se pueden crear varias para la misma parada y línea.
    repo.createSubscription({
      userId: 1,
      chatId: 1,
      stopId: '1512',
      line: '4',
      schedule: { S: slots },
    });
    assert.equal(repo.countSubscriptions(1, '1512', '4'), 2);
  });

  it('importa los datos de la versión con Sequelize y descarta los rotos', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(LEGACY_SCHEMA);
    const now = '2025-05-17 10:00:00.000 +00:00';
    db.prepare(
      'INSERT INTO Stops (id, name, lines, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)',
    ).run('1512', 'Gran Vía 4 - Catedral', '["4","4"]', now, now);
    db.prepare(
      'INSERT INTO Stops (id, name, lines, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)',
    ).run('', '', '[]', now, now);
    const insertSub = db.prepare(
      'INSERT INTO Subscriptions (userId, chatId, stopId, line, active, days, timeSlots, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    insertSub.run(
      1,
      1,
      '1512',
      ' c30 ',
      1,
      '["L"]',
      '[{"from":"07:30","to":"08:30"}]',
      now,
      now,
    );
    // Con el parser antiguo la parada se guardaba vacía: no sirve para nada.
    insertSub.run(1, 1, '', '4', 1, '["L"]', '[]', now, now);
    // La versión anterior permitía duplicados: gana el último modificado.
    insertSub.run(
      1,
      1,
      '1512',
      'C30',
      1,
      '["S","D"]',
      '[{"from":"10:00","to":"12:00"}]',
      now,
      '2025-06-01 10:00:00.000 +00:00',
    );
    db.prepare(
      'INSERT INTO DailyNotifications (subscriptionId, date, threshold, createdAt, updatedAt) VALUES (1, ?, 15, ?, ?)',
    ).run('2025-05-17', now, now);

    const notes: string[] = [];
    migrate(db, notes);
    const repo = createRepo(db);
    assert.match(notes.join(' '), /importadas de la versión anterior: 1 de 3/);

    const subs = repo.listActiveSubscriptions().subscriptions;
    assert.equal(subs.length, 1);
    assert.equal(subs[0]?.stopId, '1512');
    assert.equal(subs[0]?.line, 'C30');
    const slots = [{ from: '10:00', to: '12:00' }];
    assert.deepEqual(subs[0]?.schedule, { S: slots, D: slots });
    assert.deepEqual(repo.getStop('1512'), {
      id: '1512',
      name: 'Gran Vía 4 - Catedral',
      lines: ['4'],
    });
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((r) => (r as { name: string }).name);
    assert.ok(!tables.includes('Subscriptions'));
    assert.ok(!tables.includes('DailyNotifications'));
    assert.ok(!tables.some((t) => t.startsWith('legacy_')));
  });
});

describe('repo', () => {
  const base = {
    userId: 10,
    chatId: 10,
    stopId: '1512',
    line: '4',
    schedule: {
      L: [{ from: '07:30', to: '08:30' }],
      M: [{ from: '07:30', to: '08:30' }],
    },
  };

  it('permite varias suscripciones para la misma parada y línea', () => {
    const { repo } = memoryRepo();
    const first = repo.createSubscription(base);
    const second = repo.createSubscription({
      ...base,
      schedule: { S: [{ from: '10:00', to: '11:00' }] },
    });
    assert.notEqual(first.id, second.id);
    assert.equal(repo.countSubscriptions(10, '1512', '4'), 2);
    assert.equal(repo.countSubscriptions(10, '1512', 'C30'), 0);
    assert.deepEqual(
      repo.listUserSubscriptions(10).map((s) => s.id),
      [first.id, second.id],
    );
  });

  it('cambia el horario de una sola suscripción, y solo si es del usuario', () => {
    const { repo } = memoryRepo();
    const first = repo.createSubscription(base);
    const second = repo.createSubscription(base);
    const weekend = { S: [{ from: '10:00', to: '11:00' }] };
    assert.equal(repo.updateSchedule(second.id, 99, 99, weekend), null);
    const updated = repo.updateSchedule(second.id, 10, 11, weekend);
    assert.deepEqual(updated?.schedule, weekend);
    assert.equal(updated?.chatId, 11);
    assert.deepEqual(repo.getSubscription(first.id)?.schedule, base.schedule);
    repo.deactivateSubscription(second.id, 10);
    assert.equal(repo.updateSchedule(second.id, 10, 10, weekend), null);
  });

  it('solo el dueño puede borrar una suscripción', () => {
    const { repo } = memoryRepo();
    const subscription = repo.createSubscription(base);
    assert.equal(repo.deactivateSubscription(subscription.id, 99), false);
    assert.equal(repo.deactivateSubscription(subscription.id, 10), true);
    assert.equal(repo.listUserSubscriptions(10).length, 0);
  });

  it('pausa la suscripción y las demás de esa línea y parada, sin acortar una pausa más larga', () => {
    const { repo } = memoryRepo();
    const subscription = repo.createSubscription(base);
    const sibling = repo.createSubscription(base);
    const other = repo.createSubscription({ ...base, line: 'C30' });
    const stranger = repo.createSubscription({ ...base, userId: 20 });
    // Solo la puede pausar su dueño.
    assert.equal(
      repo.pauseSubscription(subscription.id, 99, '2026-12-07'),
      false,
    );
    assert.equal(
      repo.pauseSubscription(subscription.id, 10, '2026-12-07'),
      true,
    );
    assert.equal(
      repo.getSubscription(subscription.id)?.pausedUntil,
      '2026-12-07',
    );
    assert.equal(repo.getSubscription(sibling.id)?.pausedUntil, '2026-12-07');
    assert.equal(repo.getSubscription(other.id)?.pausedUntil, null);
    assert.equal(repo.getSubscription(stranger.id)?.pausedUntil, null);
    repo.setPausedUntil(10, '2026-12-20');
    repo.pauseSubscription(subscription.id, 10, '2026-12-08');
    assert.equal(
      repo.getSubscription(subscription.id)?.pausedUntil,
      '2026-12-20',
    );
    // Aunque la del botón ya esté borrada, se pausan sus hermanas.
    repo.setPausedUntil(10, null);
    repo.deactivateSubscription(subscription.id, 10);
    assert.equal(
      repo.pauseSubscription(subscription.id, 10, '2026-12-09'),
      true,
    );
    assert.equal(repo.getSubscription(sibling.id)?.pausedUntil, '2026-12-09');
  });

  it('pausa y reanuda solo las del usuario', () => {
    const { repo } = memoryRepo();
    repo.createSubscription(base);
    repo.createSubscription({ ...base, userId: 20 });
    assert.equal(repo.setPausedUntil(10, '2026-12-09'), 1);
    const all = repo.listActiveSubscriptions().subscriptions;
    assert.equal(all.find((s) => s.userId === 10)?.pausedUntil, '2026-12-09');
    assert.equal(all.find((s) => s.userId === 20)?.pausedUntil, null);
    repo.setPausedUntil(10, null);
    assert.equal(repo.listUserSubscriptions(10)[0]?.pausedUntil, null);
  });

  it('pausar todas no acorta una pausa más larga de una sola', () => {
    const { repo } = memoryRepo();
    const subscription = repo.createSubscription(base);
    const other = repo.createSubscription({ ...base, line: 'C30' });
    repo.pauseSubscription(subscription.id, 10, '2026-12-08');
    assert.equal(repo.setPausedUntil(10, '2026-12-07'), 2);
    assert.equal(
      repo.getSubscription(subscription.id)?.pausedUntil,
      '2026-12-08',
    );
    assert.equal(repo.getSubscription(other.id)?.pausedUntil, '2026-12-07');
  });

  it('apunta los autobuses avisados, los actualiza y los depura', () => {
    const { repo } = memoryRepo();
    const subscription = repo.createSubscription(base);
    repo.trackBus(subscription.id, 1000, 15, '2026-12-07');
    repo.trackBus(subscription.id, 990, 5, '2026-12-07');
    const [bus] = repo.listTrackedBuses(subscription, 995);
    assert.deepEqual(
      repo.listTrackedBuses(subscription, 995).map((b) => b.arrivalEpochMin),
      [1000],
    );
    repo.updateTrackedBus(bus?.id ?? 0, 1002, 10, '2026-12-08');
    assert.deepEqual(repo.listTrackedBuses(subscription, 995), [
      { id: bus?.id, arrivalEpochMin: 1002, threshold: 10 },
    ]);
    assert.equal(repo.pruneNotifications('2026-12-08'), 1);
    assert.equal(repo.listTrackedBuses(subscription, 0).length, 1);
  });

  it('los autobuses avisados se comparten entre las suscripciones de la misma línea, parada y chat', () => {
    const { repo } = memoryRepo();
    const first = repo.createSubscription(base);
    const sibling = repo.createSubscription(base);
    const otherChat = repo.createSubscription({ ...base, chatId: 99 });
    const otherLine = repo.createSubscription({ ...base, line: 'C30' });
    repo.trackBus(first.id, 1000, 15, '2026-12-07');
    // También cuentan los de una suscripción ya borrada.
    repo.deactivateSubscription(first.id, 10);
    assert.equal(repo.listTrackedBuses(sibling, 0).length, 1);
    assert.equal(repo.listTrackedBuses(otherChat, 0).length, 0);
    assert.equal(repo.listTrackedBuses(otherLine, 0).length, 0);
  });

  it('una fila con horario corrupto o vacío no impide leer las demás', () => {
    const { db, repo } = memoryRepo();
    repo.createSubscription(base);
    db.exec(`
      INSERT INTO subscriptions (user_id, chat_id, stop_id, line, schedule)
        VALUES (1, 1, '1', '4', 'no-json');
      INSERT INTO subscriptions (user_id, chat_id, stop_id, line, schedule)
        VALUES (1, 1, '1', '4', '{"L": [{"from": "7", "to": "8"}], "Z": []}');
    `);
    const { subscriptions, invalid } = repo.listActiveSubscriptions();
    assert.equal(subscriptions.length, 1);
    assert.equal(invalid.length, 2);
  });

  it('acumula las líneas conocidas de cada parada sin duplicados', () => {
    const { repo } = memoryRepo();
    repo.saveStop('1512', 'Gran Vía 4', ['4', '4']);
    repo.saveStop('1512', 'Gran Vía 4 - Catedral', ['c30', 'N1', '']);
    assert.deepEqual(repo.getStop('1512'), {
      id: '1512',
      name: 'Gran Vía 4 - Catedral',
      lines: ['4', 'C30', 'N1'],
    });
  });

  it('las paradas favoritas son de cada usuario y van de la más reciente a la más antigua', async () => {
    const { repo } = memoryRepo();
    repo.saveStop('1512', 'Catedral');
    repo.recordStopQuery(10, '1512');
    await new Promise((r) => setTimeout(r, 5));
    repo.recordStopQuery(10, '414');
    repo.recordStopQuery(20, '999');
    assert.deepEqual(repo.listFavoriteStops(10), [
      { stopId: '414', name: null },
      { stopId: '1512', name: 'Catedral' },
    ]);
    assert.equal(repo.listFavoriteStops(20).length, 1);
  });
});

describe('avisos temporales en el repo', () => {
  const temp = (expiresAt: number, line = '4') => ({
    userId: 10,
    chatId: 10,
    stopId: '1512',
    line,
    schedule: { L: [{ from: '18:00', to: '18:30' }] },
    expiresAt,
  });

  it('los caducados no se listan y se dan de baja', () => {
    const { repo } = memoryRepo();
    const sub = repo.createTemporarySubscription(temp(1000));
    assert.equal(sub.expiresAt, 1000);
    assert.equal(repo.listActiveSubscriptions(999).subscriptions.length, 1);
    assert.equal(repo.listActiveSubscriptions(1000).subscriptions.length, 0);
    assert.equal(repo.listUserSubscriptions(10, 1000).length, 0);
    assert.equal(repo.expireSubscriptions(999), 0);
    assert.equal(repo.expireSubscriptions(1000), 1);
    assert.equal(repo.getSubscription(sub.id), null);
  });

  it('uno nuevo sustituye al de la misma parada y línea', () => {
    const { repo } = memoryRepo();
    const first = repo.createTemporarySubscription(temp(1000));
    const other = repo.createTemporarySubscription(temp(1000, 'C30'));
    const second = repo.createTemporarySubscription(temp(2000));
    const ids = repo.listUserSubscriptions(10, 0).map((s) => s.id);
    assert.deepEqual(ids.sort(), [other.id, second.id].sort());
    assert.equal(repo.getSubscription(first.id), null);
  });

  it('no se pausan, no se editan, no cuentan como fijos y se cancelan aparte', () => {
    const { repo } = memoryRepo();
    const fixed = repo.createSubscription({
      ...temp(0),
      expiresAt: undefined,
      schedule: { L: [{ from: '07:00', to: '08:00' }] },
    });
    const sub = repo.createTemporarySubscription(temp(1000));
    assert.equal(repo.setPausedUntil(10, '2026-12-31'), 1);
    assert.equal(repo.pauseSubscription(fixed.id, 10, '2026-12-31'), true);
    assert.equal(repo.getSubscription(sub.id)?.pausedUntil, null);
    assert.equal(repo.updateSchedule(sub.id, 10, 10, {}), null);
    assert.equal(repo.countSubscriptions(10, '1512', '4'), 1);
    assert.equal(repo.cancelTemporarySubscription(fixed.id, 10), false);
    assert.equal(repo.cancelTemporarySubscription(sub.id, 20), false);
    assert.equal(repo.cancelTemporarySubscription(sub.id, 10), true);
    assert.equal(repo.getSubscription(sub.id), null);
  });
});
