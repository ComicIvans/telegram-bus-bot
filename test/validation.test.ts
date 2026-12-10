import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  applySchedule,
  formatDays,
  formatSchedule,
  isRemoval,
  looksLikeSchedule,
  parseDays,
  parseSchedule,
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

describe('horario por días', () => {
  const morning = [{ from: '07:30', to: '08:30' }];
  const evening = [{ from: '17:00', to: '18:00' }];

  it('interpreta un horario escrito de una vez', () => {
    assert.deepEqual(
      parseSchedule('L-V 07:30-08:30, 14:00-15:00\nS 10:00-12:00'),
      [
        {
          days: ['L', 'M', 'X', 'J', 'V'],
          slots: [
            { from: '07:30', to: '08:30' },
            { from: '14:00', to: '15:00' },
          ],
        },
        { days: ['S'], slots: [{ from: '10:00', to: '12:00' }] },
      ],
    );
    // Punto y coma entre grupos; un trozo sin días amplía el anterior.
    assert.deepEqual(parseSchedule('S,D 10-12; 18:00-19:00; L quitar'), [
      {
        days: ['S', 'D'],
        slots: [
          { from: '10:00', to: '12:00' },
          { from: '18:00', to: '19:00' },
        ],
      },
      { days: ['L'], slots: null },
    ]);
    assert.deepEqual(parseSchedule('todos 7:30-8:30'), [
      {
        days: ['L', 'M', 'X', 'J', 'V', 'S', 'D'],
        slots: morning,
      },
    ]);
  });

  it('rechaza horarios incompletos', () => {
    for (const bad of ['L-V', '07:30-08:30', 'L-V 25:00-26:00', 'Z 8-9', '']) {
      assert.throws(() => parseSchedule(bad), ValidationError, bad);
    }
  });

  it('distingue un horario completo de una lista de días', () => {
    assert.equal(looksLikeSchedule('L-V'), false);
    assert.equal(looksLikeSchedule('todos'), false);
    assert.equal(looksLikeSchedule('S,D 10-12'), true);
    assert.equal(looksLikeSchedule('D quitar'), true);
    assert.equal(isRemoval(' Quitar '), true);
    assert.equal(isRemoval('ninguna'), true);
    assert.equal(isRemoval('08:00-09:00'), false);
  });

  it('cambia solo los días indicados y quita los que se piden', () => {
    const base = applySchedule({}, [
      { days: ['L', 'M', 'X', 'J', 'V'], slots: morning },
    ]);
    const changed = applySchedule(base, [
      { days: ['M'], slots: evening },
      { days: ['V'], slots: null },
    ]);
    assert.deepEqual(changed, {
      L: morning,
      M: evening,
      X: morning,
      J: morning,
    });
    // No toca el horario de partida.
    assert.deepEqual(Object.keys(base), ['L', 'M', 'X', 'J', 'V']);
  });

  it('muestra juntos los días con las mismas franjas', () => {
    assert.deepEqual(
      formatSchedule({
        L: morning,
        M: morning,
        X: evening,
        J: morning,
        V: morning,
        S: [...morning, ...evening],
      }),
      [
        '📅 L,M,J,V · 🕒 07:30-08:30',
        '📅 X · 🕒 17:00-18:00',
        '📅 S · 🕒 07:30-08:30, 17:00-18:00',
      ],
    );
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
