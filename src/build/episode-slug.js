/**
 * episode-slug.js — Shared canonical slug, path, and URL builders for episode review pages.
 * Pure ESM with zero Node-only dependencies so it runs in Node build scripts,
 * Vite client bundles, and Cloudflare Workers.
 */

export const SITE_ORIGIN = 'https://familyguyguys.com';

export function slugifyTitle(title) {
  if (!title || typeof title !== 'string') return '';
  return title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’\u2018\u2019]/g, '')
    .replace(/(?<=\d),(?=\d)/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function buildEpisodeSlug(episode) {
  const epId = String(episode?.id || '')
    .trim()
    .toLowerCase();
  if (!epId) return '';
  const titleSlug = slugifyTitle(episode?.title);
  return titleSlug ? `${epId}-${titleSlug}` : epId;
}

export function formatEpisodeCodeDisplay(season, episodeNumber) {
  const s = String(season ?? 1).padStart(2, '0');
  const e = String(episodeNumber ?? 1).padStart(2, '0');
  return `S${s}E${e}`;
}

export function buildEpisodeCanonicalPath(episode) {
  const slug = buildEpisodeSlug(episode);
  return slug ? `/reviews/${slug}` : '/reviews';
}

export function buildEpisodeCanonicalUrl(episode) {
  return `${SITE_ORIGIN}${buildEpisodeCanonicalPath(episode)}`;
}

export function parseEpisodeCodeFromSlug(segment) {
  if (!segment || typeof segment !== 'string') return null;
  const match = segment.trim().match(/^s0*(\d+)e0*(\d+)(?:-|$)/i);
  if (!match) return null;
  return {
    season: Number(match[1]),
    episodeNumber: Number(match[2]),
  };
}
