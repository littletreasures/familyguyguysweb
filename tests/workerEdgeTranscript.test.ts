import { describe, it, expect, afterEach, vi } from 'vitest';
import worker, { type Env } from '../src/worker.ts';

function createMockEnv(overrides: Partial<Env> = {}) {
  const assetsFetch = vi.fn(async (input: RequestInfo | URL) => {
    const reqUrl =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const pathname = new URL(reqUrl).pathname;
    if (pathname === '/') {
      return new Response(
        '<!DOCTYPE html><html lang="en"><head><title>Family Guy Guys — A Chronological Rewatch Podcast</title><meta name="description" content="Home"></head><body><main><div id="page-home" class="page active"></div><div id="page-reviews" class="page"></div></main></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
      );
    }
    return new Response('Not Found', {
      status: 404,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  });

  const env: Env = {
    ASSETS: { fetch: assetsFetch },
    ...overrides,
  };

  return { env, assetsFetch };
}

describe('Cloudflare Worker edge transcript query', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('uses valid PostgREST published_at=not.is.null filter and renders edge transcript content', async () => {
    const newEpisode = {
      id: 's02e98',
      season: 2,
      episode_number: 98,
      title: 'Edge Transcript Test',
      air_date: '2000-08-08',
      runtime: '22 min',
      imdb_rating: '8.4',
      summary: 'A newly published episode for edge transcript testing.',
      podcast_url: 'https://rss.com/podcasts/family-guy-guys/999998/',
      watch_status: 'published',
    };

    const transcriptRow = {
      episode_id: 's02e98',
      status: 'published',
      published_at: '2026-12-19T12:00:00Z',
      seo_description: 'Edge transcript SEO description for S02E98.',
      word_count: 420,
      intro: 'Editorial intro rendered at the edge.',
      sections: [
        {
          id: 'sec-cold-open',
          heading: 'Cold Open Breakdown',
          start_seconds: 0,
          end_seconds: 95,
          entries: [
            {
              speaker: 'Jason',
              start_seconds: 5,
              text: 'Unique edge transcript dialogue line.',
            },
          ],
        },
      ],
      plain_text: 'Jason: Unique edge transcript dialogue line.',
    };

    let capturedTranscriptUrl = '';

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/rest/v1/episodes?')) {
        return new Response(JSON.stringify([newEpisode]), { status: 200 });
      }
      if (url.includes('/rest/v1/reviews?')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes('/rest/v1/cohosts?')) {
        return new Response(
          JSON.stringify([{ id: '01201e1a-dafd-424a-b596-ff9ece65f1aa', name: 'Jason Hackett' }]),
          { status: 200 }
        );
      }
      if (url.includes('/rest/v1/episode_transcripts?')) {
        capturedTranscriptUrl = url;
        return new Response(JSON.stringify([transcriptRow]), { status: 200 });
      }
      return new Response('[]', { status: 200 });
    }) as unknown as typeof fetch;

    const { env } = createMockEnv({
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_ANON_KEY: 'public-anon-key',
    });

    const res = await worker.fetch(
      new Request('https://familyguyguys.com/reviews/s02e98-edge-transcript-test'),
      env
    );

    expect(res.status).toBe(200);
    expect(capturedTranscriptUrl).toContain('published_at=not.is.null');
    expect(capturedTranscriptUrl).not.toContain('not.published_at=is.null');

    const html = await res.text();
    expect(html).toContain('Edge transcript SEO description for S02E98.');
    expect(html).toContain('Editorial intro rendered at the edge.');
    expect(html).toContain('Cold Open Breakdown');
    expect(html).toContain('Unique edge transcript dialogue line.');
    expect(html).toContain('Jason: Unique edge transcript dialogue line.');
  });
});
