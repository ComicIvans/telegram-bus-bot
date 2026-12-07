import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECT_ROOT = fileURLToPath(new URL('..', import.meta.url));

/** Zona horaria de los horarios de los autobuses. */
export const TIME_ZONE = 'Europe/Madrid';

export const DEFAULT_TRANSIT_BASE_URL =
  'https://www.transportesrober.com/flotamovimiento';

export interface Config {
  telegramToken: string;
  timeZone: string;
  /** Umbrales de aviso en minutos, ordenados de menor a mayor. */
  thresholds: number[];
  allowedUserIds: Set<number>;
  /** Nombres de usuario en minúsculas y sin @. */
  allowedUsernames: Set<string>;
  dbPath: string;
  /** Duración de un asistente (wizard) inactivo antes de cancelarse. */
  sceneTtlSeconds: number;
  transit: {
    stopUrl: string;
    lineUrl: string;
    timeoutMs: number;
    userAgent: string;
    stopCacheMs: number;
  };
  /** Avisos sobre la configuración que conviene registrar al arrancar. */
  warnings: string[];
}

export class ConfigError extends Error {
  override name = 'ConfigError';
}

type Env = Record<string, string | undefined>;

function parseList(value: string | undefined): string[] {
  return (value ?? '')
    .split(/[\s,;]+/)
    .map((v) => v.trim())
    .filter(Boolean);
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Ruta absoluta de la base de datos (DB_PATH es relativa al proyecto). */
export function resolveDbPath(env: Env = process.env): string {
  return path.resolve(PROJECT_ROOT, env.DB_PATH?.trim() || 'private/db.sqlite');
}

/** Lee y valida la configuración del entorno. Lanza ConfigError si falta algo. */
export function loadConfig(env: Env = process.env): Config {
  const problems: string[] = [];
  const warnings: string[] = [];

  const telegramToken = env.TG_TOKEN?.trim() ?? '';
  if (!telegramToken) {
    problems.push('Falta TG_TOKEN (el token del bot que da @BotFather).');
  }

  const allowedUserIds = new Set<number>();
  for (const raw of parseList(env.ALLOWED_USER_IDS)) {
    if (!/^\d+$/.test(raw)) {
      problems.push(`ALLOWED_USER_IDS contiene un ID no numérico: "${raw}".`);
    } else {
      allowedUserIds.add(Number(raw));
    }
  }
  const allowedUsernames = new Set(
    parseList(env.ALLOWED_USERNAMES).map((u) =>
      u.replace(/^@/, '').toLowerCase(),
    ),
  );
  if (allowedUserIds.size === 0 && allowedUsernames.size === 0) {
    warnings.push(
      'ALLOWED_USER_IDS está vacío: nadie puede usar el bot. Escríbele y te ' +
        'responderá con tu ID de Telegram para que lo añadas al .env.',
    );
  } else if (allowedUsernames.size > 0) {
    warnings.push(
      'ALLOWED_USERNAMES autoriza por nombre de usuario, que se puede cambiar ' +
        'o liberar. Es preferible ALLOWED_USER_IDS.',
    );
  }

  const thresholds = parseList(env.NOTIFY_THRESHOLDS || '15,10,5').map(Number);
  if (
    thresholds.length === 0 ||
    thresholds.some((t) => !Number.isInteger(t) || t < 1 || t > 60)
  ) {
    problems.push(
      'NOTIFY_THRESHOLDS debe ser una lista de minutos entre 1 y 60 (p. ej. 15,10,5).',
    );
  }

  const baseUrl = (env.TRANSIT_BASE_URL || DEFAULT_TRANSIT_BASE_URL).replace(
    /\/+$/,
    '',
  );
  if (!isHttpUrl(baseUrl)) {
    problems.push(`TRANSIT_BASE_URL no es una URL válida: "${baseUrl}".`);
  }
  let stopUrl = env.TRANSIT_STOP_URL?.trim() || '';
  const legacyUrl = env.URL?.trim() || '';
  if (!stopUrl && legacyUrl && isHttpUrl(legacyUrl)) {
    stopUrl = legacyUrl;
    warnings.push(
      'Se está usando la variable antigua URL; renómbrala a TRANSIT_STOP_URL ' +
        '(o bórrala para usar la URL por defecto).',
    );
  }
  stopUrl ||= `${baseUrl}/paradas.htm`;
  if (!isHttpUrl(stopUrl)) {
    problems.push(`TRANSIT_STOP_URL no es una URL válida: "${stopUrl}".`);
  }

  const dbPath = resolveDbPath(env);

  if (problems.length > 0) {
    throw new ConfigError(
      `Configuración incompleta:\n- ${problems.join('\n- ')}\n` +
        'Revisa el archivo .env (tienes un ejemplo en .env.example).',
    );
  }

  return {
    telegramToken,
    timeZone: TIME_ZONE,
    thresholds: [...new Set(thresholds)].sort((a, b) => a - b),
    allowedUserIds,
    allowedUsernames,
    dbPath,
    sceneTtlSeconds: 10 * 60,
    transit: {
      stopUrl,
      lineUrl: `${baseUrl}/linea_paradas.php`,
      timeoutMs: 10_000,
      userAgent:
        'telegram-bus-bot/2.0 (+https://github.com/ComicIvans/telegram-bus-bot)',
      stopCacheMs: 20_000,
    },
    warnings,
  };
}
