/**
 * sitemap.js — Shared XML sitemap generator for build-time fallback and Cloudflare Worker.
 */
import { SITE_ORIGIN, buildEpisodeCanonicalPath } from './episode-slug.js';

export const STATIC_SITEMAP_ROUTES = [
  { path: '/', changefreq: 'weekly', priority: '1.0' },
  { path: '/reviews', changefreq: 'weekly', priority: '0.9' },
  { path: '/episodes', changefreq: 'weekly', priority: '0.8' },
  { path: '/glossary', changefreq: 'monthly', priority: '0.8' },
  { path: '/headers-gaggs', changefreq: 'monthly', priority: '0.7' },
  { path: '/contact', changefreq: 'yearly', priority: '0.5' },
];

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function formatLastmod(rawDate) {
  if (!rawDate || typeof rawDate !== 'string') return null;
  const parsed = new Date(rawDate);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString().slice(0, 10);
}

export function buildSitemapXml(episodes = [], siteUrl = SITE_ORIGIN) {
  const baseUrl = String(siteUrl || SITE_ORIGIN).replace(/\/+$/, '');
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ];

  for (const route of STATIC_SITEMAP_ROUTES) {
    lines.push('  <url>');
    lines.push(`    <loc>${escapeXml(`${baseUrl}${route.path}`)}</loc>`);
    if (route.changefreq) {
      lines.push(`    <changefreq>${route.changefreq}</changefreq>`);
    }
    if (route.priority) {
      lines.push(`    <priority>${route.priority}</priority>`);
    }
    lines.push('  </url>');
  }

  const publishedEpisodes = (Array.isArray(episodes) ? episodes : [])
    .filter(
      (ep) =>
        ep &&
        typeof ep.id === 'string' &&
        /^[a-z0-9_-]+$/i.test(ep.id) &&
        (!ep.watch_status || ep.watch_status === 'published')
    )
    .slice()
    .sort(
      (a, b) =>
        (Number(a.season) || 0) - (Number(b.season) || 0) ||
        (Number(a.episode_number ?? a.episodeNumber) || 0) -
          (Number(b.episode_number ?? b.episodeNumber) || 0)
    );

  for (const ep of publishedEpisodes) {
    const loc = `${baseUrl}${buildEpisodeCanonicalPath(ep)}`;
    const lastmod = formatLastmod(ep.updated_at || ep.created_at || ep.air_date || ep.airDate);
    lines.push('  <url>');
    lines.push(`    <loc>${escapeXml(loc)}</loc>`);
    if (lastmod) {
      lines.push(`    <lastmod>${lastmod}</lastmod>`);
    }
    lines.push('    <changefreq>monthly</changefreq>');
    lines.push('    <priority>0.8</priority>');
    lines.push('  </url>');
  }

  lines.push('</urlset>');
  return lines.join('\n') + '\n';
}
