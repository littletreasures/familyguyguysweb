import { describe, it, expect, afterEach, vi } from 'vitest';
import worker, { type Env } from '../src/worker.ts';
import {
  slugifyTitle,
  buildEpisodeSlug,
  buildEpisodeCanonicalPath,
  formatEpisodeCodeDisplay,
  parseEpisodeCodeFromSlug,
} from '../src/build/episode-slug.js';
import { buildSitemapXml } from '../src/build/sitemap.js';
import { PUBLISHED_EPISODE_ROUTES } from '../src/data/publishedEpisodes.ts';

const KNOWN_CANONICAL_REVIEW_PATHS = new Set(
  Object.values(PUBLISHED_EPISODE_ROUTES).map((slug) => `/reviews/${slug.toLowerCase()}`)
);
const STATIC_HTML_PATHS = new Set(['/reviews', '/episodes', '/glossary', '/headers-gaggs', '/contact', '/guest']);

function createMockEnv(overrides: Partial<Env> = {}) {
  const assetsFetch = vi.fn(async (input: RequestInfo | URL) => {
    const reqUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const pathname = new URL(reqUrl).pathname;
    if (pathname === '/') {
      return new Response(
        '<!DOCTYPE html><html lang="en"><head><title>Family Guy Guys — A Chronological Rewatch Podcast</title><meta name="description" content="Home"></head><body><main><div id="page-home" class="page active"></div><div id="page-reviews" class="page"></div></main></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
      );
    }
    if (pathname === '/sitemap.xml') {
      return new Response('<urlset><url><loc>https://familyguyguys.com/</loc></url></urlset>', {
        status: 200,
        headers: { 'Content-Type': 'application/xml; charset=utf-8' },
      });
    }
    if (STATIC_HTML_PATHS.has(pathname) || KNOWN_CANONICAL_REVIEW_PATHS.has(pathname.toLowerCase())) {
      return new Response(`<html><body>Asset: ${pathname}</body></html>`, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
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

describe('Episode Slug & Sitemap Helpers', () => {
  it('slugifies episode titles cleanly across punctuation, numbers, and accents', () => {
    expect(slugifyTitle('Fifteen Minutes of Shame')).toBe('fifteen-minutes-of-shame');
    expect(slugifyTitle('A Picture Is Worth 1,000 Bucks')).toBe('a-picture-is-worth-1000-bucks');
    expect(slugifyTitle("If I'm Dyin', I'm Lyin'")).toBe('if-im-dyin-im-lyin');
    expect(slugifyTitle('Brian: Portrait of a Dog')).toBe('brian-portrait-of-a-dog');
    expect(slugifyTitle('Café Résumé')).toBe('cafe-resume');
  });

  it('builds canonical slugs, paths, display codes, and parses codes', () => {
    const ep = { id: 's02e12', title: 'Fifteen Minutes of Shame' };
    expect(buildEpisodeSlug(ep)).toBe('s02e12-fifteen-minutes-of-shame');
    expect(buildEpisodeCanonicalPath(ep)).toBe('/reviews/s02e12-fifteen-minutes-of-shame');
    expect(formatEpisodeCodeDisplay(2, 12)).toBe('S02E12');
    expect(parseEpisodeCodeFromSlug('s02e12-fifteen-minutes-of-shame')).toEqual({
      season: 2,
      episodeNumber: 12,
    });
    expect(parseEpisodeCodeFromSlug('s2e12')).toEqual({
      season: 2,
      episodeNumber: 12,
    });
    expect(parseEpisodeCodeFromSlug('invalid-slug')).toBeNull();
  });

  it('generates valid XML sitemap with static routes, canonical episode URLs, and lastmod', () => {
    const xml = buildSitemapXml([
      {
        id: 's02e12',
        season: 2,
        episode_number: 12,
        title: 'Fifteen Minutes of Shame',
        watch_status: 'published',
        updated_at: '2026-11-25T18:52:00Z',
      },
      {
        id: 's02e13',
        season: 2,
        episode_number: 13,
        title: 'Road to Rhode Island',
        watch_status: 'backlog',
      },
    ]);

    expect(xml).toContain('<loc>https://familyguyguys.com/</loc>');
    expect(xml).toContain('<loc>https://familyguyguys.com/reviews</loc>');
    expect(xml).toContain(
      '<loc>https://familyguyguys.com/reviews/s02e12-fifteen-minutes-of-shame</loc>'
    );
    expect(xml).toContain('<lastmod>2026-11-25</lastmod>');
    expect(xml).not.toContain('road-to-rhode-island');
  });
});

describe('Cloudflare Worker SEO & Routing Handler', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('redirects www.familyguyguys.com to apex domain with 301', async () => {
    const { env } = createMockEnv();
    const res = await worker.fetch(
      new Request('https://www.familyguyguys.com/reviews/s02e12?utm_source=yt'),
      env
    );

    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe(
      'https://familyguyguys.com/reviews/s02e12?utm_source=yt'
    );
  });

  it('serves dynamic /sitemap.xml from Supabase when configured', async () => {
    const mockFetch = vi.fn(async () =>
      new Response(
        JSON.stringify([
          {
            id: 's02e12',
            season: 2,
            episode_number: 12,
            title: 'Fifteen Minutes of Shame',
            watch_status: 'published',
            updated_at: '2026-11-26T10:00:00Z',
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    globalThis.fetch = mockFetch as unknown as typeof fetch;

    const { env, assetsFetch } = createMockEnv({
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_ANON_KEY: 'public-anon-key',
    });

    const res = await worker.fetch(new Request('https://familyguyguys.com/sitemap.xml'), env);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('application/xml');
    const body = await res.text();
    expect(body).toContain(
      '<loc>https://familyguyguys.com/reviews/s02e12-fifteen-minutes-of-shame</loc>'
    );
    expect(body).toContain('<lastmod>2026-11-26</lastmod>');
    expect(assetsFetch).not.toHaveBeenCalled();
  });

  it('falls back to static ASSETS /sitemap.xml when Supabase fails or env is missing', async () => {
    globalThis.fetch = vi.fn(async () => new Response('error', { status: 500 })) as unknown as typeof fetch;

    const { env, assetsFetch } = createMockEnv({
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_ANON_KEY: 'public-anon-key',
    });

    const res = await worker.fetch(new Request('https://familyguyguys.com/sitemap.xml'), env);
    expect(res.status).toBe(200);
    expect(assetsFetch).toHaveBeenCalledTimes(1);
  });

  it('redirects legacy short episode IDs and unpadded codes with 301 to canonical slugs', async () => {
    const { env, assetsFetch } = createMockEnv();

    const r1 = await worker.fetch(new Request('https://familyguyguys.com/reviews/s02e12'), env);
    expect(r1.status).toBe(301);
    expect(r1.headers.get('Location')).toBe(
      'https://familyguyguys.com/reviews/s02e12-fifteen-minutes-of-shame'
    );

    const r2 = await worker.fetch(
      new Request('https://familyguyguys.com/reviews/s2e12?ref=spotify'),
      env
    );
    expect(r2.status).toBe(301);
    expect(r2.headers.get('Location')).toBe(
      'https://familyguyguys.com/reviews/s02e12-fifteen-minutes-of-shame?ref=spotify'
    );

    const r3 = await worker.fetch(
      new Request('https://familyguyguys.com/reviews/s02e12-fifteen-minutes-of-shame/'),
      env
    );
    expect(r3.status).toBe(301);
    expect(r3.headers.get('Location')).toBe(
      'https://familyguyguys.com/reviews/s02e12-fifteen-minutes-of-shame'
    );

    const r4 = await worker.fetch(new Request('https://familyguyguys.com/reviews/'), env);
    expect(r4.status).toBe(301);
    expect(r4.headers.get('Location')).toBe('https://familyguyguys.com/reviews');

    expect(assetsFetch).not.toHaveBeenCalled();
  });

  it('passes canonical prerendered episode routes directly to ASSETS with 200', async () => {
    const { env, assetsFetch } = createMockEnv();
    const res = await worker.fetch(
      new Request('https://familyguyguys.com/reviews/s02e12-fifteen-minutes-of-shame'),
      env
    );

    expect(res.status).toBe(200);
    expect(assetsFetch).toHaveBeenCalledTimes(1);
  });

  it('edge-renders newly published Supabase episodes not yet in the bundled manifest and redirects legacy IDs', async () => {
    const newEpisode = {
      id: 's02e99',
      season: 2,
      episode_number: 99,
      title: 'Brand New Episode',
      air_date: '2000-08-01',
      runtime: '22 min',
      imdb_rating: '8.1',
      summary: 'A newly published test episode.',
      podcast_url: 'https://rss.com/podcasts/family-guy-guys/999999/',
      watch_status: 'published',
    };

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/rest/v1/episodes?')) {
        return new Response(JSON.stringify([newEpisode]), { status: 200 });
      }
      if (url.includes('/rest/v1/reviews?')) {
        return new Response(
          JSON.stringify([
            {
              episode_id: 's02e99',
              cohost_id: '01201e1a-dafd-424a-b596-ff9ece65f1aa',
              rating: 4.5,
              review: 'Great new episode.',
              pull_quote: 'Instant classic.',
              rating_terminology: 'Quahogs',
              rating_scale_max: 5,
            },
          ]),
          { status: 200 }
        );
      }
      if (url.includes('/rest/v1/cohosts?')) {
        return new Response(
          JSON.stringify([{ id: '01201e1a-dafd-424a-b596-ff9ece65f1aa', name: 'Jason Hackett' }]),
          { status: 200 }
        );
      }
      if (url.includes('/rest/v1/episode_transcripts?')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      return new Response('[]', { status: 200 });
    }) as unknown as typeof fetch;

    const { env } = createMockEnv({
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_ANON_KEY: 'public-anon-key',
    });

    // Legacy ID redirects 301 to canonical descriptive slug
    const redirectRes = await worker.fetch(
      new Request('https://familyguyguys.com/reviews/s02e99'),
      env
    );
    expect(redirectRes.status).toBe(301);
    expect(redirectRes.headers.get('Location')).toBe(
      'https://familyguyguys.com/reviews/s02e99-brand-new-episode'
    );

    // Canonical descriptive slug renders full edge HTML
    const pageRes = await worker.fetch(
      new Request('https://familyguyguys.com/reviews/s02e99-brand-new-episode'),
      env
    );
    expect(pageRes.status).toBe(200);
    const html = await pageRes.text();
    expect(html).toContain('<title>Brand New Episode (Family Guy S02E99) | Family Guy Guys Podcast</title>');
    expect(html).toContain(
      '<link rel="canonical" href="https://familyguyguys.com/reviews/s02e99-brand-new-episode">'
    );
    expect(html).toContain('"@type": "PodcastEpisode"');
    expect(html).toContain('data-episode-id="s02e99"');
    expect(html).toContain('Great new episode.');
  });

  it('returns true HTTP 404 with X-Robots-Tag: noindex for nonexistent /reviews/* routes', async () => {
    globalThis.fetch = vi.fn(async () => new Response('[]', { status: 200 })) as unknown as typeof fetch;
    const { env } = createMockEnv({
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_ANON_KEY: 'public-anon-key',
    });

    const res = await worker.fetch(
      new Request('https://familyguyguys.com/reviews/does-not-exist'),
      env
    );
    expect(res.status).toBe(404);
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex');
  });

  it('serves /prep routes with SPA shell and X-Robots-Tag: noindex, nofollow', async () => {
    const { env } = createMockEnv();
    for (const path of ['/prep', '/prep/s02e15', '/prep/s02e15?guest=1', '/prep/s02e15/dashboard']) {
      const res = await worker.fetch(new Request(`https://familyguyguys.com${path}`), env);
      expect(res.status).toBe(200);
      expect(res.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    }

    const badPrep = await worker.fetch(
      new Request('https://familyguyguys.com/prep/s02e15/extra/path'),
      env
    );
    expect(badPrep.status).toBe(404);
    expect(badPrep.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
  });

  it('redirects plain HTTP production requests and /home to canonical HTTPS root with 301', async () => {
    const { env } = createMockEnv();

    const httpRoot = await worker.fetch(new Request('http://familyguyguys.com/'), env);
    expect(httpRoot.status).toBe(301);
    expect(httpRoot.headers.get('Location')).toBe('https://familyguyguys.com/');

    const httpReviews = await worker.fetch(new Request('http://familyguyguys.com/reviews?s=1'), env);
    expect(httpReviews.status).toBe(301);
    expect(httpReviews.headers.get('Location')).toBe('https://familyguyguys.com/reviews?s=1');

    const homeAlias = await worker.fetch(new Request('https://familyguyguys.com/home'), env);
    expect(homeAlias.status).toBe(301);
    expect(homeAlias.headers.get('Location')).toBe('https://familyguyguys.com/');

    const homeSlash = await worker.fetch(new Request('https://familyguyguys.com/home/'), env);
    expect(homeSlash.status).toBe(301);
    expect(homeSlash.headers.get('Location')).toBe('https://familyguyguys.com/');
  });

  it('redirects trailing slashes on static HTML routes with 301 and serves canonicals with 200', async () => {
    const { env } = createMockEnv();

    for (const path of ['/glossary', '/episodes', '/contact', '/headers-gaggs', '/guest']) {
      const slashRes = await worker.fetch(new Request(`https://familyguyguys.com${path}/`), env);
      expect(slashRes.status).toBe(301);
      expect(slashRes.headers.get('Location')).toBe(`https://familyguyguys.com${path}`);

      const cleanRes = await worker.fetch(new Request(`https://familyguyguys.com${path}`), env);
      expect(cleanRes.status).toBe(200);
    }
  });

  it('serves /reviews/season/* and /reviews/host/* with 200 and noindex, follow, and 301-strips trailing slashes', async () => {
    const { env } = createMockEnv();

    const seasonRes = await worker.fetch(new Request('https://familyguyguys.com/reviews/season/1'), env);
    expect(seasonRes.status).toBe(200);
    expect(seasonRes.headers.get('X-Robots-Tag')).toBe('noindex, follow');

    const seasonSlash = await worker.fetch(new Request('https://familyguyguys.com/reviews/season/1/'), env);
    expect(seasonSlash.status).toBe(301);
    expect(seasonSlash.headers.get('Location')).toBe('https://familyguyguys.com/reviews/season/1');

    const hostRes = await worker.fetch(new Request('https://familyguyguys.com/reviews/host/jason'), env);
    expect(hostRes.status).toBe(200);
    expect(hostRes.headers.get('X-Robots-Tag')).toBe('noindex, follow');

    const badSeason = await worker.fetch(new Request('https://familyguyguys.com/reviews/season/abc'), env);
    expect(badSeason.status).toBe(404);
    expect(badSeason.headers.get('X-Robots-Tag')).toBe('noindex');
  });

  it('returns true HTTP 404 with X-Robots-Tag: noindex for unknown top-level routes', async () => {
    const { env } = createMockEnv();
    const res = await worker.fetch(new Request('https://familyguyguys.com/does-not-exist'), env);
    expect(res.status).toBe(404);
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex');
  });

  it('edge-renders /reviews with CollectionPage JSON-LD and bootstrap data when Supabase is configured', async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/rest/v1/episodes?')) {
        return new Response(
          JSON.stringify([
            {
              id: 's02e14',
              season: 2,
              episode_number: 14,
              title: "Let's Go to the Hop",
              summary: 'Toad licking hits Quahog High.',
              watch_status: 'published',
            },
          ]),
          { status: 200 }
        );
      }
      if (url.includes('/rest/v1/reviews?')) {
        return new Response(
          JSON.stringify([
            {
              episode_id: 's02e14',
              cohost_id: '01201e1a-dafd-424a-b596-ff9ece65f1aa',
              rating: 4,
              review: 'Great musical numbers.',
            },
          ]),
          { status: 200 }
        );
      }
      if (url.includes('/rest/v1/cohosts?')) {
        return new Response(
          JSON.stringify([{ id: '01201e1a-dafd-424a-b596-ff9ece65f1aa', name: 'Jason Hackett' }]),
          { status: 200 }
        );
      }
      if (url.includes('/rest/v1/config?')) {
        return new Response(
          JSON.stringify([{ rating_label: 'Quahogs', rating_max: 5, show_name: 'Family Guy Guys' }]),
          { status: 200 }
        );
      }
      return new Response('[]', { status: 200 });
    }) as unknown as typeof fetch;

    const { env } = createMockEnv({
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_ANON_KEY: 'public-anon-key',
    });

    const res = await worker.fetch(new Request('https://familyguyguys.com/reviews'), env);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/html');
    const html = await res.text();
    expect(html).toContain('<h1>Family Guy Guys Episode Reviews &amp; Transcripts</h1>');
    expect(html).toContain('href="/reviews/s02e14-lets-go-to-the-hop"');
    expect(html).toContain('"@type": "CollectionPage"');
    expect(html).toContain('"@type": "ItemList"');
    expect(html).toContain('id="__FGG_REVIEWS_DATA__"');
  });

  it('falls back to static ASSETS /reviews when Supabase is unavailable', async () => {
    globalThis.fetch = vi.fn(async () => new Response('error', { status: 500 })) as unknown as typeof fetch;

    const { env, assetsFetch } = createMockEnv({
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_ANON_KEY: 'public-anon-key',
    });

    const res = await worker.fetch(new Request('https://familyguyguys.com/reviews'), env);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Asset: /reviews');
    expect(assetsFetch).toHaveBeenCalled();
  });

  it('uses /_spa-shell.html in fetchSpaShell when present and returns 404 noindex if requested directly', async () => {
    const assetsFetch = vi.fn(async (input: RequestInfo | URL) => {
      const reqUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const pathname = new URL(reqUrl).pathname;
      if (pathname === '/_spa-shell.html') {
        return new Response('<html><body><div id="page-reviews" class="page"></div></body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      }
      return new Response('Not Found', { status: 404 });
    });

    const env: Env = { ASSETS: { fetch: assetsFetch } };

    const seasonRes = await worker.fetch(new Request('https://familyguyguys.com/reviews/season/1'), env);
    expect(seasonRes.status).toBe(200);
    expect(seasonRes.headers.get('X-Robots-Tag')).toBe('noindex, follow');
    expect(await seasonRes.text()).toContain('id="page-reviews"');

    const directRes = await worker.fetch(new Request('https://familyguyguys.com/_spa-shell.html'), env);
    expect(directRes.status).toBe(404);
    expect(directRes.headers.get('X-Robots-Tag')).toBe('noindex');
  });
});
