import { Scenes, type Middleware } from 'telegraf';
import type { BotContext, BotDeps } from './context.ts';
import { describeError, isUnexpected } from './errors.ts';
import { handleStopQuery, replyLong } from './stops.ts';
import { escapeHtml, formatStopList, formatSubscription } from '../format.ts';
import { compareLines, findLine, LINES } from '../transit/lines.ts';
import { DAY_CODES, localTime, type DayCode } from '../time.ts';
import {
  applySchedule,
  formatDays,
  isRemoval,
  looksLikeSchedule,
  parseDays,
  parseLine,
  parseSchedule,
  parseStopId,
  parseTimeSlots,
  scheduleDays,
  type ScheduleEntry,
} from '../validation.ts';
import type { Subscription } from '../db/repo.ts';
import {
  DAY_PRESETS,
  DAY_TOGGLE,
  DAYS_DONE,
  DAYS_PRESET,
  dayPickerKeyboard,
  lineKeyboard,
  mainMenu,
  REMOVE_DAYS,
  savedKeyboard,
  toggleDay,
  WIZARD_CALLBACK_PREFIX,
} from './menu.ts';

export const STOP_QUERY_SCENE = 'stop-query';
export const SUBSCRIBE_SCENE = 'subscribe';

export interface SubscribeState {
  stopId?: string;
  stopName?: string;
  suggestedLines?: string[];
  line?: string;
  days?: DayCode[];
  /**
   * Si se está cambiando un aviso existente: solo se piden días y horas.
   * - `replace`: el horario nuevo sustituye al de ahora.
   * - `add`: los días indicados pasan a tener las horas nuevas (o se quitan)
   *   y el resto se queda como estaba.
   */
  editing?: { id: number; summary: string; mode: 'replace' | 'add' };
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
  if (ctx.callbackQuery) {
    await staleButton(ctx);
    return null;
  }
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
    // Los botones del propio asistente son respuestas.
    const data = callbackData(ctx);
    if (data?.startsWith(WIZARD_CALLBACK_PREFIX)) return next();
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

/** Datos del botón pulsado, si la actualización es un botón. */
function callbackData(ctx: BotContext): string | null {
  return ctx.callbackQuery && 'data' in ctx.callbackQuery
    ? ctx.callbackQuery.data
    : null;
}

/** Un botón de un paso que ya ha pasado: se contesta sin hacer nada. */
async function staleButton(ctx: BotContext) {
  await ctx.answerCbQuery('Ese paso ya ha terminado');
}

/**
 * Quita los botones del mensaje de una pregunta ya contestada y deja escrita
 * la respuesta, para que el chat se entienda al releerlo.
 */
async function closeQuestion(ctx: BotContext, answer: string) {
  const message = ctx.callbackQuery?.message;
  const original = message && 'text' in message ? message.text : '';
  const question = original.split('\n')[0] ?? '';
  await ctx
    .editMessageText(
      `${escapeHtml(question)}\n👉 <b>${escapeHtml(answer)}</b>`,
      {
        parse_mode: 'HTML',
      },
    )
    .catch(() => undefined);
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
      'Puedes salir en cualquier momento con /cancelar o con cualquier botón del menú.',
    mainMenu(),
  );
}

async function askLine(ctx: BotContext) {
  const {
    stopId = '',
    stopName = '',
    suggestedLines = [],
  } = subscribeState(ctx);
  const header = `🚏 Parada <b>${escapeHtml(stopId)}</b> · ${escapeHtml(stopName)}\n\n`;
  const lines =
    suggestedLines.length > 0 ? suggestedLines : LINES.map((l) => l.id);
  const hint =
    suggestedLines.length > 0
      ? 'Toca una o escribe su código.'
      : 'No sé qué líneas paran aquí: toca una o escribe su código.';
  await ctx.reply(`${header}¿Qué línea quieres vigilar? ${hint}`, {
    parse_mode: 'HTML',
    reply_markup: lineKeyboard(lines),
  });
}

async function askDays(ctx: BotContext) {
  const state = subscribeState(ctx);
  const mode = state.editing?.mode;
  const writeAll =
    'También puedes escribirlo todo de una vez, una línea por grupo de días:\n';
  const text =
    mode === 'add'
      ? '📅 ¿Qué días quieres añadir o cambiar? Los que no marques se quedan como están.\n\n' +
        'Toca un atajo, o marca los días y toca Listo.\n\n' +
        `${writeAll}S 10:00-12:00\nD quitar`
      : '📅 ¿Qué días? Toca un atajo, o marca los días y toca Listo.' +
        (mode === 'replace' ? ' Están marcados los que tiene ahora.' : '') +
        '\n\nSi quieres horas distintas según el día, al guardar el aviso ' +
        'te saldrá un botón ➕ para añadirlas. ' +
        `${writeAll}L-V 07:30-08:30, 14:00-15:00\nS 10:00-12:00`;
  await ctx.reply(text, { reply_markup: dayPickerKeyboard(state.days ?? []) });
}

async function askTimeSlots(ctx: BotContext, deps: BotDeps) {
  const thresholds = [...deps.config.thresholds].reverse().join(', ');
  const adding = subscribeState(ctx).editing?.mode === 'add';
  const text =
    '🕒 ¿En qué franjas horarias? Escríbelas. Te avisaré de los autobuses que ' +
    `lleguen dentro de ellas, ${thresholds} minutos antes.\n\n` +
    'Ejemplo: 07:30-08:30, o varias separadas por comas: 07:30-08:30, 14:00-15:00';
  if (adding) {
    await ctx.reply(`${text}\n\nO deja de avisar esos días:`, {
      reply_markup: {
        inline_keyboard: [
          [{ text: '🚫 Quitar estos días', callback_data: REMOVE_DAYS }],
        ],
      },
    });
  } else {
    await ctx.reply(text);
  }
}

/** Días elegidos: cierra el selector y pregunta las horas. */
async function finishDays(ctx: BotContext, deps: BotDeps, days: DayCode[]) {
  subscribeState(ctx).days = days;
  await ctx.answerCbQuery();
  await closeQuestion(ctx, formatDays(days));
  await askTimeSlots(ctx, deps);
  return ctx.wizard.next();
}

/**
 * Aplica los cambios de horario y guarda el aviso: crea uno nuevo o cambia el
 * que se está editando. Devuelve false si hay que repetir la pregunta.
 */
async function saveSchedule(
  ctx: BotContext,
  deps: BotDeps,
  entries: readonly ScheduleEntry[],
): Promise<boolean> {
  const state = subscribeState(ctx);
  const { stopId, stopName, line, editing } = state;
  if (!ctx.from || !ctx.chat || !stopId || !line) {
    await ctx.reply(
      'Se ha perdido el progreso. Empieza de nuevo con ➕ Nuevo aviso.',
      mainMenu(),
    );
    await ctx.scene.leave();
    return true;
  }

  let current: Subscription | null = null;
  if (editing) {
    current = deps.repo.getSubscription(editing.id);
    if (!current || current.userId !== ctx.from.id) {
      await ctx.reply(
        'Ese aviso ya no existe. Puedes crear otro con ➕ Nuevo aviso.',
        mainMenu(),
      );
      await ctx.scene.leave();
      return true;
    }
  }
  const base = editing?.mode === 'add' && current ? current.schedule : {};
  const schedule = applySchedule(base, entries);
  if (scheduleDays(schedule).length === 0) {
    await ctx.reply(
      'Así el aviso no tendría ningún día. Indica otros días u horas, o ' +
        'bórralo con 🗑️ en 🔔 Mis avisos.',
    );
    return false;
  }

  let subscription: Subscription | null;
  try {
    subscription = editing
      ? deps.repo.updateSchedule(editing.id, ctx.from.id, ctx.chat.id, schedule)
      : deps.repo.createSubscription({
          userId: ctx.from.id,
          chatId: ctx.chat.id,
          stopId,
          line,
          schedule,
        });
  } catch (error) {
    deps.logger.error('No se pudo guardar la suscripción', { error });
    await ctx.reply(
      'No he podido guardar el aviso. Inténtalo de nuevo o usa /cancelar.',
    );
    return false;
  }
  if (!subscription) {
    await ctx.reply('Ese aviso ya no existe.', mainMenu());
    await ctx.scene.leave();
    return true;
  }

  const today = localTime(new Date(), deps.config.timeZone).date;
  const summary =
    `✅ Aviso ${editing ? 'actualizado' : 'creado'}:\n\n` +
    `${formatSubscription(subscription, stopName ?? null, today)}\n\n` +
    'Puedes verlo, cambiarlo o borrarlo en 🔔 Mis avisos.';
  await ctx.reply(summary, {
    parse_mode: 'HTML',
    reply_markup: savedKeyboard(subscription.id),
  });
  await ctx.scene.leave();
  return true;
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
          { parse_mode: 'HTML', ...mainMenu() },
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

    // 2. Línea (botón o texto).
    async (ctx) => {
      const data = callbackData(ctx);
      let text;
      if (data !== null) {
        text = /^wiz:line:([A-Z0-9]{1,4})$/.exec(data)?.[1];
        if (!text) return staleButton(ctx);
        await ctx.answerCbQuery();
      } else {
        text = await readAnswer(ctx);
        if (text === null) return;
      }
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
      if (data !== null) await closeQuestion(ctx, `Línea ${line}`);

      const notes: string[] = [];
      if (suggested.length > 0 && !suggested.includes(line)) {
        notes.push(
          `Ojo: no tengo constancia de que la línea ${line} pare aquí. Si no pasa, no recibirás avisos.`,
        );
      }
      const existing =
        ctx.from && state.stopId
          ? deps.repo.countSubscriptions(ctx.from.id, state.stopId, line)
          : 0;
      if (existing > 0) {
        notes.push(
          `Ya tienes ${existing === 1 ? 'un aviso' : `${existing} avisos`} para esta línea y parada. ` +
            'Este será otro aparte; si coinciden en horario, solo te avisaré una vez de cada autobús. ' +
            'Si prefieres cambiar el que tienes, usa /cancelar y después 🔔 Mis avisos.',
        );
      }
      if (notes.length > 0) await ctx.reply(notes.join('\n\n'));
      state.days = [];
      await askDays(ctx);
      return ctx.wizard.next();
    },

    // 3. Días: botones, lista escrita o el horario completo de una vez.
    async (ctx) => {
      const state = subscribeState(ctx);
      const data = callbackData(ctx);
      if (data !== null) {
        const toggle = DAY_TOGGLE.exec(data)?.[1];
        if (toggle && (DAY_CODES as readonly string[]).includes(toggle)) {
          state.days = toggleDay(state.days ?? [], toggle as DayCode);
          await ctx.answerCbQuery();
          await ctx
            .editMessageReplyMarkup(dayPickerKeyboard(state.days))
            .catch(() => undefined);
          return;
        }
        const preset = DAYS_PRESET.exec(data)?.[1];
        if (preset) {
          return finishDays(ctx, deps, [...(DAY_PRESETS[preset] ?? [])]);
        }
        if (data === DAYS_DONE) {
          if (!state.days?.length) {
            await ctx.answerCbQuery('Marca al menos un día');
            return;
          }
          return finishDays(ctx, deps, state.days);
        }
        return staleButton(ctx);
      }

      const text = await readAnswer(ctx);
      if (text === null) return;
      if (looksLikeSchedule(text)) {
        let entries;
        try {
          entries = parseSchedule(text);
        } catch (error) {
          await ctx.reply(describeError(error));
          return;
        }
        await saveSchedule(ctx, deps, entries);
        return;
      }
      try {
        state.days = parseDays(text);
      } catch (error) {
        await ctx.reply(describeError(error));
        return;
      }
      await askTimeSlots(ctx, deps);
      return ctx.wizard.next();
    },

    // 4. Franjas horarias (o quitar esos días) y guardado.
    async (ctx) => {
      const { days } = subscribeState(ctx);
      const data = callbackData(ctx);
      let slots;
      if (data !== null) {
        if (data !== REMOVE_DAYS) return staleButton(ctx);
        await ctx.answerCbQuery();
        slots = null;
      } else {
        const text = await readAnswer(ctx);
        if (text === null) return;
        if (isRemoval(text)) {
          slots = null;
        } else {
          try {
            slots = parseTimeSlots(text);
          } catch (error) {
            await ctx.reply(describeError(error));
            return;
          }
        }
      }
      if (!days?.length) {
        await ctx.reply(
          'Se ha perdido el progreso. Empieza de nuevo con ➕ Nuevo aviso.',
          mainMenu(),
        );
        return ctx.scene.leave();
      }
      if (await saveSchedule(ctx, deps, [{ days, slots }])) {
        if (data !== null) await closeQuestion(ctx, 'Quitar estos días');
      }
    },
  );
  scene.use(sceneGuard(deps));
  return scene;
}
