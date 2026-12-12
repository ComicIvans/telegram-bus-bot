/**
 * Botones del bot: el menú fijo de abajo y los teclados de los asistentes.
 * Las funciones que construyen teclados no tocan Telegram, para poder
 * probarlas.
 */
import { Markup } from 'telegraf';
import type { InlineKeyboardMarkup } from 'telegraf/types';
import { DAY_CODES, type DayCode } from '../time.ts';

/** Textos de los botones del menú fijo. */
export const MENU = {
  stop: '🚏 Parada',
  favorites: '⭐ Mis paradas',
  subscriptions: '🔔 Mis avisos',
  subscribe: '➕ Nuevo aviso',
  lines: '🗺️ Líneas',
  pause: '⏸️ Pausar',
} as const;

export type MenuAction = keyof typeof MENU;

/**
 * Qué botón del menú es este texto, o null. Tolera que falte el selector de
 * variante de los emojis (U+FE0F), que algunos clientes quitan.
 */
export function menuAction(text: string): MenuAction | null {
  const clean = (s: string) => s.replaceAll('\uFE0F', '').trim();
  const target = clean(text);
  for (const [action, label] of Object.entries(MENU)) {
    if (clean(label) === target) return action as MenuAction;
  }
  return null;
}

/** Menú fijo debajo del cuadro de texto, siempre visible. */
export function mainMenu() {
  return Markup.keyboard([
    [MENU.stop, MENU.favorites],
    [MENU.subscriptions, MENU.subscribe],
    [MENU.lines, MENU.pause],
  ])
    .resize()
    .persistent()
    .placeholder('Número o nombre de una parada');
}

// --- Asistente de avisos ----------------------------------------------------

/** Los botones de los asistentes empiezan por «wiz:». */
export const WIZARD_CALLBACK_PREFIX = 'wiz:';

export const lineCallback = (line: string) => `wiz:line:${line}`;
export const DAY_TOGGLE = /^wiz:day:([LMXJVSD])$/;
export const DAYS_PRESET = /^wiz:days:(weekdays|weekend|all)$/;
export const DAYS_DONE = 'wiz:days:ok';
export const REMOVE_DAYS = 'wiz:remove';

export const DAY_PRESETS: Record<string, readonly DayCode[]> = {
  weekdays: ['L', 'M', 'X', 'J', 'V'],
  weekend: ['S', 'D'],
  all: DAY_CODES,
};

/** Botones con las líneas, de cuatro en cuatro. */
export function lineKeyboard(lines: readonly string[]): InlineKeyboardMarkup {
  const rows: { text: string; callback_data: string }[][] = [];
  for (let i = 0; i < lines.length; i += 4) {
    rows.push(
      lines
        .slice(i, i + 4)
        .map((line) => ({ text: line, callback_data: lineCallback(line) })),
    );
  }
  return { inline_keyboard: rows };
}

/**
 * Selector de días: los siete días se marcan y desmarcan, los atajos eligen
 * esos días y siguen, y «Listo» sigue con los marcados.
 */
export function dayPickerKeyboard(
  selected: readonly DayCode[],
): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      DAY_CODES.map((day) => ({
        text: selected.includes(day) ? `✅${day}` : day,
        callback_data: `wiz:day:${day}`,
      })),
      [
        { text: 'L-V', callback_data: 'wiz:days:weekdays' },
        { text: 'Finde', callback_data: 'wiz:days:weekend' },
        { text: 'Todos', callback_data: 'wiz:days:all' },
      ],
      [{ text: 'Listo ➡️', callback_data: DAYS_DONE }],
    ],
  };
}

/** Marca o desmarca un día; devuelve los días en orden. */
export function toggleDay(
  selected: readonly DayCode[],
  day: DayCode,
): DayCode[] {
  const set = new Set(selected);
  if (set.has(day)) set.delete(day);
  else set.add(day);
  return DAY_CODES.filter((d) => set.has(d));
}

// --- Botones al guardar un aviso y para pausar ------------------------------

/** Callback del botón que añade días con otras horas a un aviso. */
export const addDaysCallback = (id: number) => `sub:add:${id}`;
export const SUBSCRIPTION_DONE = 'sub:done';

export function savedKeyboard(subscriptionId: number): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        {
          text: '➕ Otros días con otras horas',
          callback_data: addDaysCallback(subscriptionId),
        },
      ],
      [{ text: '✅ Así está bien', callback_data: SUBSCRIPTION_DONE }],
    ],
  };
}

/** pause:<días> pausa N días (1 = solo hoy); pause:resume reanuda. */
export const PAUSE_CALLBACK = /^pause:(\d{1,2}|resume)$/;

export function pauseKeyboard(anyPaused: boolean): InlineKeyboardMarkup {
  const rows = [
    [
      { text: 'Hoy', callback_data: 'pause:1' },
      { text: '3 días', callback_data: 'pause:3' },
      { text: '1 semana', callback_data: 'pause:7' },
    ],
  ];
  if (anyPaused) {
    rows.push([{ text: '▶️ Reanudar todos', callback_data: 'pause:resume' }]);
  }
  return { inline_keyboard: rows };
}

// --- Avisos temporales («⏱️ Avisar ahora» de una parada) --------------------

/** tmp:pick:<parada> -> elegir la línea que vigilar. */
export const TEMPORARY_START = /^tmp:pick:(\d{1,6})$/;
/** tmp:line:<parada>:<línea> -> elegir durante cuánto tiempo. */
export const TEMPORARY_LINE = /^tmp:line:(\d{1,6}):([A-Z0-9]{1,4})$/;
/** tmp:new:<parada>:<línea>:<minutos> -> crear el aviso. */
export const TEMPORARY_CREATE = /^tmp:new:(\d{1,6}):([A-Z0-9]{1,4}):(\d{1,3})$/;

/** Duraciones que se ofrecen, en minutos. */
export const TEMPORARY_DURATIONS = [15, 30, 60, 120] as const;

export const temporaryStartCallback = (stopId: string) => `tmp:pick:${stopId}`;

/** Líneas de la parada, de cuatro en cuatro. */
export function temporaryLineKeyboard(
  stopId: string,
  lines: readonly string[],
): InlineKeyboardMarkup {
  const rows: { text: string; callback_data: string }[][] = [];
  for (let i = 0; i < lines.length; i += 4) {
    rows.push(
      lines.slice(i, i + 4).map((line) => ({
        text: line,
        callback_data: `tmp:line:${stopId}:${line}`,
      })),
    );
  }
  return { inline_keyboard: rows };
}

function durationLabel(minutes: number): string {
  return minutes % 60 === 0 ? `${minutes / 60} h` : `${minutes} min`;
}

export function temporaryDurationKeyboard(
  stopId: string,
  line: string,
): InlineKeyboardMarkup {
  return {
    inline_keyboard: [
      TEMPORARY_DURATIONS.map((minutes) => ({
        text: durationLabel(minutes),
        callback_data: `tmp:new:${stopId}:${line}:${minutes}`,
      })),
    ],
  };
}
