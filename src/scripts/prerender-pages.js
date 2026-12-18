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
        href: buildEpisodeCanonicalPath(ep),
        label: `${formatEpisodeCodeDisplay(ep.season, ep.episode_number ?? ep.episodeNumber)}: ${ep.title || 'Untitled Episode'}`,
        summary: ep.summary || '',
      }));
  }

  const reviewsIndexPath = path.resolve(outDir, 'reviews', 'index.html');
  if (fs.existsSync(reviewsIndexPath)) {
    const reviewsHtml = fs.readFileSync(reviewsIndexPath, 'utf8');
    const $r = cheerio.load(reviewsHtml);
    const items = [];
    $r('.static-reviews-index ul li').each((_, el) => {
      const $li = $r(el);
      const $a = $li.find('a').first();
      const href = $a.attr('href');
      const label = $a.text().trim();
      const summary = $li.find('p').first().text().trim();
      if (href && label) {
        items.push({ href, label, summary });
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
        href: `/reviews/${slug}`,
        label: id.toUpperCase(),
        summary: '',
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
        const $list = $('<ul>')
          .addClass('static-episodes-list')
          .css({ listStyle: 'none', padding: '0', margin: '0', display: 'grid', gap: '1rem' });
        for (const item of episodeItems) {
          const $li = $('<li>').css({
            background: '#fff',
            border: '2px solid #1a1a1a',
            borderRadius: '8px',
            padding: '1rem 1.25rem',
          });
          const $link = $('<a>')
            .attr('href', item.href)
            .css({ fontWeight: '700', color: '#1a1a1a', textDecoration: 'none' })
            .text(item.label);
          $li.append($link);
          if (item.summary) {
            $li.append($('<p>').css({ marginTop: '0.4rem', color: '#444' }).text(item.summary));
          }
          $list.append($li);
        }
        $episodesList.empty().append($list);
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
    $head.append($('<meta>').attr('property', 'twitter:card').attr('content', 'summary_large_image'));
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
    fs.writeFileSync(outFilePath, $.html(), 'utf8');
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
  fs.writeFileSync(spaShellPath, $spa.html(), 'utf8');

  // Strip inactive sibling pages from homepage dist/index.html so / serves strictly one <h1>
  const $home = cheerio.load(templateHtml);
  if ($home('#page-home').length > 0) {
    $home('.page').removeClass('active');
    $home('#page-home').addClass('active').css('display', 'block');
    $home('.page').not('#page-home').remove();
  }
  const homePath = path.resolve(resolvedOutDir, 'index.html');
  fs.writeFileSync(homePath, $home.html(), 'utf8');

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
