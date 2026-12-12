/**
 * Formato de mensajes (HTML de Telegram).
 */
import type { Arrival, LinePage, StopRef } from './transit/parser.ts';
import { compareLines, findLine, type LineInfo } from './transit/lines.ts';
import type { Subscription } from './db/repo.ts';
import { formatSchedule } from './validation.ts';
import { formatShortDate } from './time.ts';

/** Límite de Telegram: 4096 caracteres; se deja margen. */
export const MAX_MESSAGE_LENGTH = 4000;

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Parte un texto largo en mensajes, cortando siempre entre líneas. */
export function splitMessage(
  text: string,
  maxLength = MAX_MESSAGE_LENGTH,
): string[] {
  const chunks: string[] = [];
  let current = '';
  for (const line of text.split('\n')) {
    const candidate = current ? `${current}\n${line}` : line;
    if (candidate.length > maxLength && current) {
      chunks.push(current);
      current = line;
    } else {
      current = candidate;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

function formatWait(arrival: Arrival): string {
  if (arrival.minutes === null) return escapeHtml(arrival.minutesText || '?');
  if (arrival.minutes <= 1) return 'llegando';
  return `${arrival.minutes} min`;
}

export function formatStop(
  stopId: string | null,
  name: string,
  arrivals: readonly Arrival[],
  updatedAt: string,
): string {
  const header = stopId
    ? `🚏 <b>Parada ${escapeHtml(stopId)}</b> · ${escapeHtml(name)}`
    : `🚏 <b>${escapeHtml(name)}</b>`;
  if (arrivals.length === 0) {
    return `${header}\n\nAhora mismo no hay próximas salidas.\n\n<i>Actualizado a las ${updatedAt}</i>`;
  }

  const byLine = new Map<string, Arrival[]>();
  for (const arrival of arrivals) {
    const list = byLine.get(arrival.line) ?? [];
    list.push(arrival);
    byLine.set(arrival.line, list);
  }

  const blocks = [...byLine.entries()]
    .sort(([a], [b]) => compareLines(a, b))
    .map(([line, list]) => {
      const route = list[0]?.route ?? '';
      const times = list
        .map((a) =>
          a.arrivalTime ? `${formatWait(a)} (${a.arrivalTime})` : formatWait(a),
        )
        .join(' · ');
      // Enlace a las paradas de la línea (/linea_c30).
      const link = /^[A-Z0-9]{1,4}$/.test(line)
        ? ` · /linea_${line.toLowerCase()}`
        : '';
      return `🚌 <b>${escapeHtml(line)}</b> ${escapeHtml(route)}${link}\n      ${times}`;
    });

  return `${header}\n\n${blocks.join('\n\n')}\n\n<i>Actualizado a las ${updatedAt}</i>`;
}

/** Lista de paradas con su comando para consultarlas (/1512). */
export function formatStopList(
  title: string,
  stops: readonly StopRef[],
): string {
  const lines = stops.map((s) => `/${s.id} · ${escapeHtml(s.name)}`);
  return `${title}\n\n${lines.join('\n')}`;
}

export function formatLineCatalog(lines: readonly LineInfo[]): string {
  const rows = lines.map(
    (l) => `/linea_${l.id.toLowerCase()} · ${escapeHtml(l.name)}`,
  );
  return `🗺️ <b>Líneas</b>\n\nToca una para ver sus paradas.\n\n${rows.join('\n')}`;
}

export function formatLine(lineId: string, page: LinePage): string {
  const info = findLine(lineId);
  const title = `🚌 <b>Línea ${escapeHtml(lineId)}</b>${info ? ` · ${escapeHtml(info.name)}` : ''}`;
  const parts: string[] = [title];
  let lastTitle = '';
  for (const section of page.sections) {
    if (section.title && section.title !== lastTitle) {
      parts.push(`\n<b>${escapeHtml(section.title)}</b>`);
      lastTitle = section.title;
    }
    for (const stop of section.stops) {
      const transfers = stop.transfers.length
        ? ` <i>(${stop.transfers.map(escapeHtml).join(', ')})</i>`
        : '';
      parts.push(`/${stop.id} · ${escapeHtml(stop.name)}${transfers}`);
    }
  }
  parts.push('\nToca un número para ver sus próximos autobuses.');
  return parts.join('\n');
}

export function formatSubscription(
  sub: Subscription,
  stopName: string | null,
  today: string,
): string {
  const stop = stopName
    ? `${escapeHtml(sub.stopId)} · ${escapeHtml(stopName)}`
    : escapeHtml(sub.stopId);
  if (sub.expiresAt !== null) {
    // Su horario es una sola franja, la de los minutos que vigila.
    const until = Object.values(sub.schedule)[0]?.[0]?.to ?? '?';
    return (
      `<b>#${sub.id}</b> · Línea <b>${escapeHtml(sub.line)}</b> en la parada ${stop}\n` +
      `   ⏱️ Temporal: autobuses que lleguen hasta las ${until}`
    );
  }
  const paused =
    sub.pausedUntil && sub.pausedUntil >= today
      ? `\n   ⏸️ En pausa hasta el ${formatShortDate(sub.pausedUntil)} (incluido)`
      : '';
  return (
    `<b>#${sub.id}</b> · Línea <b>${escapeHtml(sub.line)}</b> en la parada ${stop}\n` +
    formatSchedule(sub.schedule)
      .map((line) => `   ${line}`)
      .join('\n') +
    paused
  );
}

export function formatNotification(input: {
  line: string;
  stopId: string;
  stopName: string | null;
  minutes: number;
  arrivalLabel: string;
  route: string;
}): string {
  const when =
    input.minutes <= 1
      ? 'está llegando'
      : `llega en <b>${input.minutes} min</b>`;
  const stop = input.stopName
    ? `${escapeHtml(input.stopName)} (${escapeHtml(input.stopId)})`
    : `la parada ${escapeHtml(input.stopId)}`;
  const route = input.route ? ` ${escapeHtml(input.route)}` : '';
  return `⏰ El <b>${escapeHtml(input.line)}</b>${route} ${when} a ${stop} · ${escapeHtml(input.arrivalLabel)}`;
}
