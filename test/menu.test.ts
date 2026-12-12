import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DAY_TOGGLE,
  DAYS_DONE,
  DAYS_PRESET,
  dayPickerKeyboard,
  lineKeyboard,
  MENU,
  menuAction,
  PAUSE_CALLBACK,
  pauseKeyboard,
  savedKeyboard,
  TEMPORARY_CREATE,
  TEMPORARY_DURATIONS,
  TEMPORARY_LINE,
  TEMPORARY_START,
  temporaryDurationKeyboard,
  temporaryLineKeyboard,
  temporaryStartCallback,
  toggleDay,
} from '../src/bot/menu.ts';
import { temporaryWindow } from '../src/bot/temporary.ts';
import { inSchedule } from '../src/notifications/logic.ts';
import { epochMinute } from '../src/time.ts';
import type { InlineKeyboardButton } from 'telegraf/types';

const texts = (rows: { text: string }[][]) =>
  rows.map((r) => r.map((b) => b.text));
const data = (rows: InlineKeyboardButton[][]) =>
  rows.flat().map((b) => ('callback_data' in b ? b.callback_data : ''));

describe('menú fijo', () => {
  it('reconoce cada botón, también sin el selector de variante del emoji', () => {
    for (const [action, label] of Object.entries(MENU)) {
      assert.equal(menuAction(label), action);
      assert.equal(menuAction(label.replaceAll('\uFE0F', '')), action);
    }
    assert.equal(menuAction('1512'), null);
    assert.equal(menuAction('Pausar'), null);
  });

  it('los botones caben en lo que admite Telegram (64 bytes por callback)', () => {
    const keyboards = [
      dayPickerKeyboard(['L']),
      lineKeyboard(['4', 'C30', 'N1', 'U3', 'SN5']),
      savedKeyboard(123456),
      pauseKeyboard(true),
    ];
    for (const keyboard of keyboards) {
      for (const value of data(keyboard.inline_keyboard)) {
        assert.ok(Buffer.byteLength(value) <= 64, value);
      }
    }
  });
});

describe('selector de días', () => {
  it('marca los días elegidos y sus botones se reconocen', () => {
    const { inline_keyboard: rows } = dayPickerKeyboard(['L', 'X']);
    assert.deepEqual(texts(rows)[0], ['✅L', 'M', '✅X', 'J', 'V', 'S', 'D']);
    const callbacks = data(rows);
    assert.equal(callbacks.filter((c) => DAY_TOGGLE.test(c)).length, 7);
    assert.equal(callbacks.filter((c) => DAYS_PRESET.test(c)).length, 3);
    assert.ok(callbacks.includes(DAYS_DONE));
  });

  it('marca y desmarca manteniendo el orden de la semana', () => {
    assert.deepEqual(toggleDay([], 'V'), ['V']);
    assert.deepEqual(toggleDay(['V'], 'L'), ['L', 'V']);
    assert.deepEqual(toggleDay(['L', 'V'], 'L'), ['V']);
  });
});

describe('otros teclados', () => {
  it('las líneas van de cuatro en cuatro', () => {
    const { inline_keyboard: rows } = lineKeyboard(['1', '2', '3', '4', '5']);
    assert.deepEqual(texts(rows), [['1', '2', '3', '4'], ['5']]);
  });

  it('la pausa ofrece reanudar solo si hay algo en pausa', () => {
    assert.equal(pauseKeyboard(false).inline_keyboard.length, 1);
    const rows = pauseKeyboard(true).inline_keyboard;
    assert.equal(rows.length, 2);
    for (const value of data(rows)) assert.match(value, PAUSE_CALLBACK);
  });
});

describe('avisos temporales', () => {
  it('los botones se reconocen y caben en 64 bytes', () => {
    const lines = data(
      temporaryLineKeyboard('123456', ['4', 'C30', 'SN5']).inline_keyboard,
    );
    for (const value of lines) assert.match(value, TEMPORARY_LINE);
    const durations = data(
      temporaryDurationKeyboard('123456', 'SN5').inline_keyboard,
    );
    assert.equal(durations.length, TEMPORARY_DURATIONS.length);
    for (const value of durations) assert.match(value, TEMPORARY_CREATE);
    assert.match(temporaryStartCallback('123456'), TEMPORARY_START);
    for (const value of [...lines, ...durations]) {
      assert.ok(Buffer.byteLength(value) <= 64, value);
    }
  });

  it('la franja va desde ahora y cruza la medianoche en el día en que empieza', () => {
    // Viernes 2026-12-11 a las 23:50 en Madrid.
    const now = new Date('2026-12-11T23:50:20+01:00');
    const window = temporaryWindow(now, 30, 'Europe/Madrid');
    assert.deepEqual(window.schedule, { V: [{ from: '23:50', to: '00:20' }] });
    assert.equal(window.until, '00:20');
    assert.equal(window.expiresAt, epochMinute(now) + 31);
    assert.ok(
      inSchedule(
        window.schedule,
        new Date('2026-12-12T00:20:00+01:00'),
        'Europe/Madrid',
      ),
    );
  });
});
