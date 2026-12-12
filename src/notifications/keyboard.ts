import type { InlineKeyboardMarkup } from 'telegraf/types';

/** sub:mute:<id>:<AAAAMMDD> -> silenciar ese aviso el día indicado. */
export const MUTE_CALLBACK = /^sub:mute:(\d+):(\d{4})(\d{2})(\d{2})$/;

/**
 * Botón que acompaña a cada aviso para no recibir más de esa suscripción el
 * día en que llega el autobús (`date`, AAAA-MM-DD).
 */
export function notificationKeyboard(
  subscriptionId: number,
  date: string,
): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        {
          text: '🔕 No avisar más hoy',
          callback_data: `sub:mute:${subscriptionId}:${date.replaceAll('-', '')}`,
        },
      ],
    ],
  };
}

/** tmp:cancel:<id> -> cancelar ese aviso temporal. */
export const CANCEL_TEMPORARY_CALLBACK = /^tmp:cancel:(\d+)$/;

export const cancelTemporaryCallback = (id: number) => `tmp:cancel:${id}`;

/**
 * Botón que acompaña a cada aviso temporal. No sirve el de «No avisar más
 * hoy»: pausaría también los avisos normales de esa línea y parada.
 */
export function temporaryNotificationKeyboard(
  subscriptionId: number,
): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        {
          text: '🔕 Dejar de avisar',
          callback_data: cancelTemporaryCallback(subscriptionId),
        },
      ],
    ],
  };
}
