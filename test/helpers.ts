import { readFileSync } from 'node:fs';
import { openDatabase } from '../src/db/database.ts';
import { createRepo } from '../src/db/repo.ts';
import { logger } from '../src/logger.ts';

export const TZ = 'Europe/Madrid';

export function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
}

export function memoryRepo() {
  const { db } = openDatabase(':memory:');
  return { db, repo: createRepo(db) };
}

/** Logger silencioso para los tests. */
export const silentLogger = logger.child({});
silentLogger.silent = true;
