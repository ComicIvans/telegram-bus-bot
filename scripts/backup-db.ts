/**
 * Copia de seguridad diaria de la base de datos. La lanza el temporizador
 * de systemd (deploy/telegram-bus-bot-backup.timer) o, a mano:
 *
 *   pnpm backup
 *
 * Las copias a mano se guardan aparte (db-AAAA-MM-DD-HHMMSS-manual.sqlite):
 * no sustituyen la copia diaria y no se borran solas.
 *
 * Variables opcionales: DB_PATH, BACKUP_DIR (por defecto private/backups) y
 * BACKUP_KEEP (copias diarias que se conservan, por defecto 14).
 */
import path from 'node:path';
import { PROJECT_ROOT, resolveDbPath, TIME_ZONE } from '../src/config.ts';
import { backupDatabase } from '../src/backup.ts';
import { logger } from '../src/logger.ts';

function main(): void {
  const keep = Number(process.env.BACKUP_KEEP ?? 14);
  if (!Number.isInteger(keep) || keep < 1) {
    logger.error('BACKUP_KEEP debe ser un número entero mayor que 0', {
      value: process.env.BACKUP_KEEP,
    });
    process.exitCode = 1;
    return;
  }
  try {
    const { file, deleted } = backupDatabase({
      dbPath: resolveDbPath(),
      dir: path.resolve(
        PROJECT_ROOT,
        process.env.BACKUP_DIR?.trim() || 'private/backups',
      ),
      keep,
      timeZone: TIME_ZONE,
      // systemd define INVOCATION_ID en los procesos de sus servicios.
      manual: !process.env.INVOCATION_ID,
    });
    logger.info('Copia de seguridad hecha', { file, deleted });
  } catch (error) {
    logger.error('No se pudo hacer la copia de seguridad', { error });
    process.exitCode = 1;
  }
}

main();
