/**
 * reviews-index-html.js — Pure-ESM HTML & bootstrap data assembler for /reviews.
 * Used by both build-time prerender-reviews.js and Cloudflare Worker edge rendering.
 * Zero Node-only dependencies.
 */
import {
  SITE_ORIGIN,
  buildEpisodeCanonicalPath,
  formatEpisodeCodeDisplay,
} from './episode-slug.js';
import { injectHeadAssets } from './vite-manifest.js';
import { optimizeCloudinaryUrl } from './cloudinary-url.js';

export const REVIEWS_INDEX_TITLE = 'Episode Reviews — Family Guy Guys Podcast';
export const REVIEWS_INDEX_DESCRIPTION =
  'Episode reviews, host ratings, and full spoken podcast transcripts for every Family Guy episode reviewed by Collin, Tyler, and Jason.';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function serializeSafeJsonScript(data) {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function isPublishedEpisode(ep) {
  const status = ep?.watch_status ?? ep?.watchStatus;
  return !status || status === 'published';
}

function sortPublishedNewestFirst(episodes) {
  return (Array.isArray(episodes) ? episodes : [])
    .filter(isPublishedEpisode)
    .slice()
    .sort(
      (a, b) =>
        (b.season || 0) - (a.season || 0) ||
        (b.episode_number ?? b.episodeNumber ?? 0) - (a.episode_number ?? a.episodeNumber ?? 0)
    );
}

export function buildReviewsIndexJsonLd(publishedEpisodes = []) {
  const list = Array.isArray(publishedEpisodes) ? publishedEpisodes : [];
  return {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    '@id': `${SITE_ORIGIN}/reviews#webpage`,
    url: `${SITE_ORIGIN}/reviews`,
    name: 'Family Guy Guys Episode Reviews & Transcripts',
    description: REVIEWS_INDEX_DESCRIPTION,
    isPartOf: {
      '@type': 'WebSite',
      name: 'Family Guy Guys',
      url: SITE_ORIGIN,
    },
    mainEntity: {
      '@type': 'ItemList',
      numberOfItems: list.length,
      itemListElement: list.map((ep, idx) => {
        const code = formatEpisodeCodeDisplay(ep.season, ep.episode_number ?? ep.episodeNumber);
        const title = ep.title || 'Untitled Episode';
        const href = buildEpisodeCanonicalPath(ep);
        return {
          '@type': 'ListItem',
          position: idx + 1,
          name: `${code}: ${title}`,
          url: `${SITE_ORIGIN}${href}`,
        };
      }),
    },
  };
}

export function normalizeReviewsBootstrapPayload({
  episodes = [],
  reviews = null,
  cohosts = [],
  config = null,
} = {}) {
  const rawEpisodes = Array.isArray(episodes) ? episodes : [];

  const normalizedEpisodes = rawEpisodes.map((ep) => ({
    id: ep.id,
    season: ep.season ?? 1,
    episode_number: ep.episode_number ?? ep.episodeNumber ?? 1,
    title: ep.title ?? '',
    air_date: ep.air_date ?? ep.airDate ?? '',
    runtime: ep.runtime ?? '',
    imdb_rating: ep.imdb_rating ?? ep.imdbRating ?? '',
    summary: ep.summary ?? '',
    cast: Array.isArray(ep.cast) ? ep.cast : [],
    guest_stars: Array.isArray(ep.guest_stars)
      ? ep.guest_stars
      : Array.isArray(ep.guestStars)
        ? ep.guestStars
        : [],
    writers: Array.isArray(ep.writers) ? ep.writers : [],
    director: ep.director ?? '',
    facts: Array.isArray(ep.facts) ? ep.facts : [],
    watch_status: ep.watch_status ?? ep.watchStatus ?? 'published',
    podcast_url: ep.podcast_url ?? ep.podcastUrl ?? '',
    youtube_url: ep.youtube_url ?? ep.youtubeUrl ?? '',
    transcript_notes: ep.transcript_notes ?? ep.transcriptNotes ?? '',
    thumbnail_public_id: ep.thumbnail_public_id ?? ep.thumbnailPublicId ?? null,
    thumbnail_url: ep.thumbnail_url ?? ep.thumbnailUrl ?? null,
    thumbnail_status: ep.thumbnail_status ?? ep.thumbnailStatus ?? 'pending',
    thumbnail_error: ep.thumbnail_error ?? ep.thumbnailError ?? null,
  }));

  let normalizedReviews;
  if (Array.isArray(reviews)) {
    normalizedReviews = reviews.map((rev) => ({
      episode_id: rev.episode_id ?? rev.episodeId ?? '',
      cohost_id: rev.cohost_id ?? rev.cohostId ?? '',
      rating: rev.rating ?? null,
      review: rev.review ?? '',
      pull_quote: rev.pull_quote ?? rev.pullQuote ?? null,
      draft_source: rev.draft_source ?? rev.draftSource ?? null,
      updated_at: rev.updated_at ?? rev.updatedAt ?? null,
      rating_terminology: rev.rating_terminology ?? rev.ratingTerminology ?? null,
      rating_scale_max: rev.rating_scale_max ?? rev.ratingScaleMax ?? null,
    }));
  } else {
    normalizedReviews = [];
    for (const ep of rawEpisodes) {
      if (!Array.isArray(ep.reviews)) continue;
      for (const rev of ep.reviews) {
        normalizedReviews.push({
          episode_id: rev.episode_id ?? rev.episodeId ?? ep.id ?? '',
          cohost_id: rev.cohost_id ?? rev.cohostId ?? '',
          rating: rev.rating ?? null,
          review: rev.review ?? '',
          pull_quote: rev.pull_quote ?? rev.pullQuote ?? null,
          draft_source: rev.draft_source ?? rev.draftSource ?? null,
          updated_at: rev.updated_at ?? rev.updatedAt ?? null,
          rating_terminology: rev.rating_terminology ?? rev.ratingTerminology ?? null,
          rating_scale_max: rev.rating_scale_max ?? rev.ratingScaleMax ?? null,
        });
      }
    }
  }

  const normalizedCohosts = (Array.isArray(cohosts) ? cohosts : []).map((host) => ({
    id: host.id,
    name: host.name ?? '',
    role: host.role ?? 'Host',
    bio: host.bio ?? '',
    accent: host.accent ?? '',
  }));

  const normalizedConfig = config
    ? {
        rating_label: config.rating_label ?? 'Quahogs',
        rating_max: config.rating_max ?? 5,
        show_name: config.show_name ?? 'Family Guy Guys',
        subtitle:
          config.subtitle ??
          'Join Collin, Tyler, and Jason as they watch and review every single episode of Family Guy in chronological order.',
      }
    : null;

  return {
    episodes: normalizedEpisodes,
    reviews: normalizedReviews,
    cohosts: normalizedCohosts,
    config: normalizedConfig,
  };
}

export function assembleReviewsIndexHtml({
  templateHtml,
  episodes = [],
  reviews = null,
  cohosts = [],
  config = null,
  routeAssets = null,
}) {
  const publishedEpisodes = sortPublishedNewestFirst(episodes);

  const catalogItemsHtml = publishedEpisodes
    .map((ep) => {
      const code = formatEpisodeCodeDisplay(ep.season, ep.episode_number ?? ep.episodeNumber);
      const href = buildEpisodeCanonicalPath(ep);
      const titleText = escapeHtml(ep.title || 'Untitled Episode');
      const summaryText = ep.summary ? `<p>${escapeHtml(ep.summary)}</p>` : '';
      return `          <li><a href="${escapeHtml(href)}">${escapeHtml(code)}: ${titleText}</a>${summaryText}</li>`;
    })
    .join('\n');

  const reviewsStaticMarkup = `<div id="review-app">
        <section class="static-reviews-index" style="max-width:960px;margin:0 auto;padding:2rem 1rem;">
          <h1>Family Guy Guys Episode Reviews &amp; Transcripts</h1>
          <p>Browse chronological reviews, host ratings, and transcripts for every reviewed episode of Family Guy.</p>
          <ul>
${catalogItemsHtml}
          </ul>
        </section>
      </div>`;

  const bootstrapPayload = normalizeReviewsBootstrapPayload({
    episodes,
    reviews,
    cohosts,
    config,
  });
  const bootstrapScript = `<script id="__FGG_REVIEWS_DATA__" type="application/json">${serializeSafeJsonScript(bootstrapPayload)}</script>`;

  const jsonLd = buildReviewsIndexJsonLd(publishedEpisodes);
  const safeJsonLd = JSON.stringify(jsonLd, null, 2).replace(/</g, '\\u003c');
  const jsonLdScript = `<script type="application/ld+json" id="reviews-jsonld">\n${safeJsonLd}\n</script>`;

  const escapedDesc = escapeHtml(REVIEWS_INDEX_DESCRIPTION);
  const escapedTitle = escapeHtml(REVIEWS_INDEX_TITLE);

  let html = templateHtml
    .replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapedTitle}</title>`)
    .replace(/<meta name="description"[^>]*>/gi, '')
    .replace(/<link rel="canonical"[^>]*>/gi, '')
    .replace(/<meta property="og:[^"]*"[^>]*>/gi, '')
    .replace(/<meta name="twitter:[^"]*"[^>]*>/gi, '')
    .replace(/<meta property="twitter:[^"]*"[^>]*>/gi, '')
    .replace(/<script\b[^>]*type="application\/ld\+json"[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<script\b[^>]*id="__FGG_REVIEWS_DATA__"[^>]*>[\s\S]*?<\/script>/gi, '');

  const headInjects = [
    `<link rel="canonical" href="${SITE_ORIGIN}/reviews">`,
    `<meta name="description" content="${escapedDesc}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:url" content="${SITE_ORIGIN}/reviews">`,
    `<meta property="og:title" content="${escapedTitle}">`,
    `<meta property="og:description" content="${escapedDesc}">`,
    `<meta property="og:image" content="${SITE_ORIGIN}/hero-1200w.webp">`,
    `<meta property="og:site_name" content="Family Guy Guys">`,
    `<meta property="twitter:card" content="summary_large_image">`,
    `<meta property="twitter:url" content="${SITE_ORIGIN}/reviews">`,
    `<meta property="twitter:title" content="${escapedTitle}">`,
    `<meta property="twitter:description" content="${escapedDesc}">`,
    `<meta property="twitter:image" content="${SITE_ORIGIN}/hero-1200w.webp">`,
    jsonLdScript,
  ];

  html = html
    .replace('</head>', `  ${headInjects.join('\n  ')}\n</head>`)
    .replace('id="nav-home" class="active"', 'id="nav-home"')
    .replace('id="nav-reviews"', 'id="nav-reviews" class="active"');

  if (routeAssets) {
    const firstEp = publishedEpisodes[0];
    const firstThumbRaw = firstEp?.thumbnail_url ?? firstEp?.thumbnailUrl ?? '';
    const firstThumbStatus = firstEp?.thumbnail_status ?? firstEp?.thumbnailStatus ?? 'pending';
    const hasCustomThumb =
      firstThumbRaw &&
      (firstThumbStatus === 'uploaded' ||
        firstThumbStatus === 'manual' ||
        !firstEp?.thumbnail_status);
    const imagePreloads = hasCustomThumb ? [optimizeCloudinaryUrl(firstThumbRaw, 480)] : [];
    html = injectHeadAssets(html, {
      ...routeAssets,
      imagePreloads: [...(routeAssets.imagePreloads || []), ...imagePreloads],
    });
  }

  if (/<main\b[^>]*>[\s\S]*?<\/main>/i.test(html)) {
    html = html.replace(
      /<main\b[^>]*>[\s\S]*?<\/main>/i,
      `<main>\n  <div class="page active" id="page-reviews" style="display:block;">\n    <div class="page-content halftone-bg" style="min-height:100vh;">\n      ${reviewsStaticMarkup}\n    </div>\n    ${bootstrapScript}\n  </div>\n  </main>`
    );
  } else {
    html = html
      .replace(
        'id="page-home" class="page active"',
        'id="page-home" class="page" style="display:none;"'
      )
      .replace(
        'id="page-reviews" class="page"',
        'id="page-reviews" class="page active" style="display:block;"'
      )
      .replace('<div id="review-app"></div>', `${reviewsStaticMarkup}\n    ${bootstrapScript}`);
  }

  return html;
}
