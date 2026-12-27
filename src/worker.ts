/**
 * worker.ts — Lightweight Cloudflare Worker entrypoint for familyguyguys.com.
 *
 * Responsibilities:
 * 1. Canonicalize www.familyguyguys.com -> https://familyguyguys.com (301)
 * 2. Serve dynamic /sitemap.xml from Supabase (with edge cache & static fallback)
 * 3. Enforce canonical /reviews/:slug URLs (301 redirects from legacy IDs/trailing slashes),
 *    serve prerendered static assets, edge-render newly published episodes between deploys,
 *    and return true HTTP 404 for nonexistent /reviews/* routes.
 */
import { PUBLISHED_EPISODE_ROUTES } from './data/publishedEpisodes.ts';
import {
  SITE_ORIGIN,
  buildEpisodeCanonicalPath,
  buildEpisodeSlug,
  parseEpisodeCodeFromSlug,
} from './build/episode-slug.js';
import { buildSitemapXml, type SitemapEpisodeInput } from './build/sitemap.js';
import { buildEpisodePageMetadata } from './build/build-page-metadata.js';
import { buildEpisodeJsonLd } from './build/build-jsonld.js';
import { assemblePrerenderedHtml } from './build/html-shell.js';
import { renderEdgeEpisodeBodyHtml } from './build/edge-review-html.js';
import { assembleReviewsIndexHtml } from './build/reviews-index-html.js';

export interface AssetsBinding {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface WorkerExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

export interface Env {
  ASSETS: AssetsBinding;
  SUPABASE_URL?: string;
  SUPABASE_ANON_KEY?: string;
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_ANON_KEY?: string;
}

interface SupabaseEpisodeRow extends SitemapEpisodeInput {
  air_date?: string | null;
  runtime?: string | null;
  imdb_rating?: string | null;
  summary?: string | null;
  podcast_url?: string | null;
  youtube_url?: string | null;
  thumbnail_url?: string | null;
  thumbnail_public_id?: string | null;
  cast?: string[] | null;
  guest_stars?: string[] | null;
  writers?: string[] | null;
  director?: string | null;
  facts?: Array<{ label: string; value: string }> | null;
  reviews?: Array<Record<string, unknown>>;
}

// Precompute canonical route lookup indexes from build-time manifest
const STATIC_HTML_ROUTES = new Set([
  '/episodes',
  '/glossary',
  '/headers-gaggs',
  '/contact',
  '/guest',
]);
const CANONICAL_SLUGS = new Set<string>();
const ID_TO_CANONICAL_SLUG = new Map<string, string>();
const CODE_TO_CANONICAL_SLUG = new Map<string, string>();

for (const [id, canonicalSlug] of Object.entries(PUBLISHED_EPISODE_ROUTES)) {
  const lowerId = id.toLowerCase();
  const lowerCanonical = canonicalSlug.toLowerCase();
  CANONICAL_SLUGS.add(lowerCanonical);
  ID_TO_CANONICAL_SLUG.set(lowerId, lowerCanonical);
  const parsed = parseEpisodeCodeFromSlug(lowerId);
  if (parsed) {
    CODE_TO_CANONICAL_SLUG.set(`${parsed.season}:${parsed.episodeNumber}`, lowerCanonical);
  }
}

function getSupabaseCredentials(env: Env): { url: string; anonKey: string } | null {
  const url = (env.SUPABASE_URL || env.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const anonKey = (env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY || '').trim();
  if (!url || !anonKey) return null;
  return { url, anonKey };
}

async function fetchSupabaseJson<T>(
  creds: { url: string; anonKey: string },
  restPath: string
): Promise<T | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`${creds.url}/rest/v1/${restPath}`, {
      headers: {
        apikey: creds.anonKey,
        Authorization: `Bearer ${creds.anonKey}`,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      console.error(
        JSON.stringify({
          level: 'error',
          event: 'supabase_fetch_failed',
          status: res.status,
          path: restPath.split('?')[0],
        })
      );
      return null;
    }
    return (await res.json()) as T;
  } catch (err) {
    console.error(
      JSON.stringify({
        level: 'error',
        event: 'supabase_fetch_exception',
        path: restPath.split('?')[0],
        message: err instanceof Error ? err.message : String(err),
      })
    );
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

function getDefaultCache(): Cache | null {
  try {
    if (typeof caches !== 'undefined' && caches && 'default' in caches) {
      return (caches as unknown as { default: Cache }).default;
    }
  } catch {
    // Ignore when Cache API is unavailable (e.g. unit tests)
  }
  return null;
}

function makeRedirect(location: string, status = 301): Response {
  return new Response(null, {
    status,
    headers: {
      Location: location,
      'Cache-Control': 'public, max-age=300',
    },
  });
}

async function fetchRouteAssetsMap(request: Request, env: Env): Promise<Record<string, any>> {
  try {
    const res = await env.ASSETS.fetch(
      new Request(new URL('/_route-assets.json', request.url).toString(), { method: 'GET' })
    );
    if (res && res.ok) {
      return (await res.json()) as Record<string, any>;
    }
  } catch {
    // Graceful fallback when _route-assets.json is absent (e.g. unit tests)
  }
  return {};
}

async function fetchSpaShell(request: Request, env: Env, status: number, robotsTag?: string) {
  const spaShellUrl = new URL('/_spa-shell.html', request.url);
  let shellRes = await env.ASSETS.fetch(new Request(spaShellUrl.toString(), { method: 'GET' }));
  if (shellRes.status === 404) {
    const fallbackUrl = new URL('/', request.url);
    shellRes = await env.ASSETS.fetch(new Request(fallbackUrl.toString(), { method: 'GET' }));
  }
  const headers = new Headers(shellRes.headers);
  headers.set('Content-Type', 'text/html; charset=utf-8');
  if (robotsTag) {
    headers.set('X-Robots-Tag', robotsTag);
  }
  return new Response(request.method === 'HEAD' ? null : shellRes.body, {
    status,
    headers,
  });
}

async function handleSitemapRequest(
  request: Request,
  env: Env,
  ctx?: WorkerExecutionContext
): Promise<Response> {
  const cache = getDefaultCache();
  const cacheKey = new Request(`${SITE_ORIGIN}/sitemap.xml`, { method: 'GET' });
  if (cache && request.method === 'GET') {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
  }

  const creds = getSupabaseCredentials(env);
  if (creds) {
    const episodes = await fetchSupabaseJson<SupabaseEpisodeRow[]>(
      creds,
      'episodes?select=id,season,episode_number,title,watch_status,air_date,created_at,updated_at&watch_status=eq.published&order=season.asc,episode_number.asc'
    );
    if (Array.isArray(episodes) && episodes.length > 0) {
      const xml = buildSitemapXml(episodes, SITE_ORIGIN);
      const response = new Response(request.method === 'HEAD' ? null : xml, {
        status: 200,
        headers: {
          'Content-Type': 'application/xml; charset=utf-8',
          'Cache-Control': 'public, max-age=300, s-maxage=3600',
        },
      });
      if (cache && ctx && request.method === 'GET') {
        ctx.waitUntil(cache.put(cacheKey, response.clone()));
      }
      return response;
    }
  }

  // Graceful fallback to build-time dist/sitemap.xml
  return env.ASSETS.fetch(request);
}

async function lookupLiveEpisode(
  creds: { url: string; anonKey: string },
  segment: string
): Promise<SupabaseEpisodeRow | null> {
  const parsedCode = parseEpisodeCodeFromSlug(segment);
  const encodedId = encodeURIComponent(segment);

  const byId = await fetchSupabaseJson<SupabaseEpisodeRow[]>(
    creds,
    `episodes?select=id,season,episode_number,title,air_date,runtime,imdb_rating,summary,podcast_url,youtube_url,thumbnail_url,thumbnail_public_id,watch_status&id=eq.${encodedId}&limit=1`
  );
  if (Array.isArray(byId) && byId[0]) {
    return byId[0];
  }

  if (parsedCode) {
    const byCode = await fetchSupabaseJson<SupabaseEpisodeRow[]>(
      creds,
      `episodes?select=id,season,episode_number,title,air_date,runtime,imdb_rating,summary,podcast_url,youtube_url,thumbnail_url,thumbnail_public_id,watch_status&season=eq.${parsedCode.season}&episode_number=eq.${parsedCode.episodeNumber}&limit=1`
    );
    if (Array.isArray(byCode) && byCode[0]) {
      return byCode[0];
    }
  }

  return null;
}

async function renderLiveEpisodeResponse(
  request: Request,
  env: Env,
  creds: { url: string; anonKey: string },
  episode: SupabaseEpisodeRow,
  ctx?: WorkerExecutionContext
): Promise<Response> {
  const canonicalPath = buildEpisodeCanonicalPath(episode);
  const cache = getDefaultCache();
  const cacheKey = new Request(`${SITE_ORIGIN}${canonicalPath}`, { method: 'GET' });
  if (cache && request.method === 'GET') {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
  }

  const encodedId = encodeURIComponent(episode.id);
  const [reviewsData, cohostsData, transcriptsData, baseShellRes, routeAssetsMap] =
    await Promise.all([
      fetchSupabaseJson<Array<Record<string, unknown>>>(
        creds,
        `reviews?select=episode_id,cohost_id,rating,review,pull_quote,draft_source,updated_at,rating_terminology,rating_scale_max&episode_id=eq.${encodedId}`
      ),
      fetchSupabaseJson<Array<Record<string, unknown>>>(
        creds,
        'cohosts?select=id,name,role,bio,accent'
      ),
      fetchSupabaseJson<Array<Record<string, unknown>>>(
        creds,
        `episode_transcripts?select=episode_id,status,published_at,seo_description,word_count,intro,sections,plain_text&episode_id=eq.${encodedId}&status=eq.published&published_at=not.is.null&limit=1`
      ),
      env.ASSETS.fetch(new Request(new URL('/', request.url).toString(), { method: 'GET' })),
      fetchRouteAssetsMap(request, env),
    ]);

  const templateHtml = await baseShellRes.text();
  const transcript =
    Array.isArray(transcriptsData) &&
    transcriptsData[0] &&
    Array.isArray(transcriptsData[0].sections) &&
    transcriptsData[0].sections.length > 0
      ? transcriptsData[0]
      : null;

  const enrichedEpisode: SupabaseEpisodeRow = {
    ...episode,
    reviews: Array.isArray(reviewsData) ? reviewsData : [],
  };

  const metadata = buildEpisodePageMetadata(enrichedEpisode, transcript);
  const jsonLd = buildEpisodeJsonLd(enrichedEpisode, transcript);
  const bodyMarkup = renderEdgeEpisodeBodyHtml({
    episode: enrichedEpisode,
    transcript,
    cohosts: Array.isArray(cohostsData) ? cohostsData : [],
  });

  const finalHtml = assemblePrerenderedHtml({
    templateHtml,
    metadata,
    jsonLd,
    bodyMarkup,
    _episodeId: episode.id,
    isFixture: false,
    routeAssets: routeAssetsMap.prerenderedReview || null,
  });

  const response = new Response(request.method === 'HEAD' ? null : finalHtml, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600',
    },
  });

  if (cache && ctx && request.method === 'GET') {
    ctx.waitUntil(cache.put(cacheKey, response.clone()));
  }

  return response;
}

async function handleReviewsIndexRequest(
  request: Request,
  env: Env,
  ctx?: WorkerExecutionContext
): Promise<Response> {
  const cache = getDefaultCache();
  const cacheKey = new Request(`${SITE_ORIGIN}/reviews`, { method: 'GET' });
  if (cache && request.method === 'GET') {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
  }

  const creds = getSupabaseCredentials(env);
  if (creds) {
    const [cohosts, episodes, reviews, configRows, baseShellRes, routeAssetsMap] =
      await Promise.all([
        fetchSupabaseJson<Array<Record<string, unknown>>>(
          creds,
          'cohosts?select=id,name,role,bio,accent'
        ),
        fetchSupabaseJson<SupabaseEpisodeRow[]>(
          creds,
          'episodes?select=id,season,episode_number,title,air_date,runtime,imdb_rating,summary,cast,guest_stars,writers,director,facts,watch_status,podcast_url,youtube_url,transcript_notes,thumbnail_public_id,thumbnail_url,thumbnail_status,thumbnail_error'
        ),
        fetchSupabaseJson<Array<Record<string, unknown>>>(
          creds,
          'reviews?select=episode_id,cohost_id,rating,review,pull_quote,draft_source,updated_at,rating_terminology,rating_scale_max'
        ),
        fetchSupabaseJson<Array<Record<string, unknown>>>(
          creds,
          'config?select=rating_label,rating_max,show_name,subtitle&limit=1'
        ),
        env.ASSETS.fetch(new Request(new URL('/', request.url).toString(), { method: 'GET' })),
        fetchRouteAssetsMap(request, env),
      ]);

    if (
      Array.isArray(episodes) &&
      episodes.length > 0 &&
      Array.isArray(reviews) &&
      baseShellRes.ok
    ) {
      const templateHtml = await baseShellRes.text();
      const html = assembleReviewsIndexHtml({
        templateHtml,
        episodes,
        reviews,
        cohosts: Array.isArray(cohosts) ? cohosts : [],
        config: Array.isArray(configRows) && configRows[0] ? configRows[0] : null,
        routeAssets: routeAssetsMap.reviews || null,
      });

      const response = new Response(request.method === 'HEAD' ? null : html, {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600',
        },
      });

      if (cache && ctx && request.method === 'GET') {
        ctx.waitUntil(cache.put(cacheKey, response.clone()));
      }

      return response;
    }
  }

  return env.ASSETS.fetch(request);
}

async function handleReviewsRequest(
  request: Request,
  env: Env,
  url: URL,
  ctx?: WorkerExecutionContext
): Promise<Response> {
  if (url.pathname === '/reviews/') {
    return makeRedirect(`${SITE_ORIGIN}/reviews${url.search}`, 301);
  }

  if (url.pathname === '/reviews') {
    return handleReviewsIndexRequest(request, env, ctx);
  }

  if (url.pathname.startsWith('/reviews/season/') || url.pathname.startsWith('/reviews/host/')) {
    const isSeasonRoute = /^\/reviews\/season\/\d+(\/)?$/i.test(url.pathname);
    const isHostRoute = /^\/reviews\/host\/[^/]+(\/)?$/i.test(url.pathname);
    if (isSeasonRoute || isHostRoute) {
      if (isHostRoute) {
        const rawHost = url.pathname.slice('/reviews/host/'.length).replace(/\/$/, '');
        try {
          const decodedHost = decodeURIComponent(rawHost).trim();
          if (!decodedHost || decodedHost.includes('/')) {
            return fetchSpaShell(request, env, 404, 'noindex');
          }
        } catch {
          return fetchSpaShell(request, env, 404, 'noindex');
        }
      }
      if (url.pathname.endsWith('/')) {
        const stripped = url.pathname.slice(0, -1);
        return makeRedirect(`${SITE_ORIGIN}${stripped}${url.search}`, 301);
      }
      return fetchSpaShell(request, env, 200, 'noindex, follow');
    }
    return fetchSpaShell(request, env, 404, 'noindex');
  }

  const rawRest = url.pathname.slice('/reviews/'.length);
  const hasTrailingSlash = rawRest.endsWith('/');
  const cleanRest = hasTrailingSlash ? rawRest.slice(0, -1) : rawRest;

  // Nested unknown paths under /reviews/... should return true 404
  if (!cleanRest || cleanRest.includes('/')) {
    return fetchSpaShell(request, env, 404, 'noindex');
  }

  let decodedSegment: string;
  try {
    decodedSegment = decodeURIComponent(cleanRest).trim();
  } catch {
    return fetchSpaShell(request, env, 404, 'noindex');
  }

  const normalizedSegment = decodedSegment.toLowerCase();

  // 1. Fast path against build-time prerendered manifest
  if (CANONICAL_SLUGS.has(normalizedSegment)) {
    if (hasTrailingSlash || decodedSegment !== normalizedSegment) {
      return makeRedirect(`${SITE_ORIGIN}/reviews/${normalizedSegment}${url.search}`, 301);
    }
    return env.ASSETS.fetch(request);
  }

  const mappedById = ID_TO_CANONICAL_SLUG.get(normalizedSegment);
  if (mappedById) {
    return makeRedirect(`${SITE_ORIGIN}/reviews/${mappedById}${url.search}`, 301);
  }

  const parsedCode = parseEpisodeCodeFromSlug(normalizedSegment);
  if (parsedCode) {
    const mappedByCode = CODE_TO_CANONICAL_SLUG.get(
      `${parsedCode.season}:${parsedCode.episodeNumber}`
    );
    if (mappedByCode) {
      return makeRedirect(`${SITE_ORIGIN}/reviews/${mappedByCode}${url.search}`, 301);
    }
  }

  // 2. Dynamic Supabase fallback for newly published episodes between deploys
  const creds = getSupabaseCredentials(env);
  if (creds) {
    const liveEpisode = await lookupLiveEpisode(creds, normalizedSegment);
    if (liveEpisode) {
      if (!liveEpisode.watch_status || liveEpisode.watch_status === 'published') {
        const canonicalSlug = buildEpisodeSlug(liveEpisode);
        if (
          normalizedSegment !== canonicalSlug ||
          hasTrailingSlash ||
          decodedSegment !== normalizedSegment
        ) {
          return makeRedirect(`${SITE_ORIGIN}/reviews/${canonicalSlug}${url.search}`, 301);
        }
        return renderLiveEpisodeResponse(request, env, creds, liveEpisode, ctx);
      }
      // Episode exists in DB but is not published yet (backlog/watched/recorded)
      return fetchSpaShell(request, env, 200, 'noindex, nofollow');
    }
  }

  // 3. Unknown episode route: return true 404 with SPA shell (prevents soft-404s)
  return fetchSpaShell(request, env, 404, 'noindex');
}

export default {
  async fetch(request: Request, env: Env, ctx?: WorkerExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    // Belt-and-suspenders host & HTTPS canonicalization (alongside Cloudflare Dynamic Redirect Rule)
    if (
      url.hostname === 'www.familyguyguys.com' ||
      (url.protocol === 'http:' && url.hostname === 'familyguyguys.com')
    ) {
      return makeRedirect(`${SITE_ORIGIN}${url.pathname}${url.search}`, 301);
    }

    if (
      url.pathname === '/_spa-shell.html' ||
      url.pathname === '/_spa-shell' ||
      url.pathname === '/_route-assets.json'
    ) {
      return fetchSpaShell(request, env, 404, 'noindex');
    }

    if (
      (request.method === 'GET' || request.method === 'HEAD') &&
      (url.pathname === '/home' || url.pathname === '/home/')
    ) {
      return makeRedirect(`${SITE_ORIGIN}/${url.search}`, 301);
    }

    if (
      (request.method === 'GET' || request.method === 'HEAD') &&
      url.pathname === '/sitemap.xml'
    ) {
      return handleSitemapRequest(request, env, ctx);
    }

    if (request.method === 'GET' || request.method === 'HEAD') {
      const hasTrailingSlash = url.pathname.length > 1 && url.pathname.endsWith('/');
      const strippedPath = hasTrailingSlash ? url.pathname.slice(0, -1) : url.pathname;
      if (STATIC_HTML_ROUTES.has(strippedPath)) {
        if (hasTrailingSlash) {
          return makeRedirect(`${SITE_ORIGIN}${strippedPath}${url.search}`, 301);
        }
        const assetRes = await env.ASSETS.fetch(request);
        if (assetRes.status === 404) {
          return fetchSpaShell(request, env, 200);
        }
        return assetRes;
      }
    }

    if (
      (request.method === 'GET' || request.method === 'HEAD') &&
      (url.pathname === '/prep' || url.pathname.startsWith('/prep/'))
    ) {
      const cleanPrepPath =
        url.pathname.length > 1 && url.pathname.endsWith('/')
          ? url.pathname.slice(0, -1)
          : url.pathname;
      const isValidPrepPath =
        cleanPrepPath === '/prep' ||
        /^\/prep\/[^/]+$/i.test(cleanPrepPath) ||
        /^\/prep\/[^/]+\/dashboard$/i.test(cleanPrepPath);
      return fetchSpaShell(request, env, isValidPrepPath ? 200 : 404, 'noindex, nofollow');
    }

    if (
      (request.method === 'GET' || request.method === 'HEAD') &&
      url.pathname.startsWith('/reviews')
    ) {
      return handleReviewsRequest(request, env, url, ctx);
    }

    const assetRes = await env.ASSETS.fetch(request);
    if (assetRes.status === 404 && (request.method === 'GET' || request.method === 'HEAD')) {
      return fetchSpaShell(request, env, 404, 'noindex');
    }
    return assetRes;
  },
};
