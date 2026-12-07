import { Markup } from 'telegraf';
import type { BotContext, BotDeps } from './context.ts';
import { describeError } from './errors.ts';
import { formatSubscription } from '../format.ts';
import { addDays, formatShortDate, localTime } from '../time.ts';
import { parsePauseDays } from '../validation.ts';

function today(deps: BotDeps): string {
  return localTime(new Date(), deps.config.timeZone).date;
}

function renderSubscriptions(deps: BotDeps, userId: number) {
  const subs = deps.repo.listUserSubscriptions(userId);
  if (subs.length === 0) {
    return {
      text: 'No tienes avisos. Crea uno con /suscribir.',
      keyboard: undefined,
    };
  }
  const day = today(deps);
  const text =
    '🔔 <b>Tus avisos</b>\n\n' +
    subs
      .map((s) =>
        formatSubscription(s, deps.repo.getStop(s.stopId)?.name ?? null, day),
      )
      .join('\n\n') +
    '\n\nPara cambiar días u horas, vuelve a crear el aviso con /suscribir.';
  const buttons = subs.map((s) =>
    Markup.button.callback(`🗑️ Borrar #${s.id}`, `sub:del:${s.id}`),
  );
  const rows = [];
  for (let i = 0; i < buttons.length; i += 2)
    rows.push(buttons.slice(i, i + 2));
  return { text, keyboard: Markup.inlineKeyboard(rows) };
}

export async function listSubscriptions(ctx: BotContext, deps: BotDeps) {
  if (!ctx.from) return;
  const { text, keyboard } = renderSubscriptions(deps, ctx.from.id);
  await ctx.reply(text, { parse_mode: 'HTML', ...keyboard });
}

export async function deleteSubscription(
  ctx: BotContext,
  deps: BotDeps,
  id: number,
) {
  if (!ctx.from) return;
  // Solo se borra si la suscripción es de quien pulsa el botón.
  const removed = deps.repo.deactivateSubscription(id, ctx.from.id);
  await ctx.answerCbQuery(
    removed ? `Aviso #${id} borrado` : 'Ese aviso ya no existe',
  );
  // Si no se ha borrado nada (doble toque), la lista ya está al día.
  if (!removed) return;
  const { text, keyboard } = renderSubscriptions(deps, ctx.from.id);
  await ctx
    .editMessageText(text, { parse_mode: 'HTML', ...keyboard })
    .catch(() => ctx.reply(text, { parse_mode: 'HTML', ...keyboard }));
}

export async function pauseSubscriptions(
  ctx: BotContext,
  deps: BotDeps,
  payload: string,
) {
  if (!ctx.from) return;
  let days;
  try {
    days = parsePauseDays(payload);
  } catch (error) {
    await ctx.reply(describeError(error));
    return;
  }
  const until = addDays(today(deps), days - 1);
  const count = deps.repo.setPausedUntil(ctx.from.id, until);
  if (count === 0) {
    await ctx.reply('No tienes avisos que pausar.');
    return;
  }
  const when =
    days === 1 ? 'hoy' : `hasta el ${formatShortDate(until)} (incluido)`;
  await ctx.reply(
    `⏸️ Avisos pausados ${when}. Puedes reactivarlos antes con /reanudar.`,
  );
}

export async function resumeSubscriptions(ctx: BotContext, deps: BotDeps) {
  if (!ctx.from) return;
  const count = deps.repo.setPausedUntil(ctx.from.id, null);
  await ctx.reply(count === 0 ? 'No tienes avisos.' : '▶️ Avisos reactivados.');
}
