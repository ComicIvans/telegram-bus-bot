import { HttpError } from '../transit/client.ts';
import { ScrapeFormatError, SourceBlockedError } from '../transit/parser.ts';
import { ValidationError } from '../validation.ts';

/** Mensaje para el usuario según el tipo de error. */
export function describeError(error: unknown): string {
  if (error instanceof ValidationError) return error.message;
  if (error instanceof SourceBlockedError) {
    return 'La web de autobuses está bloqueando las consultas automáticas ahora mismo. Prueba dentro de un rato.';
  }
  if (error instanceof ScrapeFormatError) {
    return 'La web de autobuses ha cambiado y no consigo leerla. Queda anotado en el registro.';
  }
  if (
    error instanceof HttpError ||
    (error instanceof Error &&
      (error.name === 'TimeoutError' ||
        error.name === 'AbortError' ||
        error.message === 'fetch failed'))
  ) {
    return 'La web de autobuses no responde. Prueba dentro de un rato.';
  }
  return 'Ha ocurrido un error inesperado. Prueba de nuevo.';
}

/** ¿Merece la pena registrarlo como error (y no como un fallo esperable)? */
export function isUnexpected(error: unknown): boolean {
  return !(
    error instanceof ValidationError ||
    error instanceof SourceBlockedError ||
    error instanceof HttpError ||
    (error instanceof Error &&
      ['TimeoutError', 'AbortError'].includes(error.name))
  );
}
