import type { BotContext, BotDeps } from './context.ts';
import { replyLong } from './stops.ts';
import { describeError, isUnexpected } from './errors.ts';
import { formatLine, formatLineCatalog } from '../format.ts';
import { LINES } from '../transit/lines.ts';
import { parseLine } from '../validation.ts';

export async function showLineCatalog(ctx: BotContext): Promise<void> {
  await replyLong(ctx, formatLineCatalog(LINES));
}

/** Muestra las paradas de una línea y aprende qué líneas pasan por cada una. */
export async function showLine(
  ctx: BotContext,
  deps: BotDeps,
  rawLine: string,
): Promise<void> {
  if (!rawLine.trim()) {
    await ctx.reply(
      'Indica la línea, por ejemplo /linea 4, o mira todas con /lineas.',
    );
    return;
  }
  let lineId;
  try {
    lineId = parseLine(rawLine);
  } catch (error) {
    await ctx.reply(describeError(error));
    return;
  }

  let page;
  try {
    page = await deps.transit.getLine(lineId);
  } catch (error) {
    if (isUnexpected(error)) {
      deps.logger.error('Error consultando una línea', { lineId, error });
    }
    await ctx.reply(describeError(error));
    return;
  }
  if (page.sections.length === 0) {
    await ctx.reply(
      `No encuentro la línea ${lineId}. Mira las disponibles con /lineas.`,
    );
    return;
  }

  for (const section of page.sections) {
    for (const stop of section.stops) {
      deps.repo.saveStop(stop.id, stop.name, [lineId, ...stop.transfers]);
    }
  }
  await replyLong(ctx, formatLine(lineId, page));
}
