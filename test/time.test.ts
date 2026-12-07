import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays,
  formatMinutes,
  formatShortDate,
  localTime,
  parseMinutes,
} from '../src/time.ts';
import { TZ } from './helpers.ts';

describe('localTime', () => {
  it('usa la hora de Madrid en invierno (UTC+1), no la del servidor', () => {
    // 2026-12-07 es lunes.
    const t = localTime(new Date('2026-12-07T06:30:00Z'), TZ);
    assert.deepEqual(t, {
      date: '2026-12-07',
      day: 'L',
      minutes: 7 * 60 + 30,
      hhmm: '07:30',
    });
  });

  it('usa la hora de verano (UTC+2)', () => {
    const t = localTime(new Date('2026-07-01T06:30:00Z'), TZ);
    assert.equal(t.hhmm, '08:30');
    assert.equal(t.day, 'X');
  });

  it('cambia de día a la medianoche de Madrid, no a la de UTC', () => {
    const t = localTime(new Date('2026-12-07T23:30:00Z'), TZ);
    assert.equal(t.date, '2026-12-08');
    assert.equal(t.day, 'M');
    assert.equal(t.hhmm, '00:30');
  });

  it('las 00:xx salen como 00, no como 24', () => {
    assert.equal(localTime(new Date('2026-12-06T23:05:00Z'), TZ).hhmm, '00:05');
  });
});

describe('utilidades de fecha', () => {
  it('formatMinutes y parseMinutes son inversas', () => {
    assert.equal(formatMinutes(0), '00:00');
    assert.equal(formatMinutes(23 * 60 + 59), '23:59');
    assert.equal(parseMinutes('07:05'), 425);
    assert.throws(() => parseMinutes('7:05'));
  });

  it('addDays cruza meses y años', () => {
    assert.equal(addDays('2026-12-31', 1), '2027-01-01');
    assert.equal(addDays('2026-03-01', -1), '2026-02-28');
    assert.equal(addDays('2026-12-07', 0), '2026-12-07');
  });

  it('formatShortDate', () => {
    assert.equal(formatShortDate('2026-12-07'), '07/12');
  });
});
