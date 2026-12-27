import { describe, it, expect, vi } from 'vitest';
import worker, { type Env } from '../src/worker.ts';

function createMockEnv(): Env {
  return {
    ASSETS: {
      fetch: vi.fn(async (input: RequestInfo | URL) => {
        const reqUrl =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const pathname = new URL(reqUrl).pathname;
        if (pathname === '/_spa-shell.html') {
          return new Response(
            '<html><body><div id="page-reviews" class="page"></div></body></html>',
            {
              status: 200,
              headers: { 'Content-Type': 'text/html; charset=utf-8' },
            }
          );
        }
        return new Response('Not Found', { status: 404 });
      }),
    },
  };
}

describe('Cloudflare Worker /reviews/host/* validation', () => {
  it('returns 404 with X-Robots-Tag: noindex for malformed or encoded-slash host routes', async () => {
    const env = createMockEnv();
    for (const path of [
      '/reviews/host/%E0%A4%A',
      '/reviews/host/%20',
      '/reviews/host/jason%2Fextra',
    ]) {
      const res = await worker.fetch(new Request(`https://familyguyguys.com${path}`), env);
      expect(res.status).toBe(404);
      expect(res.headers.get('X-Robots-Tag')).toBe('noindex');
    }
  });

  it('continues serving valid /reviews/host/jason with 200 and noindex, follow', async () => {
    const env = createMockEnv();
    const res = await worker.fetch(
      new Request('https://familyguyguys.com/reviews/host/jason'),
      env
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex, follow');
  });
});
