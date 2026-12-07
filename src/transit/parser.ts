import * as cheerio from 'cheerio';
import { normalizeLine } from '../validation.ts';

export interface Arrival {
  line: string;
  /** Trayecto de la línea tal y como lo muestra la web, sin el número. */
  route: string;
  /** Minutos que faltan; null si la web muestra algo no numérico. */
  minutes: number | null;
  /** Texto original de la columna "Mins". */
  minutesText: string;
  /** Hora de llegada "HH:MM" según la web, si la muestra. */
  arrivalTime: string | null;
}

export interface StopRef {
  id: string;
  name: string;
}

export type StopPage =
  | { kind: 'stop'; name: string; arrivals: Arrival[] }
  | { kind: 'search'; results: StopRef[] }
  | { kind: 'not-found' };

export interface LineStop extends StopRef {
  /** Otras líneas con transbordo en esta parada. */
  transfers: string[];
}

export interface LineSection {
  title: string;
  stops: LineStop[];
}

export interface LinePage {
  sections: LineSection[];
}

/** La web ha devuelto el reto anti-bots en lugar de la página. */
export class SourceBlockedError extends Error {
  override name = 'SourceBlockedError';
}

/** La página no tiene la estructura esperada: probablemente ha cambiado. */
export class ScrapeFormatError extends Error {
  override name = 'ScrapeFormatError';
}

const clean = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** La respuesta trae el marco normal de la web (menú y cuerpo). */
export function hasSiteFrame(html: string): boolean {
  return /class="(mainmenu|bd|buscarbg)"/.test(html);
}

/**
 * Error para una página sin la estructura esperada. Las páginas normales
 * también cargan un script de Incapsula, así que solo se considera un bloqueo
 * cuando además falta el marco de la web.
 */
function unexpectedPage(html: string): Error {
  return /_Incapsula_Resource|Incapsula incident/i.test(html) &&
    !hasSiteFrame(html)
    ? new SourceBlockedError(
        'La web de autobuses ha respondido con su protección anti-bots.',
      )
    : new ScrapeFormatError(
        'La respuesta de la web no tiene el formato esperado.',
      );
}

/** Quita el número de línea del principio del trayecto ("4 CHANA" -> "CHANA"). */
export function stripLinePrefix(route: string, line: string): string {
  const prefix = `${line} `;
  return route.toUpperCase().startsWith(prefix.toUpperCase())
    ? route.slice(prefix.length).trim()
    : route;
}

/**
 * Interpreta la respuesta del formulario de paradas. Según lo que se busque,
 * la web devuelve los próximos autobuses de una parada, una lista de paradas
 * cuyo nombre coincide, o el mensaje "Esta parada no existe".
 */
export function parseStopPage(html: string): StopPage {
  const $ = cheerio.load(html);

  if (/no existe/i.test($('.message').text())) {
    return { kind: 'not-found' };
  }

  const head = $('.mainhead').first();
  if (head.length > 0) {
    const name = clean(head.text());
    if (!name) {
      throw new ScrapeFormatError('La página de la parada no tiene nombre.');
    }
    const arrivals: Arrival[] = [];
    $('.tf .tfr').each((_, el) => {
      const row = $(el);
      const input = row.find('input[name="ln"]').first().val();
      const line = normalizeLine(
        (typeof input === 'string' && input) ||
          row.find('.form_white').first().text(),
      );
      if (!line) return;
      const cells = row.children('div.tfcc');
      const minutesText = clean(cells.eq(1).text());
      const arrivalText = clean(cells.eq(2).text());
      arrivals.push({
        line,
        route: stripLinePrefix(clean(row.children('div.tfccs').text()), line),
        minutes: /^\d{1,3}$/.test(minutesText) ? Number(minutesText) : null,
        minutesText,
        arrivalTime: /^\d{1,2}:\d{2}$/.test(arrivalText) ? arrivalText : null,
      });
    });
    return { kind: 'stop', name, arrivals };
  }

  const results: StopRef[] = [];
  $('.tf .tfr').each((_, el) => {
    const row = $(el);
    const id = row.find('input[name="parada"]').first().val();
    const name = clean(row.find('.tfcl').first().text());
    if (typeof id === 'string' && /^\d+$/.test(id.trim()) && name) {
      results.push({ id: id.trim(), name });
    }
  });
  if (results.length > 0) {
    return { kind: 'search', results };
  }

  throw unexpectedPage(html);
}

/**
 * Interpreta la página de paradas de una línea (uno o varios tramos). Una
 * línea que la web no conoce devuelve el marco de la página sin contenido:
 * se trata como una línea sin paradas.
 */
export function parseLinePage(html: string): LinePage {
  const $ = cheerio.load(html);
  const sections: LineSection[] = [];

  $('.tf').each((_, table) => {
    const title = clean($(table).prevAll('.subhead').first().text());
    const stops: LineStop[] = [];
    $(table)
      .find('.tfr')
      .each((_, el) => {
        const row = $(el);
        const id = row.find('input[name="parada"]').first().val();
        if (typeof id !== 'string' || !/^\d+$/.test(id.trim())) return;
        const nameCell = row.find('.tfcl').first().clone();
        const transfers = nameCell
          .find('input[name="ln"]')
          .map((_, input) => normalizeLine($(input).val()?.toString() ?? ''))
          .get()
          .filter(Boolean);
        nameCell.find('form').remove();
        stops.push({ id: id.trim(), name: clean(nameCell.text()), transfers });
      });
    if (stops.length > 0) sections.push({ title, stops });
  });

  if (sections.length === 0 && !hasSiteFrame(html)) {
    throw unexpectedPage(html);
  }
  return { sections };
}
