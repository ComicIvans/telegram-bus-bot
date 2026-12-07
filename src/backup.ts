import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
} from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { localTime } from './time.ts';

const BACKUP_NAME = /^db-\d{4}-\d{2}-\d{2}\.sqlite$/;

/**
 * Copias que sobran si se quieren conservar las `keep` más recientes. Solo
 * cuenta los archivos con el nombre de las copias diarias (db-AAAA-MM-DD.sqlite).
 */
export function backupsToDelete(
  names: readonly string[],
  keep: number,
): string[] {
  return names
    .filter((name) => BACKUP_NAME.test(name))
    .sort()
    .reverse()
    .slice(Math.max(keep, 1));
}

export interface BackupOptions {
  dbPath: string;
  dir: string;
  /** Copias diarias que se conservan. */
  keep: number;
  timeZone: string;
  now?: Date;
  /**
   * Copia hecha a mano: se guarda con la hora y el sufijo -manual
   * (db-AAAA-MM-DD-HHMMSS-manual.sqlite), no sustituye la copia diaria y no
   * se borra sola.
   */
  manual?: boolean;
}

export interface BackupResult {
  file: string;
  deleted: string[];
}

/**
 * Vuelca al disco un archivo (`r+`: Windows exige permiso de escritura) o una
 * carpeta (`r`; solo en Linux y macOS).
 */
function fsyncPath(target: string, flags: 'r' | 'r+'): void {
  const fd = openSync(target, flags);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * Copia la base de datos a `dir/db-AAAA-MM-DD.sqlite` (una por día; si ya
 * existe la de hoy, se sustituye), comprueba que la copia está sana y borra
 * las más antiguas. Se puede hacer con el bot en marcha: VACUUM INTO lee una
 * instantánea coherente aunque el bot esté escribiendo.
 */
export function backupDatabase(options: BackupOptions): BackupResult {
  const { dbPath, dir, keep, timeZone, now = new Date(), manual } = options;
  if (!existsSync(dbPath)) {
    throw new Error(`No existe la base de datos ${dbPath}.`);
  }
  mkdirSync(dir, { recursive: true });

  const local = localTime(now, timeZone);
  const seconds = String(now.getUTCSeconds()).padStart(2, '0');
  const name = manual
    ? `db-${local.date}-${local.hhmm.replace(':', '')}${seconds}-manual.sqlite`
    : `db-${local.date}.sqlite`;
  const file = path.join(dir, name);
  // Se escribe primero en un archivo temporal: si algo falla, la copia
  // anterior de hoy (si la hay) sigue intacta.
  const partial = `${file}.partial`;
  rmSync(partial, { force: true });

  const source = new DatabaseSync(dbPath);
  try {
    source.exec('PRAGMA busy_timeout = 5000');
    source.prepare('VACUUM INTO ?').run(partial);
  } finally {
    source.close();
  }

  const copy = new DatabaseSync(partial, { readOnly: true });
  try {
    const row = copy.prepare('PRAGMA integrity_check').get() as
      { integrity_check: string } | undefined;
    if (row?.integrity_check !== 'ok') {
      throw new Error(
        `La copia no ha pasado la comprobación de integridad: ${row?.integrity_check ?? 'sin respuesta'}.`,
      );
    }
  } catch (error) {
    copy.close();
    rmSync(partial, { force: true });
    throw error;
  }
  copy.close();
  // VACUUM INTO no fuerza la escritura en disco: sin esto, un corte de luz
  // justo después podría dejar la copia vacía o a medias.
  fsyncPath(partial, 'r+');
  renameSync(partial, file);
  if (process.platform !== 'win32') fsyncPath(dir, 'r');

  const deleted = backupsToDelete(readdirSync(dir), keep);
  for (const name of deleted) rmSync(path.join(dir, name), { force: true });
  return { file, deleted };
}
