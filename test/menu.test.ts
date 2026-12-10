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
  toggleDay,
} from '../src/bot/menu.ts';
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
