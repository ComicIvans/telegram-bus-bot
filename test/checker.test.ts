import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createNotificationChecker,
  type CheckerDeps,
} from '../src/notifications/checker.ts';
import type { TransitClient } from '../src/transit/client.ts';
import type { Arrival, StopPage } from '../src/transit/parser.ts';
import type { Sender, SendResult } from '../src/notifications/sender.ts';
import type { InlineKeyboardMarkup } from 'telegraf/types';
import {
  CANCEL_TEMPORARY_CALLBACK,
  MUTE_CALLBACK,
} from '../src/notifications/keyboard.ts';
import { temporaryWindow } from '../src/bot/temporary.ts';
import type { WeekSchedule } from '../src/validation.ts';
import { memoryRepo, silentLogger, TZ } from './helpers.ts';

/** Lunes 2026-12-07 a la hora de Madrid indicada. */
const madrid = (hhmm: string) => new Date(`2026-12-07T${hhmm}:00+01:00`);

function bus(line: string, minutes: number): Arrival {
  return {
    line,
    route: 'CHANA - ZAIDÍN',
    minutes,
    minutesText: `${minutes}`,
    arrivalTime: null,
  };
}

function setup() {
  const { repo } = memoryRepo();
  const pages = new Map<string, StopPage | Error>();
  const requested: string[] = [];
  const transit: TransitClient = {
    getStop(id) {
      requested.push(id);
      const page = pages.get(id);
      if (page instanceof Error) return Promise.reject(page);
      return Promise.resolve(page ?? { kind: 'not-found' });
    },
    searchStops: () => Promise.reject(new Error('no usado')),
    getLine: () => Promise.reject(new Error('no usado')),
  };
  const sent: {
    chatId: number;
    text: string;
    keyboard?: InlineKeyboardMarkup;
  }[] = [];
  let sendResult: SendResult = 'sent';
  const sender: Sender = {
    send(chatId, text, options) {
      if (sendResult === 'sent') {
        sent.push({ chatId, text, keyboard: options?.keyboard });
      }
      return Promise.resolve(sendResult);
    },
  };
  const deps: CheckerDeps = {
    repo,
    transit,
    sender,
    logger: silentLogger,
    timeZone: TZ,
    thresholds: [5, 10, 15],
    ownerChatIds: [1],
  };
  const checker = createNotificationChecker(deps);
  const run = (hhmm: string) => checker.run(madrid(hhmm));
  const weekdays = (from = '07:30', to = '08:30'): WeekSchedule =>
    Object.fromEntries(
      (['L', 'M', 'X', 'J', 'V'] as const).map((d) => [d, [{ from, to }]]),
    );
  const subscribe = (
    stopId: string,
    line: string,
    userId = 10,
    schedule = weekdays(),
  ) =>
    repo.createSubscription({
      userId,
      chatId: userId,
      stopId,
      line,
      schedule,
    });
  const stop = (id: string, arrivals: Arrival[]) =>
    pages.set(id, { kind: 'stop', name: `Parada ${id}`, arrivals });
  return {
    repo,
    deps,
    checker,
    run,
    sent,
    requested,
    subscribe,
    weekdays,
    stop,
    pages,
    sendResult: (result: SendResult) => {
      sendResult = result;
    },
  };
}

describe('createNotificationChecker', () => {
  it('avisa una vez por umbral y por autobús, también del segundo autobús', async () => {
    const t = setup();
    t.subscribe('1512', '4');

    t.stop('1512', [bus('4', 14), bus('4', 22)]);
    await t.run('07:30');
    assert.equal(t.sent.length, 1);
    assert.match(t.sent[0]?.text ?? '', /14 min/);

    // Un minuto después, el mismo autobús (13 min) no se repite.
    t.stop('1512', [bus('4', 13), bus('4', 21)]);
    await t.run('07:31');
    assert.equal(t.sent.length, 1);

    // Baja a 9: aviso de 10. Y el segundo autobús llega a 14: su aviso de 15.
    t.stop('1512', [bus('4', 9), bus('4', 14)]);
    await t.run('07:35');
    assert.equal(t.sent.length, 3);

    // Un autobús posterior de la misma franja también avisa: el historial de
    // avisos ya no bloquea el resto del día.
    t.stop('1512', [bus('4', 14)]);
    await t.run('08:00');
    assert.equal(t.sent.length, 4);
  });

  it('si la estimación salta sin pasar por 15 exacto, avisa igualmente', async () => {
    const t = setup();
    t.subscribe('1512', '4');
    t.stop('1512', [bus('4', 17)]);
    await t.run('07:30');
    t.stop('1512', [bus('4', 12)]);
    await t.run('07:31');
    assert.equal(t.sent.length, 1);
  });

  it('consulta cada parada una sola vez aunque haya varias suscripciones', async () => {
    const t = setup();
    t.subscribe('1512', '4');
    t.subscribe('1512', 'C30');
    t.subscribe('1512', '4', 20);
    t.stop('1512', [bus('4', 10), bus('C30', 5)]);
    await t.run('07:40');
    assert.deepEqual(t.requested, ['1512']);
    assert.equal(t.sent.length, 3);
  });

  it('no consulta nada fuera de horario ni con la suscripción en pausa', async () => {
    const t = setup();
    t.subscribe('1512', '4');
    t.stop('1512', [bus('4', 10)]);
    await t.run('12:00');
    t.repo.setPausedUntil(10, '2026-12-07');
    await t.run('07:40');
    assert.deepEqual(t.requested, []);
    assert.equal(t.sent.length, 0);
  });

  it('si Telegram falla, no lo marca como enviado y lo reintenta', async () => {
    const t = setup();
    t.subscribe('1512', '4');
    t.stop('1512', [bus('4', 10)]);
    t.sendResult('retry');
    await t.run('07:40');
    assert.equal(t.sent.length, 0);
    t.sendResult('sent');
    t.stop('1512', [bus('4', 9)]);
    await t.run('07:41');
    assert.equal(t.sent.length, 1);
  });

  it('un fallo en una parada no impide avisar de las demás', async () => {
    const t = setup();
    t.subscribe('1', '4');
    t.subscribe('1512', '4');
    t.pages.set('1', new Error('timeout'));
    t.stop('1512', [bus('4', 10)]);
    await t.run('07:40');
    assert.equal(t.sent.length, 1);
  });

  it('avisa una sola vez al día si la web lleva varios fallos seguidos', async () => {
    const t = setup();
    t.subscribe('1512', '4');
    t.pages.set('1512', new Error('timeout'));
    for (let i = 0; i < 7; i++) {
      await t.run(`07:4${i}`);
    }
    const alerts = t.sent.filter((m) => m.text.includes('No consigo'));
    assert.deepEqual(
      alerts.map((m) => m.chatId),
      [1, 10],
    );
  });
});

describe('createNotificationChecker: un aviso por autobús', () => {
  it('no repite el aviso si la estimación oscila hacia arriba (10 -> 11)', async () => {
    const t = setup();
    t.subscribe('1512', '4');
    t.stop('1512', [bus('4', 10)]);
    await t.run('07:40');
    t.stop('1512', [bus('4', 11)]);
    await t.run('07:41');
    assert.equal(t.sent.length, 1);
  });

  it('no repite el aviso si el autobús se queda parado varios minutos', async () => {
    const t = setup();
    t.subscribe('1512', '4');
    for (let i = 0; i < 6; i++) {
      t.stop('1512', [bus('4', 14)]);
      await t.run(`07:4${i}`);
    }
    assert.equal(t.sent.length, 1);
  });

  it('avisa de dos autobuses seguidos aunque lleguen con 2 minutos de diferencia', async () => {
    const t = setup();
    t.subscribe('1512', '4');
    t.stop('1512', [bus('4', 3), bus('4', 5)]);
    await t.run('07:40');
    assert.equal(t.sent.length, 2);
    // Un minuto después siguen siendo los mismos dos autobuses.
    t.stop('1512', [bus('4', 2), bus('4', 4)]);
    await t.run('07:41');
    assert.equal(t.sent.length, 2);
  });

  it('si Telegram rechaza el aviso (chat bloqueado), no lo reintenta', async () => {
    const t = setup();
    t.subscribe('1512', '4');
    t.sendResult('rejected');
    t.stop('1512', [bus('4', 10)]);
    await t.run('07:40');
    t.sendResult('sent');
    t.stop('1512', [bus('4', 9)]);
    await t.run('07:41');
    assert.equal(t.sent.length, 0);
  });
});

describe('createNotificationChecker: caídas de la web', () => {
  const alerts = (t: ReturnType<typeof setup>) =>
    t.sent.filter((m) => m.text.includes('No consigo'));

  it('avisa cuando la web vuelve a responder', async () => {
    const t = setup();
    t.subscribe('1512', '4');
    t.pages.set('1512', new Error('timeout'));
    for (let i = 0; i < 5; i++) await t.run(`07:4${i}`);
    assert.equal(alerts(t).length, 2);
    t.stop('1512', []);
    await t.run('07:45');
    const recovered = t.sent.filter((m) => m.text.includes('Vuelvo a poder'));
    assert.deepEqual(
      recovered.map((m) => m.chatId),
      [1, 10],
    );
  });

  it('no avisa si en esta pasada no se ha consultado nada', async () => {
    const t = setup();
    t.subscribe('1512', '4');
    t.pages.set('1512', new Error('timeout'));
    for (let i = 0; i < 4; i++) await t.run(`08:2${i}`);
    // Fuera de la franja ya no se consulta: no se sabe si sigue caída.
    await t.run('09:00');
    await t.run('23:59');
    assert.equal(alerts(t).length, 0);
  });

  it('si el aviso no llega a nadie, espera antes de reintentarlo', async () => {
    const t = setup();
    t.subscribe('1512', '4');
    t.pages.set('1512', new Error('timeout'));
    t.sendResult('retry');
    for (let i = 0; i < 10; i++) await t.run(`07:4${i}`);
    t.sendResult('sent');
    await t.run('07:50');
    assert.equal(alerts(t).length, 0);
    await t.run('08:15');
    assert.equal(alerts(t).length, 2);
  });
});

describe('createNotificationChecker: botón «No avisar más hoy»', () => {
  it('cada aviso lleva el botón con su suscripción y el día del autobús', async () => {
    const t = setup();
    const sub = t.subscribe('1512', '4');
    t.stop('1512', [bus('4', 10)]);
    await t.run('07:40');
    const data = t.sent[0]?.keyboard?.inline_keyboard[0]?.[0];
    assert.ok(data && 'callback_data' in data);
    const match = MUTE_CALLBACK.exec(data.callback_data);
    assert.deepEqual(match?.slice(1), [String(sub.id), '2026', '12', '07']);
  });

  it('el aviso silenciado no vuelve a sonar ese día, y sí al siguiente', async () => {
    const t = setup();
    const sub = t.subscribe('1512', '4');
    t.repo.pauseSubscription(sub.id, 10, '2026-12-07');
    t.stop('1512', [bus('4', 10)]);
    await t.run('07:40');
    assert.equal(t.sent.length, 0);
    await t.checker.run(new Date('2026-12-08T07:40:00+01:00'));
    assert.equal(t.sent.length, 1);
  });

  it('los avisos de caída de la web no llevan botón', async () => {
    const t = setup();
    t.subscribe('1512', '4');
    t.pages.set('1512', new Error('timeout'));
    for (let i = 0; i < 5; i++) await t.run(`07:4${i}`);
    assert.ok(t.sent.length > 0);
    assert.ok(t.sent.every((m) => m.keyboard === undefined));
  });
});

describe('createNotificationChecker: varias suscripciones a la misma línea', () => {
  it('si los horarios coinciden, avisa una sola vez de cada autobús', async () => {
    const t = setup();
    t.subscribe('1512', '4');
    t.subscribe('1512', '4', 10, t.weekdays('07:00', '09:00'));
    t.stop('1512', [bus('4', 14)]);
    await t.run('07:30');
    assert.equal(t.sent.length, 1);
    t.stop('1512', [bus('4', 9)]);
    await t.run('07:35');
    assert.equal(t.sent.length, 2);
    t.stop('1512', [bus('4', 8)]);
    await t.run('07:36');
    assert.equal(t.sent.length, 2);
  });

  it('no repite un autobús ya avisado al entrar en el horario de otra suscripción', async () => {
    const t = setup();
    // La primera cubre hasta las 07:45 y la segunda desde las 07:44: el
    // autobús de las 07:44 lo avisa la primera y la segunda no lo repite.
    t.subscribe('1512', '4', 10, t.weekdays('07:00', '07:45'));
    const late = t.subscribe('1512', '4', 10, t.weekdays('07:44', '09:00'));
    t.stop('1512', [bus('4', 14)]);
    await t.run('07:30');
    assert.equal(t.sent.length, 1);
    // La estimación se retrasa: ahora llega a las 07:46, solo en la segunda.
    t.stop('1512', [bus('4', 11)]);
    await t.run('07:35');
    assert.equal(t.sent.length, 1);
    t.stop('1512', [bus('4', 9)]);
    await t.run('07:37');
    assert.equal(t.sent.length, 2);
    const data = t.sent[1]?.keyboard?.inline_keyboard[0]?.[0];
    assert.ok(data && 'callback_data' in data);
    assert.equal(MUTE_CALLBACK.exec(data.callback_data)?.[1], String(late.id));
  });

  it('las de otros usuarios avisan por su cuenta', async () => {
    const t = setup();
    t.subscribe('1512', '4');
    t.subscribe('1512', '4', 20);
    t.stop('1512', [bus('4', 14)]);
    await t.run('07:30');
    assert.deepEqual(t.sent.map((m) => m.chatId).sort(), [10, 20]);
  });

  it('«No avisar más hoy» silencia todas las de esa línea en esa parada', async () => {
    const t = setup();
    const sub = t.subscribe('1512', '4');
    t.subscribe('1512', '4', 10, t.weekdays('07:00', '09:00'));
    t.repo.pauseSubscription(sub.id, 10, '2026-12-07');
    t.stop('1512', [bus('4', 10)]);
    await t.run('07:40');
    assert.equal(t.sent.length, 0);
  });

  it('cada día usa sus propias franjas', async () => {
    const t = setup();
    t.subscribe('1512', '4', 10, {
      L: [{ from: '07:30', to: '08:30' }],
      M: [{ from: '17:00', to: '18:00' }],
    });
    t.stop('1512', [bus('4', 10)]);
    await t.run('07:40');
    assert.equal(t.sent.length, 1);
    // Martes por la mañana: nada; por la tarde, sí.
    await t.checker.run(new Date('2026-12-08T07:40:00+01:00'));
    assert.equal(t.sent.length, 1);
    await t.checker.run(new Date('2026-12-08T17:20:00+01:00'));
    assert.equal(t.sent.length, 2);
  });
});

describe('avisos temporales', () => {
  /** Aviso temporal creado a la hora de Madrid indicada del lunes. */
  function temporary(
    t: ReturnType<typeof setup>,
    hhmm: string,
    minutes: number,
    line = '4',
  ) {
    const window = temporaryWindow(madrid(hhmm), minutes, TZ);
    return t.repo.createTemporarySubscription({
      userId: 10,
      chatId: 10,
      stopId: '1512',
      line,
      schedule: window.schedule,
      expiresAt: window.expiresAt,
    });
  }

  it('avisa de los autobuses que llegan dentro del rato y trae el botón de cancelar', async () => {
    const t = setup();
    const sub = temporary(t, '18:00', 30);
    t.stop('1512', [bus('4', 14), bus('4', 40)]);
    await t.run('18:00');
    assert.equal(t.sent.length, 1);
    assert.match(t.sent[0]?.text ?? '', /14 min/);
    const button = t.sent[0]?.keyboard?.inline_keyboard[0]?.[0];
    assert.ok(button && 'callback_data' in button);
    assert.equal(
      CANCEL_TEMPORARY_CALLBACK.exec(button.callback_data)?.[1],
      String(sub.id),
    );

    // El que llega a las 18:40 queda fuera del rato (hasta las 18:30).
    t.stop('1512', [bus('4', 10)]);
    await t.run('18:30');
    assert.equal(t.sent.length, 1);
  });

  it('caduca solo y no vuelve a avisar la semana siguiente', async () => {
    const t = setup();
    temporary(t, '18:00', 30);
    t.stop('1512', [bus('4', 10)]);
    await t.run('18:32');
    assert.equal(t.repo.listUserSubscriptions(10, 0).length, 0);

    t.requested.length = 0;
    await t.checker.run(new Date('2026-12-14T18:05:00+01:00'));
    assert.equal(t.sent.length, 0);
    assert.deepEqual(t.requested, []);
  });

  it('no le afectan las pausas', async () => {
    const t = setup();
    t.repo.setPausedUntil(10, '2026-12-10');
    temporary(t, '18:00', 30);
    t.repo.setPausedUntil(10, '2026-12-10');
    t.stop('1512', [bus('4', 10)]);
    await t.run('18:00');
    assert.equal(t.sent.length, 1);
  });

  it('no repite un autobús ya avisado por un aviso fijo de la misma línea', async () => {
    const t = setup();
    t.subscribe('1512', '4', 10, t.weekdays('17:00', '19:00'));
    t.stop('1512', [bus('4', 9)]);
    await t.run('18:00');
    assert.equal(t.sent.length, 1);
    temporary(t, '18:01', 30);
    t.stop('1512', [bus('4', 8)]);
    await t.run('18:01');
    assert.equal(t.sent.length, 1);
  });
});

describe('«No avisar más hoy» con un aviso temporal a la vez', () => {
  it('silenciar el fijo y cancelar el temporal deja de avisar de esa línea', async () => {
    const t = setup();
    const fixed = t.subscribe('1512', '4', 10, t.weekdays('17:00', '19:00'));
    const window = temporaryWindow(madrid('18:00'), 30, TZ);
    t.repo.createTemporarySubscription({
      userId: 10,
      chatId: 10,
      stopId: '1512',
      line: '4',
      schedule: window.schedule,
      expiresAt: window.expiresAt,
    });
    t.stop('1512', [bus('4', 10)]);
    await t.run('18:00');
    assert.equal(t.sent.length, 1);

    // Lo que hace el botón (muteSubscription).
    assert.ok(t.repo.pauseSubscription(fixed.id, 10, '2026-12-07'));
    assert.equal(t.repo.cancelTemporaryFor(fixed), 1);
    t.stop('1512', [bus('4', 14)]);
    await t.run('18:11');
    assert.equal(t.sent.length, 1);
  });
});
