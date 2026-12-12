import { Markup, TelegramError } from 'telegraf';
import type { BotContext, BotDeps } from './context.ts';
import { describeError, isUnexpected } from './errors.ts';
import {
  escapeHtml,
  formatStop,
  formatStopList,
  splitMessage,
} from '../format.ts';
import { localTime } from '../time.ts';
import { parseStopId } from '../validation.ts';
import type { StopRef } from '../transit/parser.ts';
import { temporaryStartCallback } from './menu.ts';

const MAX_SEARCH_RESULTS = 40;
/** Hasta este número de resultados se muestran como botones. */
const MAX_SEARCH_BUTTONS = 10;

export function stopKeyboard(stopId: string) {
  return Markup.inlineKeyboard([
    [
      Markup.button.callback('🔄 Actualizar', `stop:refresh:${stopId}`),
      Markup.button.callback('⏱️ Avisar ahora', temporaryStartCallback(stopId)),
    ],
    [Markup.button.callback('🔔 Crear aviso fijo', `sub:new:${stopId}`)],
  ]);
}

/** Envía varios mensajes HTML si el texto no cabe en uno. */
export async function replyLong(ctx: BotContext, text: string): Promise<void> {
  for (const chunk of splitMessage(text)) {
    await ctx.reply(chunk, { parse_mode: 'HTML' });
  }
}

function logQueryError(deps: BotDeps, error: unknown, meta: object = {}) {
  if (isUnexpected(error)) {
    deps.logger.error('Error consultando la web', { ...meta, error });
  } else {
    deps.logger.warn('Consulta fallida', {
      ...meta,
      error: error instanceof Error ? error.message : error,
    });
  }
}

async function replyError(ctx: BotContext, deps: BotDeps, error: unknown) {
  logQueryError(deps, error);
  await ctx.reply(describeError(error));
}

/**
 * Muestra los resultados de una búsqueda: si solo hay uno, directamente esa
 * parada; si hay pocos, como botones; si no, como lista de enlaces /1512.
 */
async function replySearchResults(
  ctx: BotContext,
  deps: BotDeps,
  query: string,
  results: readonly StopRef[],
) {
  const [only] = results;
  // Si la única coincidencia es lo que ya se ha consultado, mostrarla otra vez
  // volvería a dar la misma lista.
  if (results.length === 1 && only && only.id !== query) {
    await showStop(ctx, deps, only.id);
    return;
  }
  if (results.length <= MAX_SEARCH_BUTTONS) {
    await ctx.reply(
      `🔎 Paradas que coinciden con «${query}». Toca una para ver sus autobuses:`,
      Markup.inlineKeyboard(
        results.map((r) => [
          Markup.button.callback(
            `${r.id} · ${r.name}`.slice(0, 60),
            `stop:show:${r.id}`,
          ),
        ]),
      ),
    );
    return;
  }
  const shown = results.slice(0, MAX_SEARCH_RESULTS);
  let text = formatStopList(
    `🔎 Paradas que coinciden con «${escapeHtml(query)}»:`,
    shown,
  );
  if (results.length > shown.length) {
    text += `\n\n…y ${results.length - shown.length} más. Afina la búsqueda para verlas.`;
  }
  await replyLong(ctx, text);
}

/**
 * Muestra los próximos autobuses de una parada. Con `edit`, actualiza el
 * mensaje del botón pulsado en lugar de enviar uno nuevo.
 */
export async function showStop(
  ctx: BotContext,
  deps: BotDeps,
  stopId: string,
  { edit = false } = {},
): Promise<void> {
  let page;
  try {
    page = await deps.transit.getStop(stopId, { fresh: edit });
  } catch (error) {
    if (edit) {
      logQueryError(deps, error, { stopId });
      await ctx.answerCbQuery(describeError(error).slice(0, 190));
      return;
    }
    await replyError(ctx, deps, error);
    return;
  }

  if (page.kind === 'not-found') {
    const text = `La parada ${stopId} no existe. Comprueba el número o búscala por su nombre con /buscar.`;
    if (edit) await ctx.answerCbQuery(text.slice(0, 190));
    else await ctx.reply(text);
    return;
  }
  if (page.kind === 'search') {
    if (edit) await ctx.answerCbQuery();
    await replySearchResults(ctx, deps, stopId, page.results);
    return;
  }

  deps.repo.saveStop(
    stopId,
    page.name,
    page.arrivals.map((a) => a.line),
  );
  if (ctx.from) deps.repo.recordStopQuery(ctx.from.id, stopId);

  const updatedAt = localTime(new Date(), deps.config.timeZone).hhmm;
  const text = formatStop(stopId, page.name, page.arrivals, updatedAt);
  const extra = { parse_mode: 'HTML' as const, ...stopKeyboard(stopId) };

  if (!edit) {
    await ctx.reply(text, extra);
    return;
  }
  try {
    await ctx.editMessageText(text, extra);
    await ctx.answerCbQuery('Actualizado');
  } catch (error) {
    if (
      error instanceof TelegramError &&
      /message is not modified/i.test(error.description)
    ) {
      await ctx.answerCbQuery('Sin cambios');
      return;
    }
    throw error;
  }
}

/** Busca paradas por nombre y muestra los resultados. */
export async function searchStops(
  ctx: BotContext,
  deps: BotDeps,
  query: string,
): Promise<void> {
  let page;
  try {
    page = await deps.transit.searchStops(query);
  } catch (error) {
    await replyError(ctx, deps, error);
    return;
  }
  if (page.kind === 'search') {
    await replySearchResults(ctx, deps, query, page.results);
  } else if (page.kind === 'not-found') {
    await ctx.reply(
      `No encuentro ninguna parada con «${query}». Prueba con otra palabra.`,
    );
  } else {
    // La web ha devuelto directamente una parada, pero sin su número.
    const updatedAt = localTime(new Date(), deps.config.timeZone).hhmm;
    await ctx.reply(formatStop(null, page.name, page.arrivals, updatedAt), {
      parse_mode: 'HTML',
    });
  }
}

/**
 * Interpreta lo que escribe el usuario: un número es una parada y un texto
 * es una búsqueda por nombre.
 */
export async function handleStopQuery(
  ctx: BotContext,
  deps: BotDeps,
  text: string,
): Promise<boolean> {
  const query = text.trim();
  if (/^\/?\d+$/.test(query)) {
    let stopId;
    try {
      stopId = parseStopId(query);
    } catch (error) {
      await ctx.reply(describeError(error));
      return false;
    }
    await showStop(ctx, deps, stopId);
    return true;
  }
  if (query.length < 3) {
    await ctx.reply(
      'Escribe el número de la parada (por ejemplo 1512) o al menos 3 letras de su nombre.',
    );
    return false;
  }
  await searchStops(ctx, deps, query);
  return true;
}

export async function showFavorites(ctx: BotContext, deps: BotDeps) {
  if (!ctx.from) return;
  const favorites = deps.repo.listFavoriteStops(ctx.from.id);
  if (favorites.length === 0) {
    await ctx.reply(
      'Aún no has consultado ninguna parada. Escríbeme su número o usa /buscar.',
    );
    return;
  }
  const buttons = favorites.map((f) => [
    Markup.button.callback(
      `${f.stopId} · ${f.name ?? 'Parada'}`.slice(0, 60),
      `stop:show:${f.stopId}`,
    ),
  ]);
  await ctx.reply(
    '⭐ Tus paradas recientes. Toca una para ver sus autobuses:',
    {
      ...Markup.inlineKeyboard(buttons),
    },
  );
}
