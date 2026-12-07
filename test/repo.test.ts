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
    // Tabla tal y como la creaba la versión 1 del esquema.
    db.exec(`
      DROP TABLE sent_notifications;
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
    const { subscription } = repo.upsertSubscription({
      userId: 1,
      chatId: 1,
      stopId: '1512',
      line: '4',
      days: ['L'],
      timeSlots: [{ from: '07:30', to: '08:30' }],
    });
    assert.deepEqual(repo.listTrackedBuses(subscription.id, 0), []);
    repo.trackBus(subscription.id, 1000, 15, '2026-12-07');
    assert.equal(repo.listTrackedBuses(subscription.id, 0).length, 1);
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
    assert.deepEqual(subs[0]?.days, ['S', 'D']);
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
    days: ['L', 'M'] as const,
    timeSlots: [{ from: '07:30', to: '08:30' }],
  };

  it('crea una suscripción y, si se repite, la actualiza en vez de duplicarla', () => {
    const { repo } = memoryRepo();
    const first = repo.upsertSubscription({ ...base, days: [...base.days] });
    assert.equal(first.created, true);
    const second = repo.upsertSubscription({
      ...base,
      days: ['S'],
      timeSlots: [{ from: '10:00', to: '11:00' }],
    });
    assert.equal(second.created, false);
    assert.equal(second.subscription.id, first.subscription.id);
    assert.deepEqual(second.subscription.days, ['S']);
    assert.equal(repo.listUserSubscriptions(10).length, 1);
  });

  it('solo el dueño puede borrar una suscripción', () => {
    const { repo } = memoryRepo();
    const { subscription } = repo.upsertSubscription({
      ...base,
      days: [...base.days],
    });
    assert.equal(repo.deactivateSubscription(subscription.id, 99), false);
    assert.equal(repo.deactivateSubscription(subscription.id, 10), true);
    assert.equal(repo.listUserSubscriptions(10).length, 0);
    // Después se puede volver a crear la misma.
    assert.equal(
      repo.upsertSubscription({ ...base, days: [...base.days] }).created,
      true,
    );
  });

  it('pausa una sola suscripción sin acortar una pausa más larga', () => {
    const { repo } = memoryRepo();
    const { subscription } = repo.upsertSubscription({
      ...base,
      days: [...base.days],
    });
    const other = repo.upsertSubscription({
      ...base,
      line: 'C30',
      days: [...base.days],
    }).subscription;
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
    assert.equal(repo.getSubscription(other.id)?.pausedUntil, null);
    repo.setPausedUntil(10, '2026-12-20');
    repo.pauseSubscription(subscription.id, 10, '2026-12-08');
    assert.equal(
      repo.getSubscription(subscription.id)?.pausedUntil,
      '2026-12-20',
    );
  });

  it('pausa y reanuda solo las del usuario', () => {
    const { repo } = memoryRepo();
    repo.upsertSubscription({ ...base, days: [...base.days] });
    repo.upsertSubscription({ ...base, userId: 20, days: [...base.days] });
    assert.equal(repo.setPausedUntil(10, '2026-12-09'), 1);
    const all = repo.listActiveSubscriptions().subscriptions;
    assert.equal(all.find((s) => s.userId === 10)?.pausedUntil, '2026-12-09');
    assert.equal(all.find((s) => s.userId === 20)?.pausedUntil, null);
    repo.setPausedUntil(10, null);
    assert.equal(repo.listUserSubscriptions(10)[0]?.pausedUntil, null);
  });

  it('pausar todas no acorta una pausa más larga de una sola', () => {
    const { repo } = memoryRepo();
    const { subscription } = repo.upsertSubscription({
      ...base,
      days: [...base.days],
    });
    const other = repo.upsertSubscription({
      ...base,
      line: 'C30',
      days: [...base.days],
    }).subscription;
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
    const { subscription } = repo.upsertSubscription({
      ...base,
      days: [...base.days],
    });
    repo.trackBus(subscription.id, 1000, 15, '2026-12-07');
    repo.trackBus(subscription.id, 990, 5, '2026-12-07');
    const [bus] = repo.listTrackedBuses(subscription.id, 995);
    assert.deepEqual(
      repo.listTrackedBuses(subscription.id, 995).map((b) => b.arrivalEpochMin),
      [1000],
    );
    repo.updateTrackedBus(bus?.id ?? 0, 1002, 10, '2026-12-08');
    assert.deepEqual(repo.listTrackedBuses(subscription.id, 995), [
      { id: bus?.id, arrivalEpochMin: 1002, threshold: 10 },
    ]);
    assert.equal(repo.pruneNotifications('2026-12-08'), 1);
    assert.equal(repo.listTrackedBuses(subscription.id, 0).length, 1);
  });

  it('una fila con JSON corrupto no impide leer las demás', () => {
    const { db, repo } = memoryRepo();
    repo.upsertSubscription({ ...base, days: [...base.days] });
    db.prepare(
      "INSERT INTO subscriptions (user_id, chat_id, stop_id, line, days, time_slots) VALUES (1, 1, '1', '4', 'no-json', '[]')",
    ).run();
    const { subscriptions, invalid } = repo.listActiveSubscriptions();
    assert.equal(subscriptions.length, 1);
    assert.equal(invalid.length, 1);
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
