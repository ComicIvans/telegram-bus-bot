import winston, { createLogger, format, transports } from 'winston';

/** Nivel de registro de LOG_LEVEL; uno desconocido se cambia por "info". */
export function resolveLogLevel(raw: string | undefined): {
  level: string;
  valid: boolean;
} {
  const level = (raw ?? 'info').trim().toLowerCase();
  const valid =
    level === 'silent' || Object.hasOwn(winston.config.npm.levels, level);
  return { level: valid ? level : 'info', valid };
}

function describeCause(cause: unknown): unknown {
  // fetch() mete aquí el error de red real (ECONNRESET, ETIMEDOUT...).
  return cause instanceof Error ? describeError(cause) : cause;
}

function describeError(error: Error): Record<string, unknown> {
  return {
    name: error.name,
    message: error.message,
    stack: error.stack,
    ...(error.cause !== undefined ? { cause: describeCause(error.cause) } : {}),
  };
}

/**
 * Los Error que van en los metadatos ({ error }) se escribirían como {} en
 * JSON, porque sus propiedades no son enumerables.
 */
export const serializeErrors = format((info) => {
  for (const [key, value] of Object.entries(info)) {
    if (value instanceof Error) {
      (info as Record<string, unknown>)[key] = describeError(value);
    }
  }
  return info;
});

export const logFormat = format.combine(
  format.timestamp(),
  format.errors({ stack: true }),
  format.splat(),
  serializeErrors(),
  format.json(),
);

const { level, valid } = resolveLogLevel(process.env.LOG_LEVEL);

export const logger = createLogger({
  level,
  silent: level === 'silent',
  format: logFormat,
  defaultMeta: { service: 'telegram-bus-bot' },
  transports: [new transports.Console()],
});

if (!valid) {
  logger.warn('LOG_LEVEL no es válido; se usa "info"', {
    value: process.env.LOG_LEVEL,
  });
}

export type Logger = typeof logger;
