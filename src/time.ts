/**
 * Helpers de fecha y hora en una zona horaria concreta, basados en Intl.
 * No dependen de la zona horaria del servidor.
 */

export const DAY_CODES = ['L', 'M', 'X', 'J', 'V', 'S', 'D'] as const;
export type DayCode = (typeof DAY_CODES)[number];

export const DAY_NAMES: Record<DayCode, string> = {
  L: 'lunes',
  M: 'martes',
  X: 'miércoles',
  J: 'jueves',
  V: 'viernes',
  S: 'sábado',
  D: 'domingo',
};

const WEEKDAY_TO_CODE: Record<string, DayCode> = {
  Mon: 'L',
  Tue: 'M',
  Wed: 'X',
  Thu: 'J',
  Fri: 'V',
  Sat: 'S',
  Sun: 'D',
};

export interface LocalTime {
  /** Fecha local en formato YYYY-MM-DD */
  date: string;
  /** Día de la semana (L, M, X, J, V, S, D) */
  day: DayCode;
  /** Minutos desde la medianoche local (0-1439) */
  minutes: number;
  /** Hora local en formato HH:MM */
  hhmm: string;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function getFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
      hourCycle: 'h23',
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/** Descompone un instante en fecha, día y hora locales de `timeZone`. */
export function localTime(instant: Date, timeZone: string): LocalTime {
  const parts: Record<string, string> = {};
  for (const part of getFormatter(timeZone).formatToParts(instant)) {
    parts[part.type] = part.value;
  }
  const hour = Number(parts.hour) % 24;
  const minute = Number(parts.minute);
  const day = WEEKDAY_TO_CODE[parts.weekday ?? ''];
  if (day === undefined || Number.isNaN(hour) || Number.isNaN(minute)) {
    throw new Error(`No se pudo calcular la hora local en ${timeZone}`);
  }
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    day,
    minutes: hour * 60 + minute,
    hhmm: formatMinutes(hour * 60 + minute),
  };
}

/** Minutos desde medianoche -> "HH:MM". */
export function formatMinutes(totalMinutes: number): string {
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** "HH:MM" -> minutos desde medianoche. */
export function parseMinutes(hhmm: string): number {
  const match = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!match) throw new Error(`Hora inválida: ${hhmm}`);
  return Number(match[1]) * 60 + Number(match[2]);
}

/** Suma días a una fecha YYYY-MM-DD. */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** YYYY-MM-DD -> "DD/MM". */
export function formatShortDate(date: string): string {
  const [, month, day] = date.split('-');
  return `${day}/${month}`;
}

/** Minuto absoluto (minutos desde la época Unix). */
export function epochMinute(instant: Date): number {
  return Math.floor(instant.getTime() / 60_000);
}
