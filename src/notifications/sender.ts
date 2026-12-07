import { TelegramError, type Telegram } from 'telegraf';
import type { InlineKeyboardMarkup } from 'telegraf/types';
import type { Logger } from '../logger.ts';

/**
 * Resultado de un envío:
 * - `sent`: Telegram lo aceptó.
 * - `retry`: fallo pasajero (límite de envíos, red); se puede reintentar.
 * - `rejected`: Telegram no lo aceptará nunca (el usuario ha bloqueado al
 *   bot, el chat no existe...); no tiene sentido reintentarlo.
 */
export type SendResult = 'sent' | 'retry' | 'rejected';

export interface Sender {
  send(
    chatId: number,
    text: string,
    options?: { keyboard?: InlineKeyboardMarkup },
  ): Promise<SendResult>;
}

const SEND_TIMEOUT_MS = 15_000;

// telegraf tipa la señal con el polyfill abort-controller; en ejecución
// acepta la AbortSignal nativa de Node.
type CallApiSignal = NonNullable<Parameters<Telegram['callApi']>[2]>['signal'];

export function createSender(
  telegram: Telegram,
  logger: Logger,
  timeoutMs = SEND_TIMEOUT_MS,
): Sender {
  return {
    async send(chatId, text, { keyboard } = {}) {
      try {
        // Con tiempo límite: un envío colgado no debe parar las comprobaciones.
        await telegram.callApi(
          'sendMessage',
          {
            chat_id: chatId,
            text,
            parse_mode: 'HTML',
            ...(keyboard ? { reply_markup: keyboard } : {}),
          },
          {
            signal: AbortSignal.timeout(timeoutMs) as unknown as CallApiSignal,
          },
        );
        logger.debug('Aviso enviado', { chatId });
        return 'sent';
      } catch (error) {
        if (error instanceof TelegramError && error.code === 429) {
          logger.warn('Telegram limita los envíos; se reintentará', {
            chatId,
            retryAfter: error.parameters?.retry_after,
          });
          return 'retry';
        }
        if (
          error instanceof TelegramError &&
          error.code >= 400 &&
          error.code < 500
        ) {
          logger.warn('Telegram ha rechazado el aviso', {
            chatId,
            code: error.code,
            description: error.description,
          });
          return 'rejected';
        }
        logger.error('Error enviando aviso; se reintentará', { chatId, error });
        return 'retry';
      }
    },
  };
}
