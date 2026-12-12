import { Markup } from 'telegraf';
import type { BotContext, BotDeps } from './context.ts';
import { describeError } from './errors.ts';
import { escapeHtml, formatSubscription } from '../format.ts';
import { formatSchedule, parsePauseDays, scheduleDays } from '../validation.ts';
import { SUBSCRIBE_SCENE, type SubscribeState } from './scenes.ts';
import { addDaysCallback, pauseKeyboard } from './menu.ts';
import { addDays, formatShortDate, localTime } from '../time.ts';

function today(deps: BotDeps): string {
  return localTime(new Date(), deps.config.timeZone).date;
}

function renderSubscriptions(deps: BotDeps, userId: number) {
  const subs = deps.repo.listUserSubscriptions(userId);
  if (subs.length === 0) {
    return {
      text: 'No tienes avisos. Crea uno con ➕ Nuevo aviso.',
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
    '\n\n✏️ cambia los días y las horas de un aviso, ➕ le añade días con ' +
    'otras horas (o cambia solo algunos) y 🗑️ lo borra.';
  // Los temporales solo se pueden borrar: cambiarlos los haría semanales.
  const rows = subs.map((s) =>
    s.expiresAt !== null
      ? [Markup.button.callback(`🗑️ #${s.id}`, `sub:del:${s.id}`)]
      : [
          Markup.button.callback(`✏️ #${s.id}`, `sub:edit:${s.id}`),
          Markup.button.callback(`➕ #${s.id}`, addDaysCallback(s.id)),
          Markup.button.callback(`🗑️ #${s.id}`, `sub:del:${s.id}`),
        ],
  );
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

/**
 * Abre el asistente para cambiar los días y las horas de un aviso: todo el
 * horario (`replace`) o solo los días que se indiquen (`add`).
 */
export async function editSubscription(
  ctx: BotContext,
  deps: BotDeps,
  id: number,
  mode: 'replace' | 'add',
) {
  if (!ctx.from) return;
  const sub = deps.repo.getSubscription(id);
  if (!sub || sub.userId !== ctx.from.id) {
    await ctx.answerCbQuery('Ese aviso ya no existe');
    return;
  }
  if (sub.expiresAt !== null) {
    await ctx.answerCbQuery('Los avisos temporales no se pueden cambiar');
    return;
  }
  await ctx.answerCbQuery();
  const stopName = deps.repo.getStop(sub.stopId)?.name ?? '';
  const stop = stopName
    ? `${escapeHtml(sub.stopId)} · ${escapeHtml(stopName)}`
    : escapeHtml(sub.stopId);
  const now = formatSchedule(sub.schedule).join('\n');
  const what =
    mode === 'add'
      ? `➕ Vas a añadir o cambiar días del aviso <b>#${sub.id}</b>`
      : `✏️ Vas a cambiar los días y las horas del aviso <b>#${sub.id}</b>`;
  const state: SubscribeState = {
    editing: {
      id: sub.id,
      mode,
      summary:
        `${what}: línea <b>${escapeHtml(sub.line)}</b> en la parada ${stop}.\n\n` +
        `Ahora:\n${now}` +
        (mode === 'replace'
          ? '\n\nLo que indiques sustituirá a todo lo de ahora.'
          : ''),
    },
    stopId: sub.stopId,
    stopName,
    line: sub.line,
    // Al cambiarlo todo, el selector empieza con los días que ya tiene.
    days: mode === 'replace' ? scheduleDays(sub.schedule) : [],
  };
  await ctx.scene.enter(SUBSCRIBE_SCENE, state);
}

/**
 * Botón «No avisar más hoy» de un aviso: pausa esa suscripción hasta el día
 * de servicio del autobús (incluido) y quita el botón. En una franja que
 * cruza la medianoche ese día puede ser ayer.
 */
export async function muteSubscription(
  ctx: BotContext,
  deps: BotDeps,
  id: number,
  date: string,
) {
  if (!ctx.from) return;
  const removeButton = () =>
    ctx.editMessageReplyMarkup(undefined).catch(() => undefined);
  const day = today(deps);
  const yesterday = addDays(day, -1);
  if (date < yesterday) {
    await ctx.answerCbQuery('Ese aviso es de un día que ya ha pasado');
    await removeButton();
    return;
  }
  const sub = deps.repo.getSubscription(id);
  if (!sub || !deps.repo.pauseSubscription(id, ctx.from.id, date)) {
    await ctx.answerCbQuery('Ese aviso ya no existe');
    await removeButton();
    return;
  }
  // Los temporales no se pausan: se cancelan, para que no siga avisando de
  // esta línea en esta parada.
  deps.repo.cancelTemporaryFor({
    userId: ctx.from.id,
    stopId: sub.stopId,
    line: sub.line,
  });
  const when =
    date === day
      ? 'hoy'
      : date === yesterday
        ? 'esta noche'
        : `el ${formatShortDate(date)}`;
  await ctx.answerCbQuery(
    `🔕 No te avisaré más ${when} de esta línea en esta parada. Para reactivarlos: ⏸️ Pausar → ▶️ Reanudar.`,
  );
  await removeButton();
}

/** Menú de «⏸️ Pausar»: hoy, 3 días, una semana o reanudar. */
export async function showPauseMenu(ctx: BotContext, deps: BotDeps) {
  if (!ctx.from) return;
  // Los avisos temporales no se pausan.
  const subs = deps.repo
    .listUserSubscriptions(ctx.from.id)
    .filter((s) => s.expiresAt === null);
  if (subs.length === 0) {
    await ctx.reply('No tienes avisos que pausar.');
    return;
  }
  const day = today(deps);
  const pausedUntil = subs
    .map((s) => s.pausedUntil)
    .filter((d): d is string => d !== null && d >= day)
    .sort()
    .at(-1);
  const status = pausedUntil
    ? `Ahora hay avisos en pausa hasta el ${formatShortDate(pausedUntil)} (incluido).\n\n`
    : '';
  await ctx.reply(`⏸️ ${status}¿Hasta cuándo pauso todos tus avisos?`, {
    reply_markup: pauseKeyboard(pausedUntil !== undefined),
  });
}

/** Pausa todos los avisos `days` días (1 = solo hoy). Devuelve el mensaje. */
function pauseAll(deps: BotDeps, userId: number, days: number): string {
  const until = addDays(today(deps), days - 1);
  const count = deps.repo.setPausedUntil(userId, until);
  if (count === 0) return 'No tienes avisos que pausar.';
  const when =
    days === 1 ? 'hoy' : `hasta el ${formatShortDate(until)} (incluido)`;
  return `⏸️ Avisos pausados ${when}. Puedes reactivarlos antes con ⏸️ Pausar → ▶️ Reanudar, o con /reanudar.`;
}

function resumeAll(deps: BotDeps, userId: number): string {
  const count = deps.repo.setPausedUntil(userId, null);
  return count === 0 ? 'No tienes avisos.' : '▶️ Avisos reactivados.';
}

/** Botones del menú de pausa: cambia el propio mensaje por el resultado. */
export async function pauseFromButton(
  ctx: BotContext,
  deps: BotDeps,
  choice: string,
) {
  if (!ctx.from) return;
  if (choice !== 'resume' && !(Number(choice) >= 1 && Number(choice) <= 30)) {
    await ctx.answerCbQuery();
    return;
  }
  const text =
    choice === 'resume'
      ? resumeAll(deps, ctx.from.id)
      : pauseAll(deps, ctx.from.id, Number(choice));
  await ctx.answerCbQuery();
  await ctx.editMessageText(text).catch(() => ctx.reply(text));
}

export async function pauseSubscriptions(
  ctx: BotContext,
  deps: BotDeps,
  payload: string,
) {
  if (!ctx.from) return;
  if (payload.trim() === '') {
    await showPauseMenu(ctx, deps);
    return;
  }
  let days;
  try {
    days = parsePauseDays(payload);
  } catch (error) {
    await ctx.reply(describeError(error));
    return;
  }
  await ctx.reply(pauseAll(deps, ctx.from.id, days));
}

export async function resumeSubscriptions(ctx: BotContext, deps: BotDeps) {
  if (!ctx.from) return;
  await ctx.reply(resumeAll(deps, ctx.from.id));
}
