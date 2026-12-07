import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseLinePage,
  parseStopPage,
  ScrapeFormatError,
  SourceBlockedError,
  stripLinePrefix,
} from '../src/transit/parser.ts';
import { fixture } from './helpers.ts';

describe('parseStopPage', () => {
  it('lee el nombre y los próximos autobuses de una parada', () => {
    const page = parseStopPage(fixture('stop-1512.html'));
    assert.equal(page.kind, 'stop');
    if (page.kind !== 'stop') return;
    assert.equal(page.name, 'Gran Vía 4 - Catedral');
    assert.deepEqual(page.arrivals, [
      {
        line: '4',
        route: 'CHANA - ZAIDÍN',
        minutes: 1,
        minutesText: '1',
        arrivalTime: '11:48',
      },
      {
        line: '4',
        route: 'CHANA - ZAIDÍN',
        minutes: 9,
        minutesText: '9',
        arrivalTime: '11:56',
      },
      {
        line: '4',
        route: 'CHANA - ZAIDÍN',
        minutes: 22,
        minutesText: '22',
        arrivalTime: '12:09',
      },
    ]);
  });

  it('una búsqueda por nombre devuelve la lista de paradas', () => {
    const page = parseStopPage(fixture('search-catedral.html'));
    assert.equal(page.kind, 'search');
    if (page.kind !== 'search') return;
    assert.equal(page.results.length, 5);
    assert.deepEqual(page.results[1], {
      id: '1512',
      name: 'Gran Vía 4 - Catedral',
    });
  });

  it('detecta las paradas que no existen', () => {
    assert.deepEqual(parseStopPage(fixture('stop-not-found.html')), {
      kind: 'not-found',
    });
    assert.deepEqual(parseStopPage(fixture('stop-1.html')), {
      kind: 'not-found',
    });
  });

  it('distingue el reto anti-bots de un cambio de formato', () => {
    assert.throws(
      () => parseStopPage(fixture('blocked-incapsula.html')),
      SourceBlockedError,
    );
    assert.throws(
      () => parseStopPage('<html><body><p>Hola</p></body></html>'),
      ScrapeFormatError,
    );
  });

  it('una página normal con el script de Incapsula no se toma por bloqueo', () => {
    // stop-1512.html incluye ese script al final, como todas las páginas.
    assert.match(fixture('stop-1512.html'), /_Incapsula_Resource/);
    assert.equal(parseStopPage(fixture('stop-1512.html')).kind, 'stop');
  });

  it('una página con el marco de la web pero sin contenido es un cambio de formato, no un bloqueo', () => {
    const html = fixture('stop-1512.html')
      .replace('class="mainhead"', 'class="otra"')
      .replaceAll('class="tf"', 'class="otra"');
    assert.match(html, /_Incapsula_Resource/);
    assert.throws(() => parseStopPage(html), ScrapeFormatError);
  });

  it('marca como null los minutos no numéricos', () => {
    const html = fixture('stop-1512.html').replace(
      /<div class="tfcc" >1<\/div>/,
      '<div class="tfcc" >&gt;&gt;</div>',
    );
    const page = parseStopPage(html);
    assert.equal(page.kind, 'stop');
    if (page.kind !== 'stop') return;
    assert.equal(page.arrivals[0]?.minutes, null);
    assert.equal(page.arrivals[0]?.minutesText, '>>');
  });
});

describe('parseLinePage', () => {
  it('lee los tramos y paradas de una línea con sus transbordos', () => {
    const page = parseLinePage(fixture('line-C30.html'));
    assert.equal(page.sections.length, 5);
    assert.equal(
      page.sections[0]?.title,
      'L.C30 ALHAMBRA - CENTRO DESVIO OBRAS',
    );
    assert.deepEqual(page.sections[0]?.stops[0], {
      id: '1005',
      name: 'Alhambra - Generalife 2',
      transfers: ['C32'],
    });
    const total = page.sections.reduce((n, s) => n + s.stops.length, 0);
    assert.equal(total, 31);
  });

  it('funciona con líneas largas', () => {
    const page = parseLinePage(fixture('line-4.html'));
    assert.equal(page.sections.length, 8);
    assert.equal(
      page.sections.reduce((n, s) => n + s.stops.length, 0),
      77,
    );
  });

  it('una línea que la web no conoce no tiene paradas', () => {
    // La web devuelve su marco (menú, pie) sin tramos ni paradas.
    const html = fixture('line-C30.html')
      .replaceAll('class="tf"', 'class="otra"')
      .replaceAll('class="subhead"', 'class="otra"');
    assert.deepEqual(parseLinePage(html), { sections: [] });
  });

  it('detecta el reto anti-bots', () => {
    assert.throws(
      () => parseLinePage(fixture('blocked-incapsula.html')),
      SourceBlockedError,
    );
  });
});

describe('stripLinePrefix', () => {
  it('quita solo el número de línea seguido de espacio', () => {
    assert.equal(stripLinePrefix('4 CHANA - ZAIDÍN', '4'), 'CHANA - ZAIDÍN');
    assert.equal(stripLinePrefix('40 VIVIENDAS', '4'), '40 VIVIENDAS');
    assert.equal(stripLinePrefix('BUHO GRAN VIA', '121'), 'BUHO GRAN VIA');
    assert.equal(stripLinePrefix('c30 ALHAMBRA', 'C30'), 'ALHAMBRA');
  });
});
