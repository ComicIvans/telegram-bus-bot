/**
 * Decisiones de aviso, sin E/S, para poder probarlas con tests.
 */
import {
  addDays,
  DAY_CODES,
  epochMinute,
  localTime,
  parseMinutes,
  type DayCode,
} from '../time.ts';
import type { WeekSchedule } from '../validation.ts';
import type { Arrival } from '../transit/parser.ts';

/** Margen para reconocer el mismo autobús aunque su estimación oscile. */
export const ARRIVAL_TOLERANCE_MIN = 3;

/**
 * Umbral que corresponde a un autobús que llega en `minutes`: el menor umbral
 * que sea >= minutes. Con umbrales [5, 10, 15], 14 min -> 15, 9 min -> 10,
 * 3 min -> 5 y 20 min -> null. Así un autobús que se ve por primera vez a
 * 9 minutos recibe solo el aviso de 10, no el de 15 a la vez.
 */
export function pickThreshold(
  minutes: number,
  thresholds: readonly number[],
): number | null {
  if (!Number.isFinite(minutes) || minutes < 0) return null;
  for (const t of [...thresholds].sort((a, b) => a - b)) {
    if (minutes <= t) return t;
  }
  return null;
}

/**
 * Día de servicio (YYYY-MM-DD) al que pertenece este instante según el
 * horario, o null si no cae en ninguna franja. En una franja que cruza la
 * medianoche ("23:00-01:00" el viernes) el tramo de después de las 00:00
 * pertenece al día en que empezó (el viernes, aunque ya sea sábado), y se
 * rige por las franjas del viernes, no por las del sábado.
 */
export function serviceDate(
  schedule: WeekSchedule,
  instant: Date,
  timeZone: string,
): string | null {
  const local = localTime(instant, timeZone);
  for (const slot of schedule[local.day] ?? []) {
    const from = parseMinutes(slot.from);
    const to = parseMinutes(slot.to);
    const inside =
      from <= to
        ? local.minutes >= from && local.minutes <= to
        : local.minutes >= from;
    if (inside) return local.date;
  }
  for (const slot of schedule[previousDay(local.day)] ?? []) {
    const from = parseMinutes(slot.from);
    const to = parseMinutes(slot.to);
    if (from > to && local.minutes <= to) return addDays(local.date, -1);
  }
  return null;
}

/** ¿Cae este instante (en hora local) dentro de los días y franjas? */
export function inSchedule(
  schedule: WeekSchedule,
  instant: Date,
  timeZone: string,
): boolean {
  return serviceDate(schedule, instant, timeZone) !== null;
}

function previousDay(day: DayCode): DayCode {
  const index = DAY_CODES.indexOf(day);
  return DAY_CODES[(index + DAY_CODES.length - 1) % DAY_CODES.length] ?? day;
}

/**
 * ¿Hay que vigilar la parada ahora? Sí si algún autobús que llegue en los
 * próximos `lookaheadMin` minutos podría caer dentro de una franja. Así el
 * aviso de 15 minutos llega también para el primer autobús de la franja.
 */
export function isWatchWindow(
  schedule: WeekSchedule,
  now: Date,
  timeZone: string,
  lookaheadMin: number,
): boolean {
  for (let offset = 0; offset <= lookaheadMin; offset++) {
    if (
      inSchedule(schedule, new Date(now.getTime() + offset * 60_000), timeZone)
    ) {
      return true;
    }
  }
  return false;
}

/** ¿Está pausada en el día `date` (YYYY-MM-DD)? */
export function isPaused(pausedUntil: string | null, date: string): boolean {
  return pausedUntil !== null && date <= pausedUntil;
}

/** Autobús del que ya se avisó, con el menor umbral avisado. */
export interface TrackedBus {
  id: number;
  arrivalEpochMin: number;
  threshold: number;
}

/** Un autobús de la línea que interesa a la suscripción. */
export interface Candidate {
  /** Umbral que le toca, o null si aún está lejos (solo se le sigue). */
  threshold: number | null;
  minutes: number;
  /** Minuto absoluto estimado de llegada: identifica al autobús. */
  arrivalEpochMin: number;
  /** Hora de llegada "HH:MM" para el mensaje. */
  arrivalLabel: string;
  route: string;
  /** Suscripción en cuyo horario cae: a ella se apunta el aviso. */
  subscriptionId: number;
  /**
   * Día de servicio en que llega (ver serviceDate): el de la franja, que en
   * las franjas que cruzan la medianoche puede ser el día anterior.
   */
  serviceDate: string;
}

/** Lo que hace falta de una suscripción para planificar sus avisos. */
export interface PlanSubscription {
  id: number;
  line: string;
  schedule: WeekSchedule;
  pausedUntil?: string | null;
}

/**
 * Autobuses de la línea que llegan dentro del horario de alguna de las
 * suscripciones (y sin pausa ese día de servicio). Todas deben ser de la misma
 * línea, parada y destinatario: cada autobús aparece una sola vez, asignado a
 * la primera suscripción (por id) en cuyo horario cae. Incluye los que aún
 * están algo por encima del mayor umbral, para no perderles la pista si su
 * estimación oscila.
 */
export function planNotifications(
  subscriptions: readonly PlanSubscription[],
  arrivals: readonly Arrival[],
  now: Date,
  timeZone: string,
  thresholds: readonly number[],
): Candidate[] {
  const subs = [...subscriptions].sort((a, b) => a.id - b.id);
  const line = subs[0]?.line;
  const horizon = Math.max(...thresholds) + ARRIVAL_TOLERANCE_MIN;
  const candidates: Candidate[] = [];
  for (const arrival of arrivals) {
    if (arrival.line !== line || arrival.minutes === null) continue;
    if (arrival.minutes > horizon) continue;
    const arrivalInstant = new Date(now.getTime() + arrival.minutes * 60_000);
    for (const sub of subs) {
      const date = serviceDate(sub.schedule, arrivalInstant, timeZone);
      if (date === null) continue;
      if (isPaused(sub.pausedUntil ?? null, date)) continue;
      const local = localTime(arrivalInstant, timeZone);
      candidates.push({
        threshold: pickThreshold(arrival.minutes, thresholds),
        minutes: arrival.minutes,
        arrivalEpochMin: epochMinute(now) + arrival.minutes,
        arrivalLabel: arrival.arrivalTime ?? local.hhmm,
        route: arrival.route,
        subscriptionId: sub.id,
        serviceDate: date,
      });
      break;
    }
  }
  return candidates.sort((a, b) => a.arrivalEpochMin - b.arrivalEpochMin);
}

/**
 * Empareja cada llegada actual con un autobús ya avisado, respetando el orden
 * (los autobuses de una línea no se adelantan) y prefiriendo la menor
 * diferencia. Cada autobús avisado se empareja como mucho con una llegada.
 * Ambas listas deben venir ordenadas de menor a mayor. Devuelve, por cada
 * llegada, el índice del autobús emparejado o -1 si es un autobús nuevo.
 */
export function matchArrivals(
  arrivals: readonly number[],
  tracked: readonly number[],
  toleranceMin: number,
): number[] {
  const n = arrivals.length;
  const m = tracked.length;
  // Dejar una llegada sin pareja cuesta más que cualquier emparejamiento
  // válido, así que se empareja todo lo posible.
  const unmatched = toleranceMin + 1;
  // cost[i][j]: coste mínimo de emparejar arrivals[i..] con tracked[j..].
  const cost = Array.from({ length: n + 1 }, () =>
    new Array<number>(m + 1).fill(0),
  );
  const at = (i: number, j: number) => cost[i]?.[j] ?? 0;
  const gap = (i: number, j: number) =>
    Math.abs((arrivals[i] ?? 0) - (tracked[j] ?? 0));
  for (let i = n - 1; i >= 0; i--) {
    const row = cost[i];
    if (!row) continue;
    row[m] = unmatched + at(i + 1, m);
    for (let j = m - 1; j >= 0; j--) {
      let best = Math.min(unmatched + at(i + 1, j), at(i, j + 1));
      if (gap(i, j) <= toleranceMin) {
        best = Math.min(best, gap(i, j) + at(i + 1, j + 1));
      }
      row[j] = best;
    }
  }

  const result: number[] = [];
  let i = 0;
  let j = 0;
  while (i < n) {
    if (
      j < m &&
      gap(i, j) <= toleranceMin &&
      at(i, j) === gap(i, j) + at(i + 1, j + 1)
    ) {
      result.push(j);
      i++;
      j++;
    } else if (j < m && at(i, j) === at(i, j + 1)) {
      j++;
    } else {
      result.push(-1);
      i++;
    }
  }
  return result;
}

export type Decision =
  /** Autobús nuevo que ya está dentro de un umbral: avisar y apuntarlo. */
  | { action: 'notify-new'; candidate: Candidate & { threshold: number } }
  /** Autobús conocido que ha bajado de umbral: avisar y actualizarlo. */
  | {
      action: 'notify';
      candidate: Candidate & { threshold: number };
      bus: TrackedBus;
    }
  /** Autobús conocido sin nada nuevo: solo actualizar su llegada estimada. */
  | { action: 'refresh'; candidate: Candidate; bus: TrackedBus };

/**
 * Decide qué hacer con cada autobús. A cada autobús se le avisa una vez por
 * umbral, y solo de umbrales menores que el último avisado: si su estimación
 * oscila (10 -> 11 min) no se repite el aviso, y si se queda parado en el
 * mismo minuto tampoco, porque su llegada apuntada se va actualizando.
 */
export function decideNotifications(
  candidates: readonly Candidate[],
  tracked: readonly TrackedBus[],
  toleranceMin = ARRIVAL_TOLERANCE_MIN,
): Decision[] {
  const sortedTracked = [...tracked].sort(
    (a, b) => a.arrivalEpochMin - b.arrivalEpochMin,
  );
  const matches = matchArrivals(
    candidates.map((c) => c.arrivalEpochMin),
    sortedTracked.map((b) => b.arrivalEpochMin),
    toleranceMin,
  );
  const decisions: Decision[] = [];
  candidates.forEach((candidate, index) => {
    const bus = sortedTracked[matches[index] ?? -1];
    const { threshold } = candidate;
    if (!bus) {
      if (threshold !== null) {
        decisions.push({
          action: 'notify-new',
          candidate: { ...candidate, threshold },
        });
      }
    } else if (threshold !== null && threshold < bus.threshold) {
      decisions.push({
        action: 'notify',
        candidate: { ...candidate, threshold },
        bus,
      });
    } else {
      decisions.push({ action: 'refresh', candidate, bus });
    }
  });
  return decisions;
}
