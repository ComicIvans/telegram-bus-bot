import type { Repo, Subscription } from '../db/repo.ts';
import type { TransitClient } from '../transit/client.ts';
import { SourceBlockedError, type StopPage } from '../transit/parser.ts';
import type { Sender, SendResult } from './sender.ts';
import type { Logger } from '../logger.ts';
import { addDays, epochMinute, localTime } from '../time.ts';
import { formatNotification } from '../format.ts';
import {
  notificationKeyboard,
  temporaryNotificationKeyboard,
} from './keyboard.ts';
import {
  ARRIVAL_TOLERANCE_MIN,
  decideNotifications,
  isPaused,
  isWatchWindow,
  planNotifications,
} from './logic.ts';

export interface CheckerDeps {
  repo: Repo;
  transit: TransitClient;
  sender: Sender;
  logger: Logger;
  timeZone: string;
  /** Umbrales en minutos, de menor a mayor. */
  thresholds: readonly number[];
  /** Usuarios a los que avisar si la web deja de responder. */
  ownerChatIds: readonly number[];
  /** Pasadas seguidas sin poder consultar nada antes de avisar. */
  failureAlertAfter?: number;
  /** Espera entre intentos de avisar de la caída si no llega a nadie. */
  alertRetryMs?: number;
}

const PRUNE_KEY = 'last_prune_date';
const SOURCE_ALERT_KEY = 'last_source_alert_date';

export interface NotificationChecker {
  /** Una pasada de comprobación. */
  run(now?: Date): Promise<void>;
}

/**
 * Comprobador de avisos. Cada pasada consulta una vez cada parada que haga
 * falta y envía los avisos pendientes; un fallo en una parada o suscripción no
 * afecta a las demás. Además lleva la cuenta de las pasadas en las que la web
 * no ha respondido, para avisar si se cae y cuando vuelve.
 */
export function createNotificationChecker(
  deps: CheckerDeps,
): NotificationChecker {
  const source = {
    failingRuns: 0,
    alerted: false,
    lastAlertAttempt: null as number | null,
  };

  return {
    async run(now = new Date()) {
      const expired = deps.repo.expireSubscriptions(epochMinute(now));
      if (expired > 0) {
        deps.logger.debug('Avisos temporales caducados', { expired });
      }
      const outcome = await checkSubscriptions(deps, now);
      await trackSourceHealth(deps, source, outcome, now);
      pruneHistory(deps, now);
    },
  };
}

interface FetchOutcome {
  ok: number;
  failed: number;
  lastError: unknown;
}

async function checkSubscriptions(
  deps: CheckerDeps,
  now: Date,
): Promise<FetchOutcome> {
  const { repo, transit, logger, timeZone, thresholds } = deps;
  const lookahead = Math.max(...thresholds);
  // Si está en pausa hasta después de lo que se mira, ni se consulta.
  const lastWatchedDate = localTime(
    new Date(now.getTime() + lookahead * 60_000),
    timeZone,
  ).date;

  const { subscriptions, invalid } = repo.listActiveSubscriptions(
    epochMinute(now),
  );
  for (const error of invalid) logger.error(error.message);

  const byStop = new Map<string, Subscription[]>();
  for (const sub of subscriptions) {
    if (isPaused(sub.pausedUntil, lastWatchedDate)) continue;
    if (!isWatchWindow(sub.schedule, now, timeZone, lookahead)) continue;
    const list = byStop.get(sub.stopId) ?? [];
    list.push(sub);
    byStop.set(sub.stopId, list);
  }

  const outcome: FetchOutcome = { ok: 0, failed: 0, lastError: null };
  for (const [stopId, subs] of byStop) {
    let page;
    try {
      page = await transit.getStop(stopId);
      outcome.ok++;
    } catch (error) {
      outcome.failed++;
      outcome.lastError = error;
      logger.warn('No se pudo consultar la parada', { stopId, error });
      continue;
    }
    if (page.kind !== 'stop') {
      logger.warn('La parada de una suscripción ya no existe en la web', {
        stopId,
        kind: page.kind,
      });
      continue;
    }

    // Las suscripciones de un mismo usuario y chat para la misma línea se
    // tratan juntas, para no avisar dos veces del mismo autobús si sus
    // horarios coinciden.
    for (const group of groupSubscriptions(subs)) {
      try {
        await notifyGroup(deps, group, page, now);
      } catch (error) {
        logger.error('Error procesando una suscripción', {
          subscriptionIds: group.map((s) => s.id),
          error,
        });
      }
    }
  }
  return outcome;
}

/** Agrupa por usuario, chat y línea (todas son de la misma parada). */
function groupSubscriptions(subs: readonly Subscription[]): Subscription[][] {
  const groups = new Map<string, Subscription[]>();
  for (const sub of subs) {
    const key = `${sub.userId}|${sub.chatId}|${sub.line}`;
    const group = groups.get(key) ?? [];
    group.push(sub);
    groups.set(key, group);
  }
  return [...groups.values()];
}

async function notifyGroup(
  deps: CheckerDeps,
  group: readonly Subscription[],
  page: Extract<StopPage, { kind: 'stop' }>,
  now: Date,
): Promise<void> {
  const { repo, sender, timeZone, thresholds } = deps;
  const sub = group[0];
  if (!sub) return;
  const candidates = planNotifications(
    group,
    page.arrivals,
    now,
    timeZone,
    thresholds,
  );
  if (candidates.length === 0) return;

  const today = localTime(now, timeZone).date;
  const tracked = repo.listTrackedBuses(
    sub,
    epochMinute(now) - ARRIVAL_TOLERANCE_MIN,
  );
  for (const decision of decideNotifications(candidates, tracked)) {
    const { candidate } = decision;
    if (decision.action === 'refresh') {
      repo.updateTrackedBus(
        decision.bus.id,
        candidate.arrivalEpochMin,
        decision.bus.threshold,
        today,
      );
      continue;
    }

    const result = await sender.send(
      sub.chatId,
      formatNotification({
        line: sub.line,
        stopId: sub.stopId,
        stopName: page.name,
        minutes: candidate.minutes,
        arrivalLabel: candidate.arrivalLabel,
        route: candidate.route,
      }),
      {
        // Un aviso temporal se cancela. Uno normal se silencia el resto del
        // día de servicio de este autobús (en una franja que cruza la
        // medianoche, el día en que empezó).
        keyboard: group.some(
          (s) => s.id === candidate.subscriptionId && s.expiresAt !== null,
        )
          ? temporaryNotificationKeyboard(candidate.subscriptionId)
          : notificationKeyboard(
              candidate.subscriptionId,
              candidate.serviceDate,
            ),
      },
    );
    // Si el fallo es pasajero no se apunta, para reintentarlo en la siguiente
    // pasada. Si Telegram lo rechaza (chat bloqueado...) se da por avisado:
    // reintentarlo cada minuto no serviría de nada.
    const notified = result !== 'retry';
    if (decision.action === 'notify') {
      repo.updateTrackedBus(
        decision.bus.id,
        candidate.arrivalEpochMin,
        notified ? decision.candidate.threshold : decision.bus.threshold,
        today,
      );
    } else if (notified) {
      repo.trackBus(
        candidate.subscriptionId,
        candidate.arrivalEpochMin,
        decision.candidate.threshold,
        today,
      );
    }
  }
}

/**
 * Avisa si la web lleva varias pasadas sin responder (como mucho una vez al
 * día y por caída) y cuando vuelve a responder. Solo cuentan las consultas de
 * las suscripciones, no las de los usuarios, y solo las pasadas en las que se
 * ha consultado algo: si no hay nada que vigilar, no se sabe si sigue caída.
 */
async function trackSourceHealth(
  deps: CheckerDeps,
  source: {
    failingRuns: number;
    alerted: boolean;
    lastAlertAttempt: number | null;
  },
  outcome: FetchOutcome,
  now: Date,
): Promise<void> {
  const { repo, logger } = deps;
  if (outcome.ok > 0) {
    if (source.alerted) {
      logger.info('La web de autobuses vuelve a responder');
      await broadcast(
        deps,
        '✅ Vuelvo a poder consultar los horarios. Los avisos funcionan de nuevo.',
      );
    }
    source.failingRuns = 0;
    source.alerted = false;
    source.lastAlertAttempt = null;
    return;
  }
  if (outcome.failed === 0) return;

  source.failingRuns++;
  const today = localTime(now, deps.timeZone).date;
  if (source.failingRuns < (deps.failureAlertAfter ?? 5)) return;
  if (source.alerted || repo.getState(SOURCE_ALERT_KEY) === today) return;
  const retryMs = deps.alertRetryMs ?? 30 * 60_000;
  if (
    source.lastAlertAttempt !== null &&
    now.getTime() - source.lastAlertAttempt < retryMs
  ) {
    return;
  }

  const reason =
    outcome.lastError instanceof SourceBlockedError
      ? 'la web está bloqueando las consultas automáticas'
      : 'la web no responde o ha cambiado de formato';
  logger.error('La web de autobuses no responde', {
    failingRuns: source.failingRuns,
    error: outcome.lastError,
  });
  source.lastAlertAttempt = now.getTime();
  const results = await broadcast(
    deps,
    `⚠️ No consigo consultar los horarios: ${reason}. ` +
      'Mientras dure, los avisos pueden no llegar.',
  );
  // Si algún envío ha fallado por algo pasajero y ninguno ha llegado, se
  // reintenta más tarde.
  if (results.includes('sent') || !results.includes('retry')) {
    source.alerted = true;
    repo.setState(SOURCE_ALERT_KEY, today);
  }
}

async function broadcast(deps: CheckerDeps, text: string) {
  const chatIds = [
    ...new Set([...deps.ownerChatIds, ...deps.repo.listActiveChatIds()]),
  ];
  const results: SendResult[] = [];
  for (const chatId of chatIds) {
    results.push(await deps.sender.send(chatId, text));
  }
  return results;
}

/** Borra una vez al día el historial de avisos de hace más de dos días. */
function pruneHistory(deps: CheckerDeps, now: Date): void {
  const { repo, logger } = deps;
  const today = localTime(now, deps.timeZone).date;
  if (repo.getState(PRUNE_KEY) === today) return;
  const removed = repo.pruneNotifications(addDays(today, -2));
  repo.setState(PRUNE_KEY, today);
  if (removed > 0) logger.info('Historial de avisos depurado', { removed });
}
