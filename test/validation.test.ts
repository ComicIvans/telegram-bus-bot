import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatDays,
  parseDays,
  parseLine,
  parsePauseDays,
  parseStopId,
  parseTimeSlots,
  ValidationError,
} from '../src/validation.ts';

describe('parseStopId', () => {
  it('acepta y normaliza números de parada', () => {
    assert.equal(parseStopId('1512'), '1512');
    assert.equal(parseStopId(' 0042 '), '42');
    assert.equal(parseStopId('/1512'), '1512');
  });

  it('rechaza valores no válidos', () => {
    for (const bad of ['', 'abc', '12a', '0', '000', '1234567', '-1']) {
      assert.throws(() => parseStopId(bad), ValidationError, bad);
    }
  });
});

describe('parseLine', () => {
  it('normaliza mayúsculas y espacios', () => {
    assert.equal(parseLine(' c30 '), 'C30');
    assert.equal(parseLine('n 1'), 'N1');
    assert.equal(parseLine('4'), '4');
  });

  it('rechaza textos que no son líneas', () => {
    assert.throws(() => parseLine('/parada'), ValidationError);
    assert.throws(() => parseLine('línea cuatro'), ValidationError);
  });
});

describe('parseDays', () => {
  it('acepta listas con distintos separadores', () => {
    assert.deepEqual(parseDays('L,M,X'), ['L', 'M', 'X']);
    assert.deepEqual(parseDays('l m x'), ['L', 'M', 'X']);
    assert.deepEqual(parseDays('L, M,'), ['L', 'M']);
  });

  it('acepta rangos y atajos', () => {
    assert.deepEqual(parseDays('L-V'), ['L', 'M', 'X', 'J', 'V']);
    assert.deepEqual(parseDays('l – v'), ['L', 'M', 'X', 'J', 'V']);
    assert.deepEqual(parseDays('todos'), ['L', 'M', 'X', 'J', 'V', 'S', 'D']);
    assert.deepEqual(parseDays('finde'), ['S', 'D']);
  });

  it('quita duplicados y ordena', () => {
    assert.deepEqual(parseDays('l,l,l'), ['L']);
    assert.deepEqual(parseDays('D,L'), ['L', 'D']);
  });

  it('rechaza días o rangos inválidos', () => {
    for (const bad of ['', '   ', 'Z', 'lunes', 'V-L']) {
      assert.throws(() => parseDays(bad), ValidationError, bad);
    }
  });
});

describe('formatDays', () => {
  it('compacta rangos', () => {
    assert.equal(formatDays(['L', 'M', 'X', 'J', 'V']), 'L-V');
    assert.equal(formatDays(['S', 'D']), 'S,D');
    assert.equal(formatDays(['L', 'X', 'V']), 'L,X,V');
    assert.equal(formatDays(['L', 'M', 'X', 'V']), 'L-X,V');
    assert.equal(
      formatDays(['L', 'M', 'X', 'J', 'V', 'S', 'D']),
      'todos los días',
    );
  });
});

describe('parseTimeSlots', () => {
  it('acepta formatos habituales y normaliza a HH:MM', () => {
    assert.deepEqual(parseTimeSlots('07:30-09:00'), [
      { from: '07:30', to: '09:00' },
    ]);
    assert.deepEqual(parseTimeSlots('9:00 - 10:00'), [
      { from: '09:00', to: '10:00' },
    ]);
    assert.deepEqual(parseTimeSlots('06:30–09:00'), [
      { from: '06:30', to: '09:00' },
    ]);
    assert.deepEqual(parseTimeSlots('7h30-8'), [
      { from: '07:30', to: '08:00' },
    ]);
  });

  it('acepta varias franjas y las ordena', () => {
    assert.deepEqual(parseTimeSlots('16:30-18:00, 06:30-09:00'), [
      { from: '06:30', to: '09:00' },
      { from: '16:30', to: '18:00' },
    ]);
  });

  it('acepta franjas nocturnas que cruzan la medianoche', () => {
    assert.deepEqual(parseTimeSlots('23:00-01:30'), [
      { from: '23:00', to: '01:30' },
    ]);
  });

  it('rechaza horas imposibles y franjas al revés', () => {
    for (const bad of [
      '25:99-26:00',
      '09:00-08:00',
      '14:00-13:00',
      '10:00-10:00',
      '10:00',
      'mañana',
      '',
    ]) {
      assert.throws(() => parseTimeSlots(bad), ValidationError, bad);
    }
  });
});

describe('parsePauseDays', () => {
  it('por defecto pausa solo hoy', () => {
    assert.equal(parsePauseDays(''), 1);
    assert.equal(parsePauseDays(' 3 '), 3);
  });

  it('rechaza valores fuera de rango', () => {
    for (const bad of ['0', '31', 'dos', '-1']) {
      assert.throws(() => parsePauseDays(bad), ValidationError, bad);
    }
  });
});
