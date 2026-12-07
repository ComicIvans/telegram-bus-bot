import { Markup, Scenes, type Middleware } from 'telegraf';
import type { BotContext, BotDeps } from './context.ts';
import { describeError, isUnexpected } from './errors.ts';
import { handleStopQuery, replyLong } from './stops.ts';
import { escapeHtml, formatStopList, formatSubscription } from '../format.ts';
import { compareLines, findLine, LINES } from '../transit/lines.ts';
import { localTime, type DayCode } from '../time.ts';
import {
  parseDays,
  parseLine,
  parseStopId,
  parseTimeSlots,
  ValidationError,
} from '../validation.ts';

export const STOP_QUERY_SCENE = 'stop-query';
export const SUBSCRIBE_SCENE = 'subscribe';

export interface SubscribeState {
  stopId?: string;
  stopName?: string;
  suggestedLines?: string[];
  line?: string;
  days?: DayCode[];
  /** Si se está cambiando un aviso existente: solo se piden días y horas. */
  editing?: { id: number; summary: string };
}

const subscribeState = (ctx: BotContext) => ctx.wizard.state as SubscribeState;

/** "/1512" o "/1512@bot" -> "1512" (los resultados de búsqueda se tocan así). */
function stopCommand(text: string): string | null {
  return /^\/(\d{1,6})(?:@\w+)?$/.exec(text)?.[1] ?? null;
}

/**
 * Lee la respuesta de texto de un paso. Si no es texto o es un comando, lo
 * explica y devuelve null para que el paso se repita.
 */
async function readAnswer(
  ctx: BotContext,
  { allowStopCommand = false } = {},
): Promise<string | null> {
  const text =
    ctx.message && 'text' in ctx.message ? ctx.message.text.trim() : null;
  if (text === null) {
    await ctx.reply('Responde con un mensaje de texto, o usa /cancelar.');
    return null;
  }
  if (text.startsWith('/')) {
    const stop = allowStopCommand ? stopCommand(text) : null;
    if (stop) return stop;
    await ctx.reply(
      'Estás a mitad de una operación. Responde a la pregunta o usa /cancelar para salir.',
    );
    return null;
  }
  return text;
}

/**
 * Se ejecuta antes de cada paso de un asistente:
 * - Renueva su caducidad, para que cuente desde la última respuesta y no
 *   desde que empezó.
 * - Deja pasar solo mensajes nuevos. Un mensaje editado, un botón antiguo o
 *   un cambio de estado del chat no son respuestas a la pregunta.
 */
function sceneGuard(deps: BotDeps): Middleware<BotContext> {
  return async (ctx, next) => {
    ctx.scene.session.expires =
      Math.floor(Date.now() / 1000) + deps.config.sceneTtlSeconds;
    // El paso 0 es la entrada: llega con el comando o el botón que la abrió.
    if (ctx.wizard.cursor === 0 || ctx.message) return next();
    if (ctx.editedMessage) {
      await ctx.reply(
        'Para responder, envía un mensaje nuevo: editar el anterior no cuenta.',
      );
    } else if (ctx.callbackQuery) {
      await ctx.answerCbQuery(
        'Termina antes lo que estás haciendo o usa /cancelar',
      );
    }
  };
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    rows.push(items.slice(i, i + size));
  }
  return rows;
}

/** Asistente de consulta: pide una parada (número o nombre) y la muestra. */
export function createStopQueryScene(deps: BotDeps) {
  const scene = new Scenes.WizardScene<BotContext>(
    STOP_QUERY_SCENE,
    async (ctx) => {
      await ctx.reply(
        '¿Qué parada? Escribe su número (por ejemplo 1512) o parte del nombre.',
      );
      return ctx.wizard.next();
    },
    async (ctx) => {
      const text = await readAnswer(ctx, { allowStopCommand: true });
      if (text === null) return;
      if (await handleStopQuery(ctx, deps, text)) {
        await ctx.scene.leave();
      }
    },
  );
  scene.use(sceneGuard(deps));
  return scene;
}

/**
 * Carga la parada elegida y guarda en el estado su nombre y las líneas que se
 * sabe que pasan por ella. Devuelve false (tras explicarlo) si no sirve.
 */
async function loadStop(
  ctx: BotContext,
  deps: BotDeps,
  stopId: string,
): Promise<boolean> {
  let page;
  try {
    page = await deps.transit.getStop(stopId);
  } catch (error) {
    if (isUnexpected(error)) {
      deps.logger.error('Error cargando parada en el asistente', { error });
    }
    await ctx.reply(
      `${describeError(error)}\nEscribe el número otra vez o usa /cancelar.`,
    );
    return false;
  }
  if (page.kind === 'not-found') {
    await ctx.reply(`La parada ${stopId} no existe. Prueba con otro número.`);
    return false;
  }
  if (page.kind === 'search') {
    await replyLong(
      ctx,
      formatStopList(
        '¿Te refieres a alguna de estas? Toca su número:',
        page.results,
      ),
    );
    return false;
  }

  const arrivalLines = page.arrivals.map((a) => a.line);
  deps.repo.saveStop(stopId, page.name, arrivalLines);
  const known = deps.repo.getStop(stopId)?.lines ?? [];
  const state = subscribeState(ctx);
  state.stopId = stopId;
  state.stopName = page.name;
  state.suggestedLines = [...new Set([...known, ...arrivalLines])].sort(
    compareLines,
  );
  return true;
}

async function askStop(ctx: BotContext) {
  await ctx.reply(
    '🔔 Vamos a crear un aviso.\n\n' +
      '¿En qué parada? Escribe su número (por ejemplo 1512) o parte del nombre.\n\n' +
      'Puedes salir en cualquier momento con /cancelar.',
    Markup.removeKeyboard(),
  );
}

async function askLine(ctx: BotContext) {
  const {
    stopId = '',
    stopName = '',
    suggestedLines = [],
  } = subscribeState(ctx);
  const header = `🚏 Parada <b>${escapeHtml(stopId)}</b> · ${escapeHtml(stopName)}\n\n`;
  if (suggestedLines.length > 0) {
    await ctx.reply(
      `${header}¿Qué línea quieres vigilar? Elige una o escríbela.`,
      {
        parse_mode: 'HTML',
        ...Markup.keyboard(chunk(suggestedLines, 4)).resize().oneTime(),
      },
    );
  } else {
    await ctx.reply(
      `${header}¿Qué línea quieres vigilar? Escribe su código (por ejemplo 4, C30 o N1).`,
      { parse_mode: 'HTML', ...Markup.removeKeyboard() },
    );
  }
}

async function askDays(ctx: BotContext) {
  await ctx.reply(
    '📅 ¿Qué días? Por ejemplo: L-V, S,D, L,X,V o «todos».',
    Markup.keyboard([['L-V', 'Todos'], ['S,D']])
      .resize()
      .oneTime(),
  );
}

async function askTimeSlots(ctx: BotContext, deps: BotDeps) {
  const thresholds = [...deps.config.thresholds].reverse().join(', ');
  await ctx.reply(
    '🕒 ¿En qué franjas horarias? Te avisaré de los autobuses que lleguen ' +
      `dentro de ellas, ${thresholds} minutos antes.\n\n` +
      'Ejemplo: 07:30-08:30, o varias separadas por comas: 07:30-08:30, 14:00-15:00',
    Markup.removeKeyboard(),
  );
}

/** Asistente para crear (o actualizar) un aviso. */
export function createSubscribeScene(deps: BotDeps) {
  const scene = new Scenes.WizardScene<BotContext>(
    SUBSCRIBE_SCENE,
    // 0. Entrada. Si viene del botón "Crear aviso", la parada ya está elegida.
    async (ctx) => {
      const state = subscribeState(ctx);
      // Desde «✏️ Cambiar»: parada y línea ya elegidas.
      if (state.editing && state.stopId && state.line) {
        await ctx.reply(
          `${state.editing.summary}\n\nPuedes salir sin cambiar nada con /cancelar.`,
          { parse_mode: 'HTML' },
        );
        await askDays(ctx);
        return ctx.wizard.selectStep(3);
      }
      if (state.stopId) {
        if (await loadStop(ctx, deps, state.stopId)) {
          await askLine(ctx);
          return ctx.wizard.selectStep(2);
        }
        delete state.stopId;
      }
      await askStop(ctx);
      return ctx.wizard.next();
    },

    // 1. Parada (número, /número o nombre para buscar).
    async (ctx) => {
      const text = await readAnswer(ctx, { allowStopCommand: true });
      if (text === null) return;

      if (/^\d+$/.test(text)) {
        let stopId;
        try {
          stopId = parseStopId(text);
        } catch (error) {
          await ctx.reply(describeError(error));
          return;
        }
        if (!(await loadStop(ctx, deps, stopId))) return;
        await askLine(ctx);
        return ctx.wizard.next();
      }

      if (text.length < 3) {
        await ctx.reply(
          'Escribe el número de la parada o al menos 3 letras de su nombre.',
        );
        return;
      }
      let page;
      try {
        page = await deps.transit.searchStops(text);
      } catch (error) {
        if (isUnexpected(error)) {
          deps.logger.error('Error buscando paradas en el asistente', {
            error,
          });
        }
        await ctx.reply(describeError(error));
        return;
      }
      if (page.kind === 'search' && page.results.length === 1) {
        // Una sola coincidencia: se elige directamente.
        if (!(await loadStop(ctx, deps, page.results[0]?.id ?? ''))) return;
        await askLine(ctx);
        return ctx.wizard.next();
      }
      if (page.kind === 'search') {
        await replyLong(
          ctx,
          formatStopList(
            `Paradas que coinciden con «${escapeHtml(text)}». Toca su número:`,
            page.results.slice(0, 40),
          ),
        );
      } else if (page.kind === 'stop') {
        await ctx.reply(
          `He encontrado «${page.name}», pero necesito su número: escríbelo ` +
            '(aparece en la marquesina) o busca con otro nombre.',
        );
      } else {
        await ctx.reply(
          `No encuentro una parada con «${text}». Prueba con otro nombre o con su número.`,
        );
      }
    },

    // 2. Línea.
    async (ctx) => {
      const text = await readAnswer(ctx);
      if (text === null) return;
      const state = subscribeState(ctx);
      let line;
      try {
        line = parseLine(text);
      } catch (error) {
        await ctx.reply(describeError(error));
        return;
      }
      const suggested = state.suggestedLines ?? [];
      if (!findLine(line) && !suggested.includes(line)) {
        await ctx.reply(
          `No conozco la línea ${line}. Las líneas son: ${LINES.map((l) => l.id).join(', ')}.`,
        );
        return;
      }
      state.line = line;

      const notes: string[] = [];
      if (suggested.length > 0 && !suggested.includes(line)) {
        notes.push(
          `Ojo: no tengo constancia de que la línea ${line} pare aquí. Si no pasa, no recibirás avisos.`,
        );
      }
      if (
        ctx.from &&
        state.stopId &&
        deps.repo.findActiveSubscription(ctx.from.id, state.stopId, line)
      ) {
        notes.push(
          'Ya tenías un aviso para esta línea y parada: lo actualizaré con los nuevos días y horas.',
        );
      }
      if (notes.length > 0) await ctx.reply(notes.join('\n\n'));
      await askDays(ctx);
      return ctx.wizard.next();
    },

    // 3. Días.
    async (ctx) => {
      const text = await readAnswer(ctx);
      if (text === null) return;
      try {
        subscribeState(ctx).days = parseDays(text);
      } catch (error) {
        await ctx.reply(describeError(error));
        return;
      }
      await askTimeSlots(ctx, deps);
      return ctx.wizard.next();
    },

    // 4. Franjas horarias y guardado.
    async (ctx) => {
      const text = await readAnswer(ctx);
      if (text === null) return;
      let timeSlots;
      try {
        timeSlots = parseTimeSlots(text);
      } catch (error) {
        if (error instanceof ValidationError) {
          await ctx.reply(error.message);
          return;
        }
        throw error;
      }

      const { stopId, stopName, line, days } = subscribeState(ctx);
      if (!ctx.from || !ctx.chat || !stopId || !line || !days) {
        await ctx.reply(
          'Se ha perdido el progreso. Empieza de nuevo con /suscribir.',
        );
        return ctx.scene.leave();
      }

      try {
        const { subscription, created } = deps.repo.upsertSubscription({
          userId: ctx.from.id,
          chatId: ctx.chat.id,
          stopId,
          line,
          days,
          timeSlots,
        });
        const today = localTime(new Date(), deps.config.timeZone).date;
        await ctx.reply(
          `✅ Aviso ${created ? 'creado' : 'actualizado'}:\n\n` +
            `${formatSubscription(subscription, stopName ?? null, today)}\n\n` +
            'Puedes verlo o borrarlo en /missuscripciones.',
          { parse_mode: 'HTML', ...Markup.removeKeyboard() },
        );
      } catch (error) {
        deps.logger.error('No se pudo guardar la suscripción', { error });
        await ctx.reply(
          'No he podido guardar el aviso. Inténtalo de nuevo o usa /cancelar.',
        );
        return;
      }
      return ctx.scene.leave();
    },
  );
  scene.use(sceneGuard(deps));
  return scene;
}
