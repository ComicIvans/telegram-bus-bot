import type { Logger } from '../logger.ts';

export interface Scheduler {
  /** Detiene el planificador y espera a que acabe la ejecución en curso. */
  stop(): Promise<void>;
}

/**
 * Ejecuta `task` una vez por minuto, un par de segundos después de cada
 * cambio de minuto. Nunca solapa dos ejecuciones y ningún error la detiene.
 */
export function startScheduler(
  task: () => Promise<void>,
  logger: Logger,
  { intervalMs = 60_000, offsetMs = 2_000 } = {},
): Scheduler {
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | null = null;
  let stopped = false;

  const scheduleNext = () => {
    if (stopped) return;
    const now = Date.now();
    const delay = intervalMs - (now % intervalMs) + offsetMs;
    timer = setTimeout(tick, delay);
  };

  const tick = () => {
    if (running) {
      logger.warn('La comprobación anterior sigue en marcha; se omite esta');
      scheduleNext();
      return;
    }
    running = task()
      .catch((error: unknown) => {
        logger.error('Error en la comprobación de avisos', { error });
      })
      .finally(() => {
        running = null;
      });
    scheduleNext();
  };

  scheduleNext();

  return {
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await running;
    },
  };
}
