import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTransitClient, HttpError } from '../src/transit/client.ts';
import { SourceBlockedError } from '../src/transit/parser.ts';
import { fixture } from './helpers.ts';

function fakeFetch(
  responder: (body: string) => { status?: number; html: string },
) {
  const calls: {
    url: string;
    body: string;
    headers: Record<string, string>;
  }[] = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? init.body : '';
    calls.push({
      url: url instanceof Request ? url.url : url.toString(),
      body,
      headers: init?.headers as Record<string, string>,
    });
    await new Promise((r) => setTimeout(r, 1));
    const { status = 200, html } = responder(body);
    return new Response(html, { status });
  }) as typeof fetch;
  return { impl, calls };
}

function client(fetchImpl: typeof fetch, now = () => 0) {
  return createTransitClient({
    stopUrl: 'https://example.test/paradas.htm',
    lineUrl: 'https://example.test/linea_paradas.php',
    timeoutMs: 1000,
    userAgent: 'test-agent',
    stopCacheMs: 20_000,
    fetch: fetchImpl,
    now,
  });
}

describe('TransitClient', () => {
  it('envía el formulario de la web con un User-Agent propio', async () => {
    const { impl, calls } = fakeFetch(() => ({
      html: fixture('stop-1512.html'),
    }));
    const page = await client(impl).getStop('1512');
    assert.equal(page.kind, 'stop');
    assert.equal(calls[0]?.url, 'https://example.test/paradas.htm');
    assert.equal(calls[0]?.body, 'excel=&parada=1512');
    assert.equal(calls[0]?.headers['User-Agent'], 'test-agent');
  });

  it('cachea un rato y agrupa peticiones simultáneas a la misma parada', async () => {
    let time = 0;
    const { impl, calls } = fakeFetch(() => ({
      html: fixture('stop-1512.html'),
    }));
    const c = client(impl, () => time);
    await Promise.all([c.getStop('1512'), c.getStop('1512')]);
    assert.equal(calls.length, 1);
    time = 10_000;
    await c.getStop('1512');
    assert.equal(calls.length, 1);
    time = 25_000;
    await c.getStop('1512');
    assert.equal(calls.length, 2);
    // «Actualizar» justo después reutiliza la respuesta de hace un momento...
    await c.getStop('1512', { fresh: true });
    assert.equal(calls.length, 2);
    // ...pero pasados unos segundos vuelve a consultar.
    time = 31_000;
    await c.getStop('1512', { fresh: true });
    assert.equal(calls.length, 3);
  });

  it('no cachea los fallos', async () => {
    let fail = true;
    const { impl, calls } = fakeFetch(() =>
      fail ? { status: 503, html: '' } : { html: fixture('stop-1512.html') },
    );
    const c = client(impl);
    await assert.rejects(c.getStop('1512'), HttpError);
    await assert.rejects(c.getStop('1512'), HttpError);
    fail = false;
    await c.getStop('1512');
    assert.equal(calls.length, 3);
  });

  it('marca el bloqueo anti-bots', async () => {
    const { impl } = fakeFetch(() => ({
      html: fixture('blocked-incapsula.html'),
    }));
    const c = client(impl);
    await assert.rejects(c.getStop('1512'), SourceBlockedError);
  });

  it('consulta las líneas en su propio formulario', async () => {
    const { impl, calls } = fakeFetch(() => ({
      html: fixture('line-C30.html'),
    }));
    const page = await client(impl).getLine('C30');
    assert.equal(page.sections.length, 5);
    assert.equal(calls[0]?.url, 'https://example.test/linea_paradas.php');
    assert.equal(calls[0]?.body, 'ln=C30');
  });

  it('normaliza las búsquedas para cachearlas', async () => {
    const { impl, calls } = fakeFetch(() => ({
      html: fixture('search-catedral.html'),
    }));
    const c = client(impl);
    await c.searchStops('Catedral ');
    await c.searchStops('catedral');
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.body, 'excel=&parada=catedral');
  });
});
