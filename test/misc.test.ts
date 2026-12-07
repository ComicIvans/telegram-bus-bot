import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ConfigError, loadConfig } from '../src/config.ts';
import { isAllowed } from '../src/bot/middleware.ts';
import {
  escapeHtml,
  formatNotification,
  formatStop,
  splitMessage,
} from '../src/format.ts';
import { compareLines, LINES } from '../src/transit/lines.ts';

describe('loadConfig', () => {
  it('exige el token', () => {
    assert.throws(() => loadConfig({}), ConfigError);
  });

  it('lee la lista de usuarios autorizados y avisa si está vacía', () => {
    const config = loadConfig({
      TG_TOKEN: 't',
      ALLOWED_USER_IDS: '123, 456',
      ALLOWED_USERNAMES: '@Alguien',
    });
    assert.deepEqual([...config.allowedUserIds], [123, 456]);
    assert.deepEqual([...config.allowedUsernames], ['alguien']);
    assert.ok(loadConfig({ TG_TOKEN: 't' }).warnings.length > 0);
    assert.throws(
      () => loadConfig({ TG_TOKEN: 't', ALLOWED_USER_IDS: 'pepe' }),
      ConfigError,
    );
  });

  it('respeta la variable antigua URL pero recomienda renombrarla', () => {
    const config = loadConfig({
      TG_TOKEN: 't',
      ALLOWED_USER_IDS: '1',
      URL: 'https://example.test/paradas.php',
    });
    assert.equal(config.transit.stopUrl, 'https://example.test/paradas.php');
    assert.ok(config.warnings.some((w) => w.includes('TRANSIT_STOP_URL')));
  });

  it('ordena los umbrales y valida su rango', () => {
    assert.deepEqual(
      loadConfig({ TG_TOKEN: 't', NOTIFY_THRESHOLDS: '15,5,10' }).thresholds,
      [5, 10, 15],
    );
    assert.throws(
      () => loadConfig({ TG_TOKEN: 't', NOTIFY_THRESHOLDS: '0,90' }),
      ConfigError,
    );
  });
});

describe('isAllowed', () => {
  const allowlist = { userIds: new Set([1]), usernames: new Set(['alguien']) };
  it('autoriza por ID o por nombre de usuario sin distinguir mayúsculas', () => {
    assert.equal(isAllowed(allowlist, { id: 1 }), true);
    assert.equal(isAllowed(allowlist, { id: 2, username: 'Alguien' }), true);
    assert.equal(isAllowed(allowlist, { id: 2, username: 'otro' }), false);
    assert.equal(isAllowed(allowlist, undefined), false);
  });
});

describe('formato', () => {
  it('escapa HTML', () => {
    assert.equal(escapeHtml('<a & b>'), '&lt;a &amp; b&gt;');
  });

  it('parte los mensajes largos entre líneas', () => {
    const text = Array.from({ length: 100 }, (_, i) => `línea ${i}`).join('\n');
    const chunks = splitMessage(text, 100);
    assert.ok(chunks.every((c) => c.length <= 100));
    assert.equal(chunks.join('\n'), text);
  });

  it('agrupa los autobuses por línea', () => {
    const text = formatStop(
      '1512',
      'Catedral',
      [
        {
          line: 'C30',
          route: 'ALHAMBRA',
          minutes: 3,
          minutesText: '3',
          arrivalTime: '10:03',
        },
        {
          line: '4',
          route: 'CHANA',
          minutes: 1,
          minutesText: '1',
          arrivalTime: '10:01',
        },
        {
          line: '4',
          route: 'CHANA',
          minutes: 9,
          minutesText: '9',
          arrivalTime: '10:09',
        },
      ],
      '10:00',
    );
    assert.match(
      text,
      /<b>4<\/b> CHANA · \/linea_4\n\s+llegando \(10:01\) · 9 min \(10:09\)/,
    );
    assert.ok(text.indexOf('<b>4</b>') < text.indexOf('<b>C30</b>'));
  });

  it('el aviso dice cuántos minutos faltan de verdad', () => {
    const text = formatNotification({
      line: '4',
      stopId: '1512',
      stopName: 'Catedral',
      minutes: 9,
      arrivalLabel: '07:49',
      route: 'CHANA',
    });
    assert.match(text, /llega en <b>9 min<\/b>/);
  });
});

describe('catálogo de líneas', () => {
  it('ordena números antes que letras', () => {
    const ids = LINES.map((l) => l.id);
    assert.deepEqual([...ids].sort(compareLines), ids);
    assert.equal(new Set(ids).size, ids.length);
  });
});
