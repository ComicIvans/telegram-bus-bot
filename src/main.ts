import { ConfigError, loadConfig } from './config.ts';
import { logger } from './logger.ts';
import { openDatabase } from './db/database.ts';
import { createRepo } from './db/repo.ts';
import { createTransitClient } from './transit/client.ts';
import { createBot } from './bot/bot.ts';
import { COMMANDS } from './bot/context.ts';
import { createSender } from './notifications/sender.ts';
import { startScheduler } from './notifications/scheduler.ts';
import { createNotificationChecker } from './notifications/checker.ts';

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      logger.error(error.message);
      process.exitCode = 1;
      return;
    }
    throw error;
  }
  for (const warning of config.warnings) logger.warn(warning);

  const { db, backupPath, notes } = openDatabase(config.dbPath);
  if (backupPath) {
    logger.info('Copia de seguridad antes de migrar', { backupPath });
  }
  for (const note of notes) logger.info(note);
  const repo = createRepo(db);
  logger.info('Base de datos lista', {
    path: config.dbPath,
    activeSubscriptions: repo.listActiveSubscriptions().subscriptions.length,
  });

  const transit = createTransitClient(config.transit);
  const bot = createBot({ config, repo, transit, logger });
  const sender = createSender(bot.telegram, logger);

  const checker = createNotificationChecker({
    repo,
    transit,
    sender,
    logger,
    timeZone: config.timeZone,
    thresholds: config.thresholds,
    ownerChatIds: [...config.allowedUserIds],
  });
  const scheduler = startScheduler(() => checker.run(), logger);

  let cleanup: Promise<void> | undefined;
  const closeAll = () =>
    (cleanup ??= (async () => {
      await scheduler.stop();
      db.close();
      logger.info('Bot detenido');
    })());

  // Las señales se registran antes de launch(), que no termina hasta que el
  // bot se detiene.
  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info('Deteniendo el bot', { signal });
    try {
      bot.stop(signal);
    } catch {
      // Aún está arrancando y no hay nada que parar: se cierra directamente.
      void closeAll().finally(() => process.exit(0));
    }
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  try {
    await bot.telegram
      .setMyCommands(COMMANDS.map((c) => ({ ...c })))
      .catch((error: unknown) =>
        logger.warn('No se pudo registrar el menú de comandos', {
          error: error instanceof Error ? error.message : error,
        }),
      );
    await bot.launch(() => logger.info('🤖 Bot iniciado'));
  } finally {
    await closeAll();
  }
}

main().catch((error: unknown) => {
  logger.error('Error fatal', { error });
  process.exitCode = 1;
});
