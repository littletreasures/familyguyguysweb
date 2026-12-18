/**
 * vite-manifest.js — Pure-ESM helpers to resolve Vite manifest CSS & JS modulepreload
 * entries and inject them into prerendered / edge-rendered HTML <head> blocks.
 * Zero Node-only dependencies so Cloudflare Worker can import injectHeadAssets safely.
 */

function escapeHtmlAttr(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeAssetHref(file) {
  if (!file || typeof file !== 'string') return '';
  return file.startsWith('/') ? file : `/${file}`;
}

/**
 * Recursively resolves deduplicated CSS and JS modulepreload hrefs for one or more
 * Vite manifest keys, walking transitive `imports` (excluding the base `index.html` script).
 */
export function resolveEntryAssets(manifest, entryKeys) {
  if (!manifest || typeof manifest !== 'object') {
    return { css: [], modulepreloads: [] };
  }

  const keys = Array.isArray(entryKeys) ? entryKeys : [entryKeys];
  const visited = new Set();
  const cssSet = new Set();
  const preloadSet = new Set();

  function visit(key) {
    if (!key || visited.has(key)) return;
    visited.add(key);

    const chunk = manifest[key];
    if (!chunk || typeof chunk !== 'object') return;

    if (Array.isArray(chunk.imports)) {
      for (const imp of chunk.imports) {
        visit(imp);
      }
    }

    if (Array.isArray(chunk.css)) {
      for (const cssFile of chunk.css) {
        const href = normalizeAssetHref(cssFile);
        if (href) cssSet.add(href);
      }
    }

    const fileHref = normalizeAssetHref(chunk.file);
    if (fileHref) {
      if (fileHref.endsWith('.css')) {
        cssSet.add(fileHref);
      } else if (fileHref.endsWith('.js') && key !== 'index.html') {
        preloadSet.add(fileHref);
      }
    }
  }

  for (const key of keys) {
    visit(key);
  }

  return {
    css: Array.from(cssSet),
    modulepreloads: Array.from(preloadSet),
  };
}

/**
 * Builds the complete per-route asset map from a parsed Vite `.vite/manifest.json`.
 */
export function buildRouteAssetsMap(manifest) {
  return {
    home: resolveEntryAssets(manifest, ['src/styles/home.css']),
    episodes: resolveEntryAssets(manifest, ['src/styles/episodes.css']),
    contact: resolveEntryAssets(manifest, ['src/styles/contact.css']),
    guest: resolveEntryAssets(manifest, ['src/styles/guest.css']),
    glossary: resolveEntryAssets(manifest, ['src/glossary/mount.tsx']),
    headersGaggs: resolveEntryAssets(manifest, [
      'src/styles/headers-gaggs.css',
      'src/headers-gaggs/mount.tsx',
    ]),
    reviews: {
      ...resolveEntryAssets(manifest, ['src/reviews/mount.jsx']),
      preconnects: ['https://res.cloudinary.com'],
    },
    prerenderedReview: {
      ...resolveEntryAssets(manifest, ['src/styles/prerendered-review.css']),
      preconnects: ['https://res.cloudinary.com'],
    },
  };
}

/**
 * Idempotently injects stylesheet, modulepreload, preconnect, and image preload links
 * before </head>.
 */
export function injectHeadAssets(html, assets = {}) {
  if (typeof html !== 'string' || !assets || typeof assets !== 'object') {
    return html;
  }

  const tags = [];

  if (Array.isArray(assets.preconnects)) {
    for (const origin of assets.preconnects) {
      if (!origin) continue;
      const escaped = escapeHtmlAttr(origin);
      if (!html.includes(`href="${escaped}"`)) {
        tags.push(`<link rel="preconnect" href="${escaped}" crossorigin>`);
      }
    }
  }

  if (Array.isArray(assets.css)) {
    for (const href of assets.css) {
      if (!href) continue;
      const escaped = escapeHtmlAttr(href);
      if (!html.includes(`href="${escaped}"`)) {
        tags.push(`<link rel="stylesheet" href="${escaped}">`);
      }
    }
  }

  if (Array.isArray(assets.imagePreloads)) {
    for (const href of assets.imagePreloads) {
      if (!href) continue;
      const escaped = escapeHtmlAttr(href);
      if (!html.includes(`href="${escaped}"`)) {
        tags.push(`<link rel="preload" as="image" href="${escaped}" fetchpriority="high">`);
      }
    }
  }

  if (Array.isArray(assets.modulepreloads)) {
    for (const href of assets.modulepreloads) {
      if (!href) continue;
      const escaped = escapeHtmlAttr(href);
      if (!html.includes(`href="${escaped}"`)) {
        tags.push(`<link rel="modulepreload" href="${escaped}">`);
      }
    }
  }

  if (tags.length === 0) return html;

  const block = `  ${tags.join('\n  ')}\n</head>`;
  if (html.includes('</head>')) {
    return html.replace('</head>', block);
  }
  return html;
}
