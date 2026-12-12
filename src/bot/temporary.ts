/**
 * Avisos temporales: desde una parada, «⏱️ Avisar ahora» vigila una línea
 * durante los próximos minutos y después se borra solo. Todo va con botones
 * que llevan sus datos, sin asistente.
 */
import type { InlineKeyboardMarkup } from 'telegraf/types';
import type { BotContext, BotDeps } from './context.ts';
import { escapeHtml } from '../format.ts';
import { epochMinute, localTime } from '../time.ts';
import { LINES } from '../transit/lines.ts';
import { parseLine, parseStopId, type WeekSchedule } from '../validation.ts';
import {
  TEMPORARY_DURATIONS,
  temporaryDurationKeyboard,
  temporaryLineKeyboard,
} from './menu.ts';
import { cancelTemporaryCallback } from '../notifications/keyboard.ts';

/**
 * Franja de un aviso temporal: desde ahora hasta dentro de `minutes`, en hora
 * local. Si cruza la medianoche se queda en el día en que empieza, como
 * cualquier otra franja. Caduca al acabar el último minuto de la franja.
 */
export function temporaryWindow(
  now: Date,
  minutes: number,
  timeZone: string,
): { schedule: WeekSchedule; expiresAt: number; until: string } {
  const start = localTime(now, timeZone);
  const end = localTime(new Date(now.getTime() + minutes * 60_000), timeZone);
  return {
    schedule: { [start.day]: [{ from: start.hhmm, to: end.hhmm }] },
    expiresAt: epochMinute(now) + minutes + 1,
    until: end.hhmm,
  };
}

function stopLabel(deps: BotDeps, stopId: string): string {
  const name = deps.repo.getStop(stopId)?.name;
  return name
    ? `<b>${escapeHtml(stopId)}</b> · ${escapeHtml(name)}`
    : `<b>${escapeHtml(stopId)}</b>`;
}

/** Cambia el mensaje del botón pulsado; si no se puede, envía uno nuevo. */
async function replaceMessage(
  ctx: BotContext,
  text: string,
  keyboard?: InlineKeyboardMarkup,
) {
  const extra = {
    parse_mode: 'HTML' as const,
    ...(keyboard ? { reply_markup: keyboard } : {}),
  };
  await ctx.editMessageText(text, extra).catch(() => ctx.reply(text, extra));
}

/** Botón «⏱️ Avisar ahora» de una parada: pregunta la línea. */
export async function startTemporary(
  ctx: BotContext,
  deps: BotDeps,
  stopId: string,
) {
  await ctx.answerCbQuery();
  const known = deps.repo.getStop(stopId)?.lines ?? [];
  const lines = known.length > 0 ? known : LINES.map((l) => l.id);
  await ctx.reply(
    `⏱️ ¿Qué línea vigilo en la parada ${stopLabel(deps, stopId)}?`,
    { parse_mode: 'HTML', reply_markup: temporaryLineKeyboard(stopId, lines) },
  );
}

/** Línea elegida: pregunta durante cuánto tiempo. */
export async function chooseTemporaryDuration(
  ctx: BotContext,
  deps: BotDeps,
  stopId: string,
  line: string,
) {
  await ctx.answerCbQuery();
  const thresholds = [...deps.config.thresholds].reverse().join(', ');
  await replaceMessage(
    ctx,
    `⏱️ Línea <b>${escapeHtml(line)}</b> en la parada ${stopLabel(deps, stopId)}.\n\n` +
      '¿Durante cuánto tiempo? Te avisaré de los autobuses que lleguen en ' +
      `ese rato, ${thresholds} minutos antes. Después el aviso se borra solo.`,
    temporaryDurationKeyboard(stopId, line),
  );
}

/** Duración elegida: crea el aviso temporal. */
export async function createTemporary(
  ctx: BotContext,
  deps: BotDeps,
  rawStopId: string,
  rawLine: string,
  minutes: number,
) {
  if (!ctx.from || !ctx.chat) return;
  let stopId;
  let line;
  try {
    stopId = parseStopId(rawStopId);
    line = parseLine(rawLine);
  } catch {
    await ctx.answerCbQuery();
    return;
  }
  if (!(TEMPORARY_DURATIONS as readonly number[]).includes(minutes)) {
    await ctx.answerCbQuery();
    return;
  }

  const now = new Date();
  const { schedule, expiresAt, until } = temporaryWindow(
    now,
    minutes,
    deps.config.timeZone,
  );
  const replaced = deps.repo
    .listUserSubscriptions(ctx.from.id, epochMinute(now))
    .some(
      (s) => s.expiresAt !== null && s.stopId === stopId && s.line === line,
    );
  const subscription = deps.repo.createTemporarySubscription({
    userId: ctx.from.id,
    chatId: ctx.chat.id,
    stopId,
    line,
    schedule,
    expiresAt,
  });

  const thresholds = [...deps.config.thresholds].reverse().join(', ');
  await ctx.answerCbQuery('✅ Aviso creado');
  await replaceMessage(
    ctx,
    `✅ Te avisaré de los <b>${escapeHtml(line)}</b> que lleguen a la parada ` +
      `${stopLabel(deps, stopId)} hasta las <b>${until}</b>, ${thresholds} ` +
      'minutos antes. Después el aviso se borra solo.' +
      (replaced
        ? '\n\nSustituye al aviso temporal que tenías para esta línea y parada.'
        : ''),
    {
      inline_keyboard: [
        [
          {
            text: '❌ Cancelar este aviso',
            callback_data: cancelTemporaryCallback(subscription.id),
          },
        ],
      ],
    },
  );
}

/** Botón «Cancelar» o «Dejar de avisar» de un aviso temporal. */
export async function cancelTemporary(
  ctx: BotContext,
  deps: BotDeps,
  id: number,
) {
  if (!ctx.from) return;
  const cancelled = deps.repo.cancelTemporarySubscription(id, ctx.from.id);
  await ctx.answerCbQuery(
    cancelled ? '🔕 Aviso cancelado' : 'Ese aviso ya ha terminado',
  );
  await ctx.editMessageReplyMarkup(undefined).catch(() => undefined);
}
