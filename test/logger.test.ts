import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import { createLogger, transports } from 'winston';
import { logFormat, resolveLogLevel } from '../src/logger.ts';

describe('logger', () => {
  it('escribe el mensaje y la causa de los errores que van en los metadatos', () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk: Buffer, _encoding, done) {
        lines.push(chunk.toString());
        done();
      },
    });
    const logger = createLogger({
      format: logFormat,
      transports: [new transports.Stream({ stream })],
    });
    const error = new Error('fallo de red', {
      cause: new Error('ECONNRESET'),
    });
    logger.error('Error fatal', { error });
    const entry = JSON.parse(lines[0] ?? '{}') as {
      error?: { message?: string; cause?: { message?: string } };
    };
    assert.equal(entry.error?.message, 'fallo de red');
    assert.equal(entry.error?.cause?.message, 'ECONNRESET');
  });

  it('un LOG_LEVEL desconocido no silencia el registro', () => {
    assert.deepEqual(resolveLogLevel('INFO'), { level: 'info', valid: true });
    assert.deepEqual(resolveLogLevel('warning'), {
      level: 'info',
      valid: false,
    });
    assert.deepEqual(resolveLogLevel(undefined), {
      level: 'info',
      valid: true,
    });
    assert.deepEqual(resolveLogLevel('silent'), {
      level: 'silent',
      valid: true,
    });
  });
});
