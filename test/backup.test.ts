import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { backupDatabase, backupsToDelete } from '../src/backup.ts';
import { openDatabase } from '../src/db/database.ts';
import { createRepo } from '../src/db/repo.ts';
import { TZ } from './helpers.ts';

describe('backupsToDelete', () => {
  it('conserva las más recientes e ignora otros archivos', () => {
    assert.deepEqual(
      backupsToDelete(
        [
          'db-2026-12-05.sqlite',
          'db-2026-12-07.sqlite',
          'notas.txt',
          'db-2026-12-06.sqlite',
          'db-2026-12-07.sqlite.partial',
        ],
        2,
      ),
      ['db-2026-12-05.sqlite'],
    );
    assert.deepEqual(backupsToDelete(['db-2026-12-05.sqlite'], 0), []);
  });
});

describe('backupDatabase', () => {
  it('copia la base de datos en uso, una por día, y borra las antiguas', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'bus-bot-backup-'));
    try {
      const dbPath = path.join(dir, 'db.sqlite');
      const backups = path.join(dir, 'backups');
      // Abierta como la usa el bot (WAL), con datos sin volcar al archivo.
      const { db } = openDatabase(dbPath);
      createRepo(db).saveStop('1512', 'Gran Vía 4 - Catedral', ['4']);

      const now = new Date('2026-12-07T23:30:00+01:00');
      mkdirSync(backups);
      for (const old of ['2026-12-04', '2026-12-05', '2026-12-06']) {
        writeFileSync(path.join(backups, `db-${old}.sqlite`), '');
      }
      const { file, deleted } = backupDatabase({
        dbPath,
        dir: backups,
        keep: 2,
        timeZone: TZ,
        now,
      });
      assert.equal(path.basename(file), 'db-2026-12-07.sqlite');
      assert.deepEqual(deleted, [
        'db-2026-12-05.sqlite',
        'db-2026-12-04.sqlite',
      ]);
      assert.deepEqual(readdirSync(backups).sort(), [
        'db-2026-12-06.sqlite',
        'db-2026-12-07.sqlite',
      ]);

      const copy = new DatabaseSync(file, { readOnly: true });
      const row = copy
        .prepare('SELECT name FROM stops WHERE id = ?')
        .get('1512') as { name: string } | undefined;
      copy.close();
      assert.equal(row?.name, 'Gran Vía 4 - Catedral');

      // Repetirla el mismo día sustituye la copia de ese día.
      createRepo(db).saveStop('1', 'Otra', []);
      backupDatabase({ dbPath, dir: backups, keep: 2, timeZone: TZ, now });
      const again = new DatabaseSync(file, { readOnly: true });
      const count = again.prepare('SELECT COUNT(*) AS n FROM stops').get() as {
        n: number;
      };
      again.close();
      assert.equal(count.n, 2);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('las copias a mano no sustituyen la diaria ni se borran solas', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'bus-bot-backup-'));
    try {
      const dbPath = path.join(dir, 'db.sqlite');
      const backups = path.join(dir, 'backups');
      const { db } = openDatabase(dbPath);
      db.close();
      const options = { dbPath, dir: backups, keep: 1, timeZone: TZ };
      backupDatabase({
        ...options,
        now: new Date('2026-12-06T04:30:00+01:00'),
      });
      const manual = backupDatabase({
        ...options,
        now: new Date('2026-12-07T10:05:09+01:00'),
        manual: true,
      });
      assert.equal(
        path.basename(manual.file),
        'db-2026-12-07-100509-manual.sqlite',
      );
      assert.deepEqual(manual.deleted, []);
      backupDatabase({
        ...options,
        now: new Date('2026-12-07T04:30:00+01:00'),
      });
      assert.deepEqual(readdirSync(backups).sort(), [
        'db-2026-12-07-100509-manual.sqlite',
        'db-2026-12-07.sqlite',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('falla si no existe la base de datos', () => {
    assert.throws(
      () =>
        backupDatabase({
          dbPath: path.join(tmpdir(), 'no-existe', 'db.sqlite'),
          dir: path.join(tmpdir(), 'no-existe', 'backups'),
          keep: 1,
          timeZone: TZ,
        }),
      /No existe la base de datos/,
    );
  });
});
