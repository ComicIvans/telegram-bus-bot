import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  decideNotifications,
  inSchedule,
  isPaused,
  isWatchWindow,
  matchArrivals,
  pickThreshold,
  planNotifications,
  serviceDate,
  type Candidate,
} from '../src/notifications/logic.ts';
import type { Arrival } from '../src/transit/parser.ts';
import type { DayCode } from '../src/time.ts';
import { TZ } from './helpers.ts';

const THRESHOLDS = [5, 10, 15];
const WEEKDAYS: DayCode[] = ['L', 'M', 'X', 'J', 'V'];
const schedule = {
  days: WEEKDAYS,
  timeSlots: [{ from: '07:30', to: '08:30' }],
};
/** Lunes 2026-12-07 a la hora de Madrid indicada (invierno, UTC+1). */
const madrid = (hhmm: string) => new Date(`2026-12-07T${hhmm}:00+01:00`);

function arrival(line: string, minutes: number | null): Arrival {
  return {
    line,
    route: 'RUTA',
    minutes,
    minutesText: String(minutes),
    arrivalTime: null,
  };
}

describe('pickThreshold', () => {
  it('elige el menor umbral que cubre los minutos', () => {
    assert.equal(pickThreshold(15, THRESHOLDS), 15);
    assert.equal(pickThreshold(14, THRESHOLDS), 15);
    assert.equal(pickThreshold(11, THRESHOLDS), 15);
    assert.equal(pickThreshold(10, THRESHOLDS), 10);
    assert.equal(pickThreshold(9, THRESHOLDS), 10);
    assert.equal(pickThreshold(3, THRESHOLDS), 5);
    assert.equal(pickThreshold(0, THRESHOLDS), 5);
  });

  it('no avisa de autobuses lejanos ni de valores raros', () => {
    assert.equal(pickThreshold(16, THRESHOLDS), null);
    assert.equal(pickThreshold(-1, THRESHOLDS), null);
    assert.equal(pickThreshold(Number.NaN, THRESHOLDS), null);
  });

  it('no depende del orden de los umbrales', () => {
    assert.equal(pickThreshold(9, [15, 10, 5]), 10);
  });
});

describe('inSchedule e isWatchWindow', () => {
  it('respeta días y franjas en hora de Madrid', () => {
    assert.equal(inSchedule(schedule, madrid('07:30'), TZ), true);
    assert.equal(inSchedule(schedule, madrid('08:30'), TZ), true);
    assert.equal(inSchedule(schedule, madrid('08:31'), TZ), false);
    // Sábado
    assert.equal(
      inSchedule(schedule, new Date('2026-12-12T07:45:00+01:00'), TZ),
      false,
    );
  });

  it('empieza a vigilar antes de la franja para dar el aviso de 15 min', () => {
    assert.equal(isWatchWindow(schedule, madrid('07:14'), TZ, 15), false);
    assert.equal(isWatchWindow(schedule, madrid('07:15'), TZ, 15), true);
    assert.equal(isWatchWindow(schedule, madrid('08:30'), TZ, 15), true);
    assert.equal(isWatchWindow(schedule, madrid('08:31'), TZ, 15), false);
  });
});

describe('isPaused', () => {
  it('incluye el último día de la pausa', () => {
    assert.equal(isPaused(null, '2026-12-07'), false);
    assert.equal(isPaused('2026-12-07', '2026-12-07'), true);
    assert.equal(isPaused('2026-12-07', '2026-12-08'), false);
  });
});

describe('planNotifications', () => {
  const sub = { ...schedule, line: '4' };

  it('avisa de cada autobús de su línea que llega dentro de la franja', () => {
    const plans = planNotifications(
      sub,
      [arrival('4', 14), arrival('4', 9), arrival('C30', 5), arrival('4', 40)],
      madrid('07:25'),
      TZ,
      THRESHOLDS,
    );
    assert.deepEqual(
      plans.map((p) => [p.threshold, p.minutes, p.arrivalLabel]),
      [
        [10, 9, '07:34'],
        [15, 14, '07:39'],
      ],
    );
  });

  it('incluye los que están algo por encima del mayor umbral, sin umbral', () => {
    const plans = planNotifications(
      sub,
      [arrival('4', 17), arrival('4', 19)],
      madrid('07:25'),
      TZ,
      THRESHOLDS,
    );
    assert.deepEqual(
      plans.map((p) => [p.threshold, p.minutes]),
      [[null, 17]],
    );
  });

  it('aplica la pausa según el día en que llega el autobús', () => {
    const night = {
      days: WEEKDAYS,
      timeSlots: [{ from: '00:00', to: '01:00' }],
      line: '4',
      pausedUntil: '2026-12-07',
    };
    // Domingo 23:50: el autobús llega el lunes 00:05, aún en pausa.
    const sunday = new Date('2026-12-06T23:50:00+01:00');
    assert.equal(
      planNotifications(night, [arrival('4', 15)], sunday, TZ, THRESHOLDS)
        .length,
      0,
    );
    // Lunes 23:50: llega el martes 00:05, ya sin pausa.
    const monday = new Date('2026-12-07T23:50:00+01:00');
    assert.equal(
      planNotifications(night, [arrival('4', 15)], monday, TZ, THRESHOLDS)
        .length,
      1,
    );
  });

  it('ignora autobuses que llegan fuera de la franja aunque ahora estemos dentro', () => {
    const plans = planNotifications(
      sub,
      [arrival('4', 5)],
      madrid('08:28'),
      TZ,
      THRESHOLDS,
    );
    assert.equal(plans.length, 0);
  });

  it('avisa del primer autobús de la franja aunque ahora estemos antes', () => {
    const plans = planNotifications(
      sub,
      [arrival('4', 15)],
      madrid('07:20'),
      TZ,
      THRESHOLDS,
    );
    assert.equal(plans.length, 1);
    assert.equal(plans[0]?.threshold, 15);
  });

  it('ignora minutos desconocidos', () => {
    assert.equal(
      planNotifications(
        sub,
        [arrival('4', null)],
        madrid('07:40'),
        TZ,
        THRESHOLDS,
      ).length,
      0,
    );
  });

  it('identifica el mismo autobús entre pasadas por su minuto de llegada', () => {
    const [first] = planNotifications(
      sub,
      [arrival('4', 14)],
      madrid('07:30'),
      TZ,
      THRESHOLDS,
    );
    const [second] = planNotifications(
      sub,
      [arrival('4', 13)],
      madrid('07:31'),
      TZ,
      THRESHOLDS,
    );
    assert.equal(first?.arrivalEpochMin, second?.arrivalEpochMin);
  });
});

describe('franjas que cruzan la medianoche', () => {
  const night = {
    days: ['V'] as DayCode[],
    timeSlots: [{ from: '23:00', to: '01:00' }],
  };

  it('el tramo de después de las 00:00 cuenta para el día en que empezó', () => {
    // Viernes 11 y sábado 12 de diciembre de 2026.
    const at = (iso: string) => inSchedule(night, new Date(iso), TZ);
    assert.equal(at('2026-12-11T23:30:00+01:00'), true);
    assert.equal(at('2026-12-12T00:30:00+01:00'), true);
    assert.equal(at('2026-12-12T23:30:00+01:00'), false);
    // La madrugada del viernes es la noche del jueves: no cuenta.
    assert.equal(at('2026-12-11T00:30:00+01:00'), false);
  });

  it('el día de servicio del tramo de después de las 00:00 es el anterior', () => {
    const day = (iso: string, s = night) => serviceDate(s, new Date(iso), TZ);
    assert.equal(day('2026-12-11T23:30:00+01:00'), '2026-12-11');
    assert.equal(day('2026-12-12T00:30:00+01:00'), '2026-12-11');
    assert.equal(day('2026-12-12T23:30:00+01:00'), null);
    // Si el sábado también tiene una franja a esa hora, cuenta el sábado.
    const both = {
      days: ['V', 'S'] as DayCode[],
      timeSlots: [
        { from: '23:00', to: '01:00' },
        { from: '00:00', to: '02:00' },
      ],
    };
    assert.equal(day('2026-12-12T00:30:00+01:00', both), '2026-12-12');
  });

  it('la pausa y el día del aviso usan el día de servicio', () => {
    // Viernes 11 a las 23:50: el autobús llega el sábado a las 00:05.
    const now = new Date('2026-12-11T23:50:00+01:00');
    const sub = { ...night, line: '4' };
    const [candidate] = planNotifications(
      sub,
      [arrival('4', 15)],
      now,
      TZ,
      THRESHOLDS,
    );
    assert.equal(candidate?.serviceDate, '2026-12-11');
    // Silenciado el viernes: tampoco avisa de los autobuses de después de
    // las 00:00 de esa franja.
    assert.deepEqual(
      planNotifications(
        { ...sub, pausedUntil: '2026-12-11' },
        [arrival('4', 15)],
        now,
        TZ,
        THRESHOLDS,
      ),
      [],
    );
  });
});

describe('matchArrivals', () => {
  it('empareja en orden y cada autobús apuntado con una sola llegada', () => {
    // Dos autobuses juntos: no se confunden aunque estén a 3 minutos.
    assert.deepEqual(matchArrivals([100, 103], [100, 103], 3), [0, 1]);
    // Aunque la estimación del primero se acerque al segundo.
    assert.deepEqual(matchArrivals([102, 103], [100, 103], 3), [0, 1]);
    // Un autobús nuevo detrás de uno conocido.
    assert.deepEqual(matchArrivals([100, 112], [101], 3), [0, -1]);
    // El autobús apuntado ya pasó: la llegada es nueva.
    assert.deepEqual(matchArrivals([120], [100], 3), [-1]);
    assert.deepEqual(matchArrivals([], [100], 3), []);
  });
});

describe('decideNotifications', () => {
  const candidate = (
    threshold: number | null,
    arrivalEpochMin: number,
  ): Candidate => ({
    threshold,
    minutes: 0,
    arrivalEpochMin,
    arrivalLabel: '07:40',
    route: 'RUTA',
    serviceDate: '2026-12-07',
  });
  const bus = (id: number, arrivalEpochMin: number, threshold: number) => ({
    id,
    arrivalEpochMin,
    threshold,
  });

  it('avisa de autobuses nuevos y solo de umbrales menores en los conocidos', () => {
    const decisions = decideNotifications(
      [candidate(5, 100), candidate(15, 110), candidate(15, 125)],
      [bus(1, 101, 10), bus(2, 110, 15)],
    );
    assert.deepEqual(
      decisions.map((d) => [d.action, 'bus' in d ? d.bus.id : null]),
      [
        ['notify', 1],
        ['refresh', 2],
        ['notify-new', null],
      ],
    );
  });

  it('no repite el aviso si la estimación sube de umbral (10 -> 11 min)', () => {
    const [decision] = decideNotifications(
      [candidate(15, 101)],
      [bus(1, 100, 10)],
    );
    assert.equal(decision?.action, 'refresh');
  });

  it('a un autobús lejano solo se le sigue, sin avisar', () => {
    assert.deepEqual(decideNotifications([candidate(null, 130)], []), []);
  });
});
