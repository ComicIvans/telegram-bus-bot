import type { MiddlewareFn } from 'telegraf';
import type { BotContext } from './context.ts';
import type { Logger } from '../logger.ts';

/** Registra un resumen de cada update (sin el contenido de los mensajes). */
export function logUpdates(logger: Logger): MiddlewareFn<BotContext> {
  return (ctx, next) => {
    logger.debug('Update recibido', {
      updateId: ctx.update.update_id,
      type: ctx.updateType,
      fromId: ctx.from?.id,
    });
    return next();
  };
}

export interface Allowlist {
  userIds: ReadonlySet<number>;
  usernames: ReadonlySet<string>;
}

export function isAllowed(
  allowlist: Allowlist,
  from: { id: number; username?: string } | undefined,
): boolean {
  if (!from) return false;
  if (allowlist.userIds.has(from.id)) return true;
  return (
    from.username !== undefined &&
    allowlist.usernames.has(from.username.toLowerCase())
  );
}

/**
 * Solo deja pasar a los usuarios autorizados. A los demás solo se les
 * contesta en chats privados (con su ID, para que el dueño pueda añadirlo);
 * en grupos y otros tipos de update se les ignora en silencio.
 */
export function authorize(
  allowlist: Allowlist,
  logger: Logger,
): MiddlewareFn<BotContext> {
  return async (ctx, next) => {
    if (isAllowed(allowlist, ctx.from)) return next();

    logger.warn('Usuario no autorizado', {
      fromId: ctx.from?.id,
      username: ctx.from?.username,
      type: ctx.updateType,
    });
    if (ctx.callbackQuery) {
      await ctx.answerCbQuery('No autorizado').catch(() => undefined);
      return;
    }
    if (ctx.chat?.type === 'private' && ctx.message && ctx.from) {
      await ctx
        .reply(
          `Lo siento, pero no te conozco. Tu ID de Telegram es ${ctx.from.id}.`,
        )
        .catch(() => undefined);
    }
  };
}
