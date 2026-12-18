/**
 * prerender-pages.js — Static HTML prerender generator for /episodes, /headers-gaggs,
 * /contact, and /guest so each route serves a self-canonical HTML document with unique
 * metadata, Schema.org JSON-LD, and crawlable content without hidden sibling pages.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import * as cheerio from 'cheerio';
import {
  SITE_ORIGIN,
  buildEpisodeCanonicalPath,
  formatEpisodeCodeDisplay,
} from '../build/episode-slug.js';
import { buildRouteAssetsMap, injectHeadAssets } from '../build/vite-manifest.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_OG_IMAGE = `${SITE_ORIGIN}/hero-1200w.webp`;

export const STATIC_PAGE_CONFIGS = [
  {
    dirName: 'episodes',
    pageId: 'page-episodes',
    navId: 'nav-episodes',
    url: `${SITE_ORIGIN}/episodes`,
    title: 'Episode Feed — Family Guy Guys',
    description:
      'Stream every published episode of the Family Guy Guys chronological rewatch podcast, with direct links to full host reviews and transcripts.',
    schemaType: 'CollectionPage',
    schemaName: 'Episode Feed — Family Guy Guys',
  },
  {
    dirName: 'headers-gaggs',
    pageId: 'page-headers-gaggs',
    navId: null,
    url: `${SITE_ORIGIN}/headers-gaggs`,
    title: 'The Headers-Gaggs Test — Family Guy Guys',
    description:
      'Take the official Family Guy Guys Headers-Gaggs Personality Evaluation to discover whether you are a Structurehead, a Gagger, or somewhere in between.',
    schemaType: 'WebPage',
    schemaName: 'The Headers-Gaggs Personality Evaluation',
  },
  {
    dirName: 'contact',
    pageId: 'page-contact',
    navId: 'nav-contact',
    url: `${SITE_ORIGIN}/contact`,
    title: 'Contact Us — Family Guy Guys',
    description:
      'Send listener mail, continuity catches, or questionable Family Guy takes to Collin, Tyler, and Jason at Family Guy Guys.',
    schemaType: 'ContactPage',
    schemaName: 'Contact Us — Family Guy Guys',
  },
  {
    dirName: 'guest',
    pageId: 'page-guest',
    navId: null,
    url: `${SITE_ORIGIN}/guest`,
    title: 'Be Our Guest — Family Guy Guys',
    description:
      'Guest information, recording details, format logistics, and booking for Family Guy Guys — a chronological Family Guy comedy rewatch podcast.',
    schemaType: 'WebPage',
    schemaName: 'Be Our Guest — Family Guy Guys',
  },
];

function extractYoutubeThumbnailMq(youtubeUrl) {
  if (!youtubeUrl || typeof youtubeUrl !== 'string') return null;
  try {
    const url = new URL(youtubeUrl.trim());
    const hostname = url.hostname.replace(/^(www\.|m\.)/, '').toLowerCase();
    let videoId = null;
    if (hostname === 'youtu.be') {
      videoId = url.pathname.slice(1).split('/')[0] || null;
    } else if (hostname === 'youtube.com') {
      if (url.pathname === '/watch') videoId = url.searchParams.get('v');
      else if (url.pathname.startsWith('/shorts/') || url.pathname.startsWith('/embed/')) {
        videoId = url.pathname.split('/')[2] || null;
      }
    }
    const cleanId = videoId ? videoId.trim() : '';
    if (!/^[a-zA-Z0-9_-]{11}$/.test(cleanId)) return null;
    return `https://i.ytimg.com/vi/${cleanId}/mqdefault.jpg`;
  } catch {
    return null;
  }
}

function getPrerenderEpisodeSig(ep) {
  return `${ep.id || ''}:${ep.title || ''}:${ep.youtube_url || ''}:${ep.reviews?.length || 0}`;
}

function buildPrerenderedEpisodeCard($, ep, isFeatured = false, index = 0) {
  const safeYtUrl =
    typeof ep.youtube_url === 'string' && ep.youtube_url.trim().startsWith('https://')
      ? ep.youtube_url.trim()
      : null;
  const safeReviewUrl = ep.href || buildEpisodeCanonicalPath(ep);
  const hasYoutube = Boolean(safeYtUrl);
  const hasReviews = Boolean(ep.reviews && ep.reviews.length > 0);
  const isBoth = hasYoutube && hasReviews;

  const $card = isBoth ? $('<div>') : $('<a>');
  $card.addClass(
    isFeatured ? 'episode-card-featured' : isBoth ? 'ep-row' : 'ep-row ep-row-clickable'
  );
  if (isBoth) {
    $card.css('cursor', 'default');
  } else if (hasYoutube) {
    $card.attr('href', safeYtUrl).attr('target', '_blank').attr('rel', 'noopener noreferrer');
  } else if (safeReviewUrl) {
    $card.attr('href', safeReviewUrl);
  }

  const epNumStr = String(ep.episode_number ?? 1).padStart(3, '0');
  const thumbSrc =
    extractYoutubeThumbnailMq(safeYtUrl) || '/assets/default-podcast-episode-thumbnail.webp';

  const $thumbWrap = $('<div>');
  if (isFeatured) $thumbWrap.addClass('episode-thumb-featured');

  const $img = $('<img>')
    .attr('src', thumbSrc)
    .attr('alt', `Family Guy Guys YouTube thumbnail — Episode #${epNumStr}: ${ep.title || ''}`)
    .attr('width', isFeatured ? '160' : '180')
    .attr('height', isFeatured ? '90' : '101')
    .attr('loading', isFeatured || index < 3 ? 'eager' : 'lazy')
    .attr('decoding', 'async');
  if (!isFeatured) $img.addClass('ep-thumb');
  $thumbWrap.append($img);

  const $meta = $('<div>').addClass(isFeatured ? 'episode-meta' : 'ep-info');
  $meta.append(
    $('<div>')
      .addClass(isFeatured ? 'episode-number' : 'ep-num')
      .text(`Episode #${epNumStr}`)
  );
  $meta.append(
    $('<div>')
      .addClass(isFeatured ? 'episode-title' : 'ep-title')
      .text(ep.title || '')
  );
  $meta.append(
    $('<div>')
      .addClass(isFeatured ? 'episode-desc' : 'ep-desc')
      .text(ep.summary || '')
  );

  if (isBoth) {
    const $actions = $('<div>').addClass('ep-actions');
    if (safeYtUrl) {
      $actions.append(
        $('<a>')
          .attr('href', safeYtUrl)
          .attr('target', '_blank')
          .attr('rel', 'noopener noreferrer')
          .addClass('ep-action-btn watch')
          .text('Watch Video')
      );
    }
    if (safeReviewUrl) {
      $actions.append(
        $('<a>').attr('href', safeReviewUrl).addClass('ep-action-btn review').text('Read Review')
      );
    }
    $meta.append($actions);
  }

  $card.append($thumbWrap).append($meta);
  return $card;
}

function collectEpisodeItems(outDir, rootDir, episodes) {
  if (Array.isArray(episodes) && episodes.length > 0) {
    return episodes
      .filter((ep) => !ep.watch_status || ep.watch_status === 'published')
      .slice()
      .sort(
        (a, b) =>
          (b.season || 0) - (a.season || 0) ||
          (b.episode_number ?? b.episodeNumber ?? 0) - (a.episode_number ?? a.episodeNumber ?? 0)
      )
      .map((ep) => ({
        id: ep.id,
        season: ep.season ?? 1,
        episode_number: ep.episode_number ?? ep.episodeNumber ?? 1,
        title: ep.title || 'Untitled Episode',
        youtube_url: ep.youtube_url ?? ep.youtubeUrl ?? '',
        reviews: Array.isArray(ep.reviews) ? ep.reviews : [],
        href: buildEpisodeCanonicalPath(ep),
        label: `${formatEpisodeCodeDisplay(ep.season, ep.episode_number ?? ep.episodeNumber)}: ${ep.title || 'Untitled Episode'}`,
        summary: ep.summary || '',
      }));
  }

  const reviewsIndexPath = path.resolve(outDir, 'reviews', 'index.html');
  if (fs.existsSync(reviewsIndexPath)) {
    const reviewsHtml = fs.readFileSync(reviewsIndexPath, 'utf8');
    const $r = cheerio.load(reviewsHtml);
    const bootstrapRaw = $r('#__FGG_REVIEWS_DATA__').html();
    if (bootstrapRaw) {
      try {
        const parsed = JSON.parse(bootstrapRaw);
        if (Array.isArray(parsed.episodes) && parsed.episodes.length > 0) {
          const reviewsByEp = new Map();
          for (const rev of parsed.reviews || []) {
            const epId = rev.episode_id;
            if (!epId) continue;
            if (!reviewsByEp.has(epId)) reviewsByEp.set(epId, []);
            reviewsByEp.get(epId).push(rev);
          }
          return parsed.episodes
            .filter((ep) => !ep.watch_status || ep.watch_status === 'published')
            .slice()
            .sort(
              (a, b) =>
                (b.season || 0) - (a.season || 0) ||
                (b.episode_number ?? 0) - (a.episode_number ?? 0)
            )
            .map((ep) => ({
              id: ep.id,
              season: ep.season ?? 1,
              episode_number: ep.episode_number ?? 1,
              title: ep.title || 'Untitled Episode',
              youtube_url: ep.youtube_url || '',
              reviews: reviewsByEp.get(ep.id) || [],
              href: buildEpisodeCanonicalPath(ep),
              label: `${formatEpisodeCodeDisplay(ep.season, ep.episode_number)}: ${ep.title || 'Untitled Episode'}`,
              summary: ep.summary || '',
            }));
        }
      } catch {
        // Fall through to static reviews DOM list
      }
    }

    const items = [];
    $r('.static-reviews-index ul li').each((_, el) => {
      const $li = $r(el);
      const $a = $li.find('a').first();
      const href = $a.attr('href');
      const label = $a.text().trim();
      const summary = $li.find('p').first().text().trim();
      if (href && label) {
        items.push({ href, label, summary, reviews: [{ id: 'static' }], episode_number: 1 });
      }
    });
    if (items.length > 0) return items;
  }

  const publishedModulePath = path.resolve(rootDir, 'src/data/publishedEpisodes.ts');
  if (fs.existsSync(publishedModulePath)) {
    const raw = fs.readFileSync(publishedModulePath, 'utf8');
    const items = [];
    const routePattern = /^\s*'([^']+)':\s*'([^']+)',/gm;
    let match;
    while ((match = routePattern.exec(raw)) !== null) {
      const [, id, slug] = match;
      items.push({
        id,
        href: `/reviews/${slug}`,
        label: id.toUpperCase(),
        summary: '',
        reviews: [{ id: 'static' }],
        episode_number: 1,
      });
    }
    if (items.length > 0) return items.reverse();
  }

  return [];
}

function buildStaticPageJsonLd(cfg) {
  return {
    '@context': 'https://schema.org',
    '@type': cfg.schemaType,
    '@id': `${cfg.url}#webpage`,
    url: cfg.url,
    name: cfg.schemaName,
    description: cfg.description,
    isPartOf: {
      '@type': 'WebSite',
      name: 'Family Guy Guys',
      url: SITE_ORIGIN,
    },
  };
}

export async function runStaticPagesPrerender({ templatePath, outDir, episodes } = {}) {
  const rootDir = path.resolve(__dirname, '../..');
  const resolvedOutDir = outDir || path.resolve(rootDir, 'dist');
  const resolvedTemplatePath = templatePath || path.resolve(resolvedOutDir, 'index.html');

  if (!fs.existsSync(resolvedTemplatePath)) {
    throw new Error(
      `prerender-pages: Base template not found at ${resolvedTemplatePath}. Please ensure 'vite build' runs before prerendering.`
    );
  }

  const templateHtml = fs.readFileSync(resolvedTemplatePath, 'utf8');
  let routeAssetsMap = {};
  const manifestPath = path.resolve(resolvedOutDir, '.vite/manifest.json');
  if (fs.existsSync(manifestPath)) {
    try {
      routeAssetsMap = buildRouteAssetsMap(JSON.parse(fs.readFileSync(manifestPath, 'utf8')));
    } catch {
      routeAssetsMap = {};
    }
  }
  const ROUTE_KEY_BY_DIR = {
    episodes: 'episodes',
    'headers-gaggs': 'headersGaggs',
    contact: 'contact',
    guest: 'guest',
  };

  const episodeItems = collectEpisodeItems(resolvedOutDir, rootDir, episodes);
  const generatedPaths = [];

  for (const cfg of STATIC_PAGE_CONFIGS) {
    const $ = cheerio.load(templateHtml);
    const $targetPage = $(`#${cfg.pageId}`);
    if ($targetPage.length === 0) {
      throw new Error(`prerender-pages: Target container #${cfg.pageId} not found in template.`);
    }

    // Populate static crawlable content for JS-hydrated sections
    if (cfg.dirName === 'episodes') {
      const $episodesList = $('#episodesList');
      if ($episodesList.length > 0 && episodeItems.length > 0) {
        $episodesList.empty();
        episodeItems.forEach((item, idx) => {
          $episodesList.append(buildPrerenderedEpisodeCard($, item, false, idx));
        });
        $episodesList.attr('data-episodes-sig', episodeItems.map(getPrerenderEpisodeSig).join('|'));
      }
    } else if (cfg.dirName === 'headers-gaggs') {
      const $hgApp = $('#headers-gaggs-app');
      if ($hgApp.length > 0) {
        const $section = $('<section>')
          .addClass('static-headers-gaggs')
          .css({ maxWidth: '760px', margin: '0 auto', padding: '3rem 1rem' });
        $section.append($('<h1>').text('The Headers-Gaggs Personality Evaluation'));
        $section.append(
          $('<p>').text(
            'Discover whether you watch Family Guy as a Structurehead — drawn to plot architecture, narrative coherence, and character arcs — or a Gagger, tuned for rapid-fire cutaways, absurdity, and pure joke density.'
          )
        );
        const $links = $('<p>');
        $links.append($('<a>').attr('href', '/glossary').text('Explore the Official Glossary'));
        $links.append(' · ');
        $links.append($('<a>').attr('href', '/reviews').text('Browse Episode Reviews'));
        $section.append($links);
        $hgApp.empty().append($section);
      }
    }

    // Activate only the target page and strip inactive sibling pages
    $('.page').removeClass('active');
    $targetPage.addClass('active').css('display', 'block');
    $('.page').not(`#${cfg.pageId}`).remove();

    // Synchronize active nav item
    $('.nav-links a').removeClass('active');
    if (cfg.navId) {
      $(`#${cfg.navId}`).addClass('active');
    }

    // Update <head> metadata cleanly
    $('title').text(cfg.title);
    $('meta[name="description"]').remove();
    $('link[rel="canonical"]').remove();
    $('meta[property^="og:"]').remove();
    $('meta[name^="twitter:"]').remove();
    $('meta[property^="twitter:"]').remove();
    $('script[type="application/ld+json"]').remove();

    const $head = $('head');
    $head.append($('<link>').attr('rel', 'canonical').attr('href', cfg.url));
    $head.append($('<meta>').attr('name', 'description').attr('content', cfg.description));
    $head.append($('<meta>').attr('property', 'og:type').attr('content', 'website'));
    $head.append($('<meta>').attr('property', 'og:url').attr('content', cfg.url));
    $head.append($('<meta>').attr('property', 'og:title').attr('content', cfg.title));
    $head.append($('<meta>').attr('property', 'og:description').attr('content', cfg.description));
    $head.append($('<meta>').attr('property', 'og:image').attr('content', DEFAULT_OG_IMAGE));
    $head.append($('<meta>').attr('property', 'og:site_name').attr('content', 'Family Guy Guys'));
    $head.append(
      $('<meta>').attr('property', 'twitter:card').attr('content', 'summary_large_image')
    );
    $head.append($('<meta>').attr('property', 'twitter:url').attr('content', cfg.url));
    $head.append($('<meta>').attr('property', 'twitter:title').attr('content', cfg.title));
    $head.append(
      $('<meta>').attr('property', 'twitter:description').attr('content', cfg.description)
    );
    $head.append($('<meta>').attr('property', 'twitter:image').attr('content', DEFAULT_OG_IMAGE));

    const jsonLd = buildStaticPageJsonLd(cfg);
    const safeJsonLd = JSON.stringify(jsonLd, null, 2).replace(/</g, '\\u003c');
    $head.append(
      `<script type="application/ld+json" id="${cfg.dirName}-jsonld">\n${safeJsonLd}\n</script>`
    );

    const pageDir = path.resolve(resolvedOutDir, cfg.dirName);
    fs.mkdirSync(pageDir, { recursive: true });
    const outFilePath = path.resolve(pageDir, 'index.html');
    const pageAssets = routeAssetsMap[ROUTE_KEY_BY_DIR[cfg.dirName]] || null;
    const finalPageHtml = pageAssets ? injectHeadAssets($.html(), pageAssets) : $.html();
    fs.writeFileSync(outFilePath, finalPageHtml, 'utf8');
    generatedPaths.push(outFilePath);
  }

  // Emit clean SPA shell for Worker-served client routes (/prep/*, /reviews/season/*, /reviews/host/*, 404s)
  const $spa = cheerio.load(templateHtml);
  $spa('.page').not('#page-reviews, #page-prep').remove();
  $spa('.page').removeClass('active').css('display', 'none');
  $spa('meta[name="robots"]').remove();
  $spa('head').append($spa('<meta>').attr('name', 'robots').attr('content', 'noindex, follow'));
  const spaShellPath = path.resolve(resolvedOutDir, '_spa-shell.html');
  fs.mkdirSync(resolvedOutDir, { recursive: true });
  const spaShellAssets = routeAssetsMap.reviews
    ? {
        css: routeAssetsMap.reviews.css,
        preconnects: routeAssetsMap.reviews.preconnects,
      }
    : null;
  const finalSpaHtml = spaShellAssets ? injectHeadAssets($spa.html(), spaShellAssets) : $spa.html();
  fs.writeFileSync(spaShellPath, finalSpaHtml, 'utf8');

  // Persist route asset manifest for Worker edge-rendering
  const routeAssetsPath = path.resolve(resolvedOutDir, '_route-assets.json');
  fs.writeFileSync(routeAssetsPath, JSON.stringify(routeAssetsMap), 'utf8');

  // Strip inactive sibling pages from homepage dist/index.html so / serves strictly one <h1>
  const $home = cheerio.load(templateHtml);
  if ($home('#page-home').length > 0) {
    $home('.page').removeClass('active');
    $home('#page-home').addClass('active').css('display', 'block');
    $home('.page').not('#page-home').remove();
    const $latestContainer = $home('#latest-episode-container');
    if ($latestContainer.length > 0 && episodeItems.length > 0) {
      $latestContainer.empty().append(buildPrerenderedEpisodeCard($home, episodeItems[0], true, 0));
      $latestContainer.attr('data-episode-sig', getPrerenderEpisodeSig(episodeItems[0]));
    }
  }
  const homePath = path.resolve(resolvedOutDir, 'index.html');
  const finalHomeHtml = routeAssetsMap.home
    ? injectHeadAssets($home.html(), routeAssetsMap.home)
    : $home.html();
  fs.writeFileSync(homePath, finalHomeHtml, 'utf8');

  console.log(
    `[prerender-pages] ✓ Successfully generated ${generatedPaths.length} static pages (${STATIC_PAGE_CONFIGS.map((c) => '/' + c.dirName).join(', ')}), clean index.html, and _spa-shell.html`
  );

  return { generatedPaths, homePath, spaShellPath };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runStaticPagesPrerender().catch((err) => {
    console.error('[prerender-pages] ✗ Fatal error during prerendering:', err.message);
    process.exit(1);
  });
}
