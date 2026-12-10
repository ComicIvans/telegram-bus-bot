import { DAY_CODES, formatMinutes, type DayCode } from './time.ts';

/** Error de entrada del usuario; su mensaje se le puede mostrar tal cual. */
export class ValidationError extends Error {
  override name = 'ValidationError';
}

/**
 * Valida y normaliza un número de parada ("0123" -> "123").
 * Acepta una barra inicial ("/1512") por comodidad.
 */
export function parseStopId(text: string): string {
  const raw = text.trim().replace(/^\//, '');
  if (!/^\d{1,6}$/.test(raw)) {
    throw new ValidationError(
      'El número de parada debe tener entre 1 y 6 cifras, por ejemplo 1512.',
    );
  }
  const id = String(Number(raw));
  if (id === '0') {
    throw new ValidationError('El número de parada no puede ser 0.');
  }
  return id;
}

/** Normaliza un identificador de línea: " c30 " -> "C30". */
export function normalizeLine(text: string): string {
  return text.trim().toUpperCase().replace(/\s+/g, '');
}

/** Valida un identificador de línea con formato razonable. */
export function parseLine(text: string): string {
  const line = normalizeLine(text);
  if (!/^[A-Z0-9]{1,4}$/.test(line)) {
    throw new ValidationError(
      'La línea debe ser un código corto como 4, C30 o N1.',
    );
  }
  return line;
}

const DAY_PRESETS: Record<string, readonly DayCode[]> = {
  TODOS: DAY_CODES,
  DIARIO: DAY_CODES,
  LABORABLES: ['L', 'M', 'X', 'J', 'V'],
  FINDE: ['S', 'D'],
};

function isDayCode(value: string): value is DayCode {
  return (DAY_CODES as readonly string[]).includes(value);
}

/**
 * Interpreta una lista de días: "L,M,X", "L M X", "L-V", "S,D", "todos",
 * "laborables" o "finde". Devuelve los días sin duplicados y en orden.
 */
export function parseDays(text: string): DayCode[] {
  const normalized = text
    .trim()
    .toUpperCase()
    .replace(/\s*[-–—]\s*/g, '-');
  const tokens = normalized.split(/[\s,;]+/).filter(Boolean);
  if (tokens.length === 0) {
    throw new ValidationError('Indica al menos un día, por ejemplo L-V.');
  }

  const selected = new Set<DayCode>();
  for (const token of tokens) {
    const preset = DAY_PRESETS[token];
    if (preset) {
      preset.forEach((d) => selected.add(d));
      continue;
    }
    const range = /^([A-Z])-([A-Z])$/.exec(token);
    if (range) {
      const [, start = '', end = ''] = range;
      if (!isDayCode(start) || !isDayCode(end)) {
        throw new ValidationError(`Rango de días no válido: ${token}`);
      }
      const from = DAY_CODES.indexOf(start);
      const to = DAY_CODES.indexOf(end);
      if (from > to) {
        throw new ValidationError(
          `El rango ${token} está al revés; la semana empieza en L.`,
        );
      }
      DAY_CODES.slice(from, to + 1).forEach((d) => selected.add(d));
      continue;
    }
    if (!isDayCode(token)) {
      throw new ValidationError(
        `"${token}" no es un día válido. Usa L, M, X, J, V, S, D o rangos como L-V.`,
      );
    }
    selected.add(token);
  }
  return DAY_CODES.filter((d) => selected.has(d));
}

/** Formatea días de forma compacta: [L,M,X,J,V] -> "L-V". */
export function formatDays(days: readonly DayCode[]): string {
  if (days.length === 7) return 'todos los días';
  const indexes = days.map((d) => DAY_CODES.indexOf(d)).sort((a, b) => a - b);
  const groups: string[] = [];
  let start = indexes[0];
  let prev = indexes[0];
  for (let i = 1; i <= indexes.length; i++) {
    const current = indexes[i];
    if (current !== undefined && prev !== undefined && current === prev + 1) {
      prev = current;
      continue;
    }
    if (start !== undefined && prev !== undefined) {
      const a = DAY_CODES[start];
      const b = DAY_CODES[prev];
      groups.push(
        start === prev
          ? `${a}`
          : prev - start === 1
            ? `${a},${b}`
            : `${a}-${b}`,
      );
    }
    start = current;
    prev = current;
  }
  return groups.join(',');
}

export interface TimeSlot {
  /** "HH:MM" */
  from: string;
  /** "HH:MM" */
  to: string;
}

function parseClock(text: string): number {
  const match = /^(\d{1,2})(?:[:.h](\d{2}))?$/.exec(text.trim());
  if (!match) {
    throw new ValidationError(`"${text}" no es una hora válida (usa HH:MM).`);
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2] ?? '0');
  if (hours > 23 || minutes > 59) {
    throw new ValidationError(`"${text}" no es una hora válida.`);
  }
  return hours * 60 + minutes;
}

/**
 * Interpreta franjas horarias: "07:30-09:00, 16:30-18:00".
 * Admite "7:30", "7.30", "7h30", espacios y guiones largos.
 * Una franja puede cruzar la medianoche ("23:00-01:00"): el tramo de después
 * de las 00:00 cuenta como parte de la noche del día que empezó.
 */
export function parseTimeSlots(text: string): TimeSlot[] {
  const chunks = text
    .split(/[,;\n]+/)
    .map((c) => c.trim())
    .filter(Boolean);
  if (chunks.length === 0) {
    throw new ValidationError(
      'Indica al menos una franja, por ejemplo 07:30-09:00.',
    );
  }
  const slots = chunks.map((chunk) => {
    const parts = chunk.split(/\s*[-–—]\s*/);
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      throw new ValidationError(`"${chunk}" no tiene el formato HH:MM-HH:MM.`);
    }
    const from = parseClock(parts[0]);
    const to = parseClock(parts[1]);
    if (from === to) {
      throw new ValidationError(
        `En "${chunk}" la hora de inicio y la de fin son la misma.`,
      );
    }
    // Solo se entiende que cruza la medianoche si empieza por la tarde o la
    // noche y acaba de madrugada o por la mañana; "09:00-08:00" es un error.
    if (from > to && (from < 12 * 60 || to >= 12 * 60)) {
      throw new ValidationError(
        `En "${chunk}" la hora de fin es anterior a la de inicio.`,
      );
    }
    return { from, to };
  });
  slots.sort((a, b) => a.from - b.from);
  return slots.map((s) => ({
    from: formatMinutes(s.from),
    to: formatMinutes(s.to),
  }));
}

export function formatTimeSlots(slots: readonly TimeSlot[]): string {
  return slots.map((s) => `${s.from}-${s.to}`).join(', ');
}

/**
 * Horario semanal: las franjas de cada día. Los días sin franjas no aparecen.
 * Así cada día puede tener sus propias franjas, y varios días pueden
 * compartir las mismas.
 */
export type WeekSchedule = Partial<Record<DayCode, TimeSlot[]>>;

/** Cambio de un horario: poner estas franjas a estos días, o quitarlos (null). */
export interface ScheduleEntry {
  days: DayCode[];
  slots: TimeSlot[] | null;
}

/** Días del horario que tienen alguna franja, en orden. */
export function scheduleDays(schedule: WeekSchedule): DayCode[] {
  return DAY_CODES.filter((d) => (schedule[d]?.length ?? 0) > 0);
}

/**
 * Aplica los cambios en orden sobre `base` (sin modificarlo): los días de cada
 * cambio pasan a tener sus franjas, o dejan de avisar si son null.
 */
export function applySchedule(
  base: WeekSchedule,
  entries: readonly ScheduleEntry[],
): WeekSchedule {
  const result: WeekSchedule = {};
  for (const day of scheduleDays(base)) result[day] = [...(base[day] ?? [])];
  for (const { days, slots } of entries) {
    for (const day of days) {
      if (slots && slots.length > 0) result[day] = [...slots];
      else delete result[day];
    }
  }
  return result;
}

/**
 * Agrupa los días que tienen exactamente las mismas franjas, para mostrar el
 * horario de forma compacta: L-V 07:30-08:30 · S 10:00-12:00.
 */
export function groupSchedule(
  schedule: WeekSchedule,
): { days: DayCode[]; slots: TimeSlot[] }[] {
  const groups = new Map<string, { days: DayCode[]; slots: TimeSlot[] }>();
  for (const day of scheduleDays(schedule)) {
    const slots = schedule[day] ?? [];
    const key = formatTimeSlots(slots);
    const group = groups.get(key);
    if (group) group.days.push(day);
    else groups.set(key, { days: [day], slots });
  }
  return [...groups.values()];
}

/** Una línea por grupo de días: "📅 L-V · 🕒 07:30-08:30". */
export function formatSchedule(schedule: WeekSchedule): string[] {
  return groupSchedule(schedule).map(
    (g) => `📅 ${formatDays(g.days)} · 🕒 ${formatTimeSlots(g.slots)}`,
  );
}

/** Respuestas que significan «estos días no»: quitar, ninguna, nada. */
const REMOVE_WORDS = /^(quitar|quitarlos?|ninguna|ninguno|nada)$/i;

/** ¿La respuesta pide quitar días en lugar de darles franjas? */
export function isRemoval(text: string): boolean {
  return REMOVE_WORDS.test(text.trim());
}

/**
 * ¿Es un horario completo (días y horas en el mismo mensaje) en lugar de solo
 * una lista de días? Los días nunca llevan cifras.
 */
export function looksLikeSchedule(text: string): boolean {
  return (
    /\d/.test(text) ||
    /\b(quitar|quitarlos?|ninguna|ninguno|nada)\b/i.test(text)
  );
}

/**
 * Interpreta un horario escrito de una vez, un grupo de días por línea (o
 * separados por punto y coma):
 *
 *     L-V 07:30-08:30, 14:00-15:00
 *     S 10:00-12:00
 *     D quitar
 *
 * Un trozo sin días ("L-V 07:30-08:30; 14:00-15:00") añade franjas al grupo
 * anterior. «quitar» (o «ninguna») deja esos días sin avisos.
 */
export function parseSchedule(text: string): ScheduleEntry[] {
  const chunks = text
    .split(/[\n;]+/)
    .map((c) => c.trim())
    .filter(Boolean);
  if (chunks.length === 0) {
    throw new ValidationError(
      'Indica días y horas, por ejemplo: L-V 07:30-08:30',
    );
  }
  const entries: ScheduleEntry[] = [];
  for (const chunk of chunks) {
    const removal = /^(.*?)\s+(\S+)$/.exec(chunk);
    if (removal && isRemoval(removal[2] ?? '')) {
      entries.push({ days: parseDays(removal[1] ?? ''), slots: null });
      continue;
    }
    const digit = chunk.search(/\d/);
    if (digit === -1) {
      throw new ValidationError(
        `En «${chunk}» faltan las horas. Escribe los días y después sus franjas, por ejemplo: L-V 07:30-08:30`,
      );
    }
    const daysText = chunk.slice(0, digit).trim();
    const slots = parseTimeSlots(chunk.slice(digit));
    if (daysText === '') {
      const previous = entries.at(-1);
      if (!previous?.slots) {
        throw new ValidationError(
          `«${chunk}» no dice qué días. Empieza cada línea por los días, por ejemplo: L-V 07:30-08:30`,
        );
      }
      previous.slots = mergeSlots(previous.slots, slots);
      continue;
    }
    entries.push({ days: parseDays(daysText), slots });
  }
  return entries;
}

/** Une dos listas de franjas, sin repetidas y ordenadas por inicio. */
function mergeSlots(a: readonly TimeSlot[], b: readonly TimeSlot[]) {
  const all = new Map<string, TimeSlot>();
  for (const slot of [...a, ...b]) all.set(`${slot.from}-${slot.to}`, slot);
  return [...all.values()].sort((x, y) => x.from.localeCompare(y.from));
}

/** Días de pausa para /pausar: vacío -> 1 (solo hoy). */
export function parsePauseDays(text: string): number {
  const raw = text.trim();
  if (raw === '') return 1;
  if (!/^\d{1,2}$/.test(raw) || Number(raw) < 1 || Number(raw) > 30) {
    throw new ValidationError(
      'Indica un número de días entre 1 y 30, por ejemplo /pausar 3.',
    );
  }
  return Number(raw);
}
