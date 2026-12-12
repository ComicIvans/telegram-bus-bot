import { Scenes, session, Telegraf } from 'telegraf';
import { message } from 'telegraf/filters';
import { COMMANDS, type BotContext, type BotDeps } from './context.ts';
import { authorize, logUpdates } from './middleware.ts';
import {
  createStopQueryScene,
  createSubscribeScene,
  STOP_QUERY_SCENE,
  SUBSCRIBE_SCENE,
  type SubscribeState,
} from './scenes.ts';
import { handleStopQuery, showFavorites, showStop } from './stops.ts';
import { showLine, showLineCatalog } from './lines.ts';
import {
  deleteSubscription,
  editSubscription,
  listSubscriptions,
  muteSubscription,
  pauseFromButton,
  pauseSubscriptions,
  resumeSubscriptions,
  showPauseMenu,
} from './subscriptions.ts';
import {
  mainMenu,
  menuAction,
  PAUSE_CALLBACK,
  SUBSCRIPTION_DONE,
  TEMPORARY_CREATE,
  TEMPORARY_LINE,
  TEMPORARY_START,
  WIZARD_CALLBACK_PREFIX,
  type MenuAction,
} from './menu.ts';
import {
  CANCEL_TEMPORARY_CALLBACK,
  MUTE_CALLBACK,
} from '../notifications/keyboard.ts';
import {
  cancelTemporary,
  chooseTemporaryDuration,
  createTemporary,
  startTemporary,
} from './temporary.ts';
import { parseStopId } from '../validation.ts';

const HELP_TEXT =
  '¡Hola! 👋 Soy tu bot de autobuses urbanos de Granada.\n\n' +
  'Escríbeme el número de una parada (por ejemplo <b>1512</b>) o parte de su ' +
  'nombre (por ejemplo <b>catedral</b>) y te digo cuándo pasan los próximos ' +
  'autobuses.\n\n' +
  '<b>Comandos</b>\n' +
  COMMANDS.map((c) => `/${c.command} · ${c.description}`).join('\n') +
  '\n\nEn una parada, ⏱️ <b>Avisar ahora</b> te avisa de una línea solo ' +
  'durante un rato (por ejemplo, la próxima media hora) y luego se borra solo.' +
  '\n\nEn los resultados puedes tocar /1512 para ver esa parada, o /linea_4 ' +
  'para ver las paradas de una línea.\n\n' +
  'Lo más habitual también lo tienes en los botones de abajo.';

export function createBot(deps: BotDeps): Telegraf<BotContext> {
  const { config, logger } = deps;
  const bot = new Telegraf<BotContext>(config.telegramToken);

  bot.use(logUpdates(logger));
  bot.use(
    authorize(
      { userIds: config.allowedUserIds, usernames: config.allowedUsernames },
      logger,
    ),
  );
  bot.use(session());

  // Si el asistente acaba de caducar, se avisa en lugar de tomar la respuesta
  // por otra cosa (un "4" pasaría a ser una consulta de la parada 4). Si
  // caducó hace mucho, el mensaje ya no es una respuesta y se trata normal.
  bot.use(async (ctx, next) => {
    const scenes = ctx.session?.__scenes;
    const now = Math.floor(Date.now() / 1000);
    if (
      !scenes?.current ||
      scenes.expires === undefined ||
      scenes.expires >= now
    ) {
      return next();
    }
    const command = scenes.current === SUBSCRIBE_SCENE ? 'suscribir' : 'parada';
    const recent = now - scenes.expires < config.sceneTtlSeconds;
    delete ctx.session.__scenes;
    const text =
      ctx.message && 'text' in ctx.message ? ctx.message.text : undefined;
    // Comandos y botones siguen funcionando con normalidad.
    if (!recent || !text || text.startsWith('/')) return next();
    await ctx.reply(
      `El asistente anterior ha caducado por inactividad. Empieza de nuevo con /${command}.`,
      mainMenu(),
    );
  });

  const stage = new Scenes.Stage<BotContext>(
    [createStopQueryScene(deps), createSubscribeScene(deps)],
    { ttl: config.sceneTtlSeconds },
  );

  // Los manejadores del stage van antes que el asistente activo: /cancelar y
  // los botones funcionan también a mitad de un asistente.
  stage.command('cancelar', async (ctx) => {
    if (ctx.scene.current) {
      await ctx.scene.leave();
      await ctx.reply('Cancelado.', mainMenu());
    } else {
      await ctx.reply('No hay nada que cancelar.', mainMenu());
    }
  });

  // Menú fijo. Funciona también a mitad de un asistente: tocar otro botón es
  // la forma natural de dejar lo que se estaba haciendo.
  const menuHandlers: Record<
    MenuAction,
    (ctx: BotContext) => Promise<unknown>
  > = {
    stop: (ctx) => ctx.scene.enter(STOP_QUERY_SCENE),
    favorites: (ctx) => showFavorites(ctx, deps),
    subscriptions: (ctx) => listSubscriptions(ctx, deps),
    subscribe: (ctx) => ctx.scene.enter(SUBSCRIBE_SCENE, {}),
    lines: (ctx) => showLineCatalog(ctx),
    pause: (ctx) => showPauseMenu(ctx, deps),
  };
  stage.on(message('text'), async (ctx, next) => {
    const action = menuAction(ctx.message.text);
    if (!action) return next();
    if (ctx.scene.current) await ctx.scene.leave();
    await menuHandlers[action](ctx);
  });
  stage.action(/^stop:refresh:(\d{1,6})$/, (ctx) =>
    showStop(ctx, deps, ctx.match[1] ?? '', { edit: true }),
  );
  stage.action(/^stop:show:(\d{1,6})$/, async (ctx) => {
    await ctx.answerCbQuery();
    await showStop(ctx, deps, ctx.match[1] ?? '');
  });
  stage.action(/^sub:new:(\d{1,6})$/, async (ctx) => {
    await ctx.answerCbQuery();
    const state: SubscribeState = { stopId: ctx.match[1] ?? '' };
    await ctx.scene.enter(SUBSCRIBE_SCENE, state);
  });
  stage.action(/^sub:del:(\d+)$/, (ctx) =>
    deleteSubscription(ctx, deps, Number(ctx.match[1])),
  );
  stage.action(/^sub:edit:(\d+)$/, (ctx) =>
    editSubscription(ctx, deps, Number(ctx.match[1]), 'replace'),
  );
  stage.action(/^sub:add:(\d+)$/, (ctx) =>
    editSubscription(ctx, deps, Number(ctx.match[1]), 'add'),
  );
  stage.action(SUBSCRIPTION_DONE, async (ctx) => {
    await ctx.answerCbQuery('👍');
    await ctx.editMessageReplyMarkup(undefined).catch(() => undefined);
  });
  stage.action(PAUSE_CALLBACK, (ctx) =>
    pauseFromButton(ctx, deps, ctx.match[1] ?? ''),
  );
  stage.action(MUTE_CALLBACK, (ctx) => {
    const [, id, year, month, day] = ctx.match;
    return muteSubscription(ctx, deps, Number(id), `${year}-${month}-${day}`);
  });
  stage.action(TEMPORARY_START, (ctx) =>
    startTemporary(ctx, deps, ctx.match[1] ?? ''),
  );
  stage.action(TEMPORARY_LINE, (ctx) =>
    chooseTemporaryDuration(ctx, deps, ctx.match[1] ?? '', ctx.match[2] ?? ''),
  );
  stage.action(TEMPORARY_CREATE, (ctx) =>
    createTemporary(
      ctx,
      deps,
      ctx.match[1] ?? '',
      ctx.match[2] ?? '',
      Number(ctx.match[3]),
    ),
  );
  stage.action(CANCEL_TEMPORARY_CALLBACK, (ctx) =>
    cancelTemporary(ctx, deps, Number(ctx.match[1])),
  );
  bot.use(stage.middleware());

  // Botones de un asistente que ya ha terminado.
  bot.action(new RegExp(`^${WIZARD_CALLBACK_PREFIX}`), (ctx) =>
    ctx.answerCbQuery('Ese paso ya ha terminado'),
  );

  bot.start((ctx) =>
    ctx.reply(HELP_TEXT, { parse_mode: 'HTML', ...mainMenu() }),
  );
  bot.help((ctx) =>
    ctx.reply(HELP_TEXT, { parse_mode: 'HTML', ...mainMenu() }),
  );

  bot.command('parada', (ctx) =>
    ctx.payload.trim()
      ? handleStopQuery(ctx, deps, ctx.payload)
      : ctx.scene.enter(STOP_QUERY_SCENE),
  );
  bot.command('buscar', (ctx) =>
    ctx.payload.trim()
      ? handleStopQuery(ctx, deps, ctx.payload)
      : ctx.scene.enter(STOP_QUERY_SCENE),
  );
  bot.command('misparadas', (ctx) => showFavorites(ctx, deps));
  bot.command('lineas', (ctx) => showLineCatalog(ctx));
  bot.command('linea', (ctx) => showLine(ctx, deps, ctx.payload));
  bot.command('suscribir', async (ctx) => {
    const state: SubscribeState = {};
    if (ctx.payload.trim()) {
      try {
        state.stopId = parseStopId(ctx.payload);
      } catch {
        // Si no es un número, el asistente preguntará la parada.
      }
    }
    await ctx.scene.enter(SUBSCRIBE_SCENE, state);
  });
  bot.command('missuscripciones', (ctx) => listSubscriptions(ctx, deps));
  bot.command('pausar', (ctx) => pauseSubscriptions(ctx, deps, ctx.payload));
  bot.command('reanudar', (ctx) => resumeSubscriptions(ctx, deps));

  // Atajos que aparecen como enlaces en los mensajes: /1512 y /linea_c30.
  bot.hears(/^\/(\d{1,6})(?:@\w+)?$/, (ctx) =>
    handleStopQuery(ctx, deps, ctx.match[1] ?? ''),
  );
  bot.hears(/^\/linea_([a-z0-9]{1,4})(?:@\w+)?$/i, (ctx) =>
    showLine(ctx, deps, ctx.match[1] ?? ''),
  );

  bot.on(message('text'), async (ctx) => {
    if (ctx.message.text.startsWith('/')) {
      await ctx.reply(
        'No conozco ese comando. Usa /help para ver la lista.',
        mainMenu(),
      );
      return;
    }
    await handleStopQuery(ctx, deps, ctx.message.text);
  });
  bot.on(message(), (ctx) =>
    ctx.reply(
      'Escríbeme un número de parada, un nombre o usa los botones de abajo.',
      mainMenu(),
    ),
  );

  bot.catch(async (error, ctx) => {
    logger.error('Error no controlado procesando un update', {
      updateId: ctx.update.update_id,
      type: ctx.updateType,
      error,
    });
    // Cada respuesta por separado: si el botón ya se había contestado, el
    // mensaje tiene que llegar igualmente. Si ni así se puede, no hay más que
    // hacer.
    if (ctx.callbackQuery) {
      await ctx.answerCbQuery('Algo ha fallado').catch(() => undefined);
    }
    if (ctx.chat) {
      await ctx
        .reply('Algo ha fallado. Prueba de nuevo en un momento.')
        .catch(() => undefined);
    }
  });

  return bot;
}
