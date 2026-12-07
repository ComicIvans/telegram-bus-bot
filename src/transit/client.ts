import {
  parseLinePage,
  parseStopPage,
  type LinePage,
  type StopPage,
} from './parser.ts';

export class HttpError extends Error {
  override name = 'HttpError';
  readonly status: number;
  constructor(status: number) {
    super(`La web de autobuses respondió con HTTP ${status}`);
    this.status = status;
  }
}

export interface TransitClient {
  /**
   * Próximos autobuses de una parada (o el resultado de una búsqueda). Con
   * `fresh` se salta la caché, salvo que la respuesta sea de hace unos
   * segundos: así pulsar «Actualizar» muchas veces no inunda la web.
   */
  getStop(stopId: string, options?: { fresh?: boolean }): Promise<StopPage>;
  /** Busca paradas por nombre. */
  searchStops(query: string): Promise<StopPage>;
  /** Paradas de una línea. */
  getLine(lineId: string): Promise<LinePage>;
}

export interface TransitClientOptions {
  stopUrl: string;
  lineUrl: string;
  timeoutMs: number;
  userAgent: string;
  stopCacheMs: number;
  searchCacheMs?: number;
  lineCacheMs?: number;
  /** Antigüedad mínima de una respuesta para que `fresh` la ignore. */
  minRefreshMs?: number;
  fetch?: typeof fetch;
  now?: () => number;
}

interface CacheEntry<T> {
  createdAt: number;
  expiresAt: number;
  value: Promise<T>;
}

/**
 * Cliente de la web de autobuses. Usa solo los formularios POST que usa la
 * propia web, cachea las respuestas un rato y agrupa peticiones simultáneas a
 * la misma parada en una sola.
 */
export function createTransitClient(
  options: TransitClientOptions,
): TransitClient {
  const fetchImpl = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const searchCacheMs = options.searchCacheMs ?? 10 * 60_000;
  const lineCacheMs = options.lineCacheMs ?? 12 * 60 * 60_000;
  const minRefreshMs = options.minRefreshMs ?? 5_000;
  const cache = new Map<string, CacheEntry<unknown>>();

  async function post(url: string, form: Record<string, string>) {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': options.userAgent,
      },
      body: new URLSearchParams(form).toString(),
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    if (!response.ok) throw new HttpError(response.status);
    return response.text();
  }

  function cached<T>(
    key: string,
    ttlMs: number,
    load: () => Promise<T>,
    {
      fresh = false,
      ttlFor,
    }: {
      fresh?: boolean;
      /** TTL distinto según el resultado. */
      ttlFor?: (value: T) => number;
    } = {},
  ): Promise<T> {
    const current = now();
    for (const [k, entry] of cache) {
      if (entry.expiresAt <= current) cache.delete(k);
    }
    const hit = cache.get(key) as CacheEntry<T> | undefined;
    if (hit && (!fresh || current - hit.createdAt < minRefreshMs)) {
      return hit.value;
    }

    const value = load();
    const entry: CacheEntry<T> = {
      createdAt: current,
      expiresAt: current + ttlMs,
      value,
    };
    cache.set(key, entry);
    value.then(
      (result) => {
        if (ttlFor) entry.expiresAt = current + ttlFor(result);
      },
      // Un fallo no se cachea: la siguiente petición vuelve a intentarlo.
      () => {
        if (cache.get(key) === entry) cache.delete(key);
      },
    );
    return value;
  }

  return {
    getStop(stopId, { fresh = false } = {}) {
      return cached(
        `stop:${stopId}`,
        options.stopCacheMs,
        async () =>
          parseStopPage(
            await post(options.stopUrl, { excel: '', parada: stopId }),
          ),
        { fresh },
      );
    },
    searchStops(query) {
      const normalized = query.trim().toLowerCase();
      return cached(`search:${normalized}`, searchCacheMs, async () =>
        parseStopPage(
          await post(options.stopUrl, { excel: '', parada: normalized }),
        ),
      );
    },
    getLine(lineId) {
      return cached(
        `line:${lineId}`,
        lineCacheMs,
        async () => parseLinePage(await post(options.lineUrl, { ln: lineId })),
        // Una línea vacía puede ser un fallo puntual de la web: dura poco.
        {
          ttlFor: (page) =>
            page.sections.length > 0 ? lineCacheMs : searchCacheMs,
        },
      );
    },
  };
}
