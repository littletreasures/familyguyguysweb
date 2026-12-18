import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  resolveEntryAssets,
  buildRouteAssetsMap,
  injectHeadAssets,
} from '../src/build/vite-manifest.js';
import { optimizeCloudinaryUrl } from '../src/build/cloudinary-url.js';
import { initRouter, navigateTo } from '../src/router.js';

describe('Vite Manifest Asset Resolver & Head Injector', () => {
  const sampleManifest = {
    'index.html': {
      file: 'assets/main-abc.js',
      css: ['assets/main-abc.css'],
      isEntry: true,
    },
    '_client-def.js': {
      file: 'assets/client-def.js',
    },
    '_reviews-ghi.js': {
      file: 'assets/reviews-ghi.js',
      css: ['assets/reviews-ghi.css'],
      imports: ['_client-def.js', 'index.html'],
    },
    'src/reviews/mount.jsx': {
      file: 'assets/mount-jkl.js',
      imports: ['_reviews-ghi.js', '_client-def.js', 'index.html'],
    },
    'src/glossary/mount.tsx': {
      file: 'assets/mount-mno.js',
      css: ['assets/mount-mno.css'],
      imports: ['_client-def.js', 'index.html'],
    },
    'src/styles/home.css': {
      file: 'assets/style-home-xyz.css',
      isEntry: true,
    },
  };

  it('resolves transitive CSS and JS modulepreloads without duplicating or preloading index.html', () => {
    const reviewsAssets = resolveEntryAssets(sampleManifest, ['src/reviews/mount.jsx']);
    expect(reviewsAssets.css).toEqual(['/assets/main-abc.css', '/assets/reviews-ghi.css']);
    expect(reviewsAssets.modulepreloads).toEqual([
      '/assets/client-def.js',
      '/assets/reviews-ghi.js',
      '/assets/mount-jkl.js',
    ]);
    expect(reviewsAssets.modulepreloads).not.toContain('/assets/main-abc.js');
  });

  it('builds complete route asset map with preconnects for reviews routes', () => {
    const map = buildRouteAssetsMap(sampleManifest);
    expect(map.home.css).toEqual(['/assets/style-home-xyz.css']);
    expect(map.glossary.css).toEqual(['/assets/main-abc.css', '/assets/mount-mno.css']);
    expect(map.reviews.preconnects).toEqual(['https://res.cloudinary.com']);
    expect(map.prerenderedReview.preconnects).toEqual(['https://res.cloudinary.com']);
  });

  it('injects head links idempotently without duplicating existing hrefs', () => {
    const base =
      '<html><head><link rel="stylesheet" href="/assets/main-abc.css"></head><body></body></html>';
    const assets = {
      preconnects: ['https://res.cloudinary.com'],
      css: ['/assets/main-abc.css', '/assets/mount-mno.css'],
      imagePreloads: [
        'https://res.cloudinary.com/demo/image/upload/f_auto,q_auto,w_480,c_limit/v1/ep.webp',
      ],
      modulepreloads: ['/assets/mount-mno.js'],
    };

    const once = injectHeadAssets(base, assets);
    const twice = injectHeadAssets(once, assets);

    expect(once).toBe(twice);
    expect(once).toContain('<link rel="preconnect" href="https://res.cloudinary.com" crossorigin>');
    expect(once).toContain('<link rel="stylesheet" href="/assets/mount-mno.css">');
    expect(once).toContain('<link rel="modulepreload" href="/assets/mount-mno.js">');
    expect(once).toContain(
      '<link rel="preload" as="image" href="https://res.cloudinary.com/demo/image/upload/f_auto,q_auto,w_480,c_limit/v1/ep.webp" fetchpriority="high">'
    );
    expect(once.match(/\/assets\/main-abc\.css/g)).toHaveLength(1);
  });
});

describe('Cloudinary URL Optimizer', () => {
  it('inserts f_auto,q_auto,w_<width>,c_limit into raw Cloudinary upload URLs', () => {
    const raw =
      'https://res.cloudinary.com/b6dwfwbq/image/upload/v1788661597/family-guy/episodes/s02e01.webp';
    expect(optimizeCloudinaryUrl(raw, 480)).toBe(
      'https://res.cloudinary.com/b6dwfwbq/image/upload/f_auto,q_auto,w_480,c_limit/v1788661597/family-guy/episodes/s02e01.webp'
    );
  });

  it('skips Cloudinary URLs that already contain transforms', () => {
    const transformed =
      'https://res.cloudinary.com/b6dwfwbq/image/upload/f_auto,q_auto,w_720/v1788661597/ep.webp';
    expect(optimizeCloudinaryUrl(transformed, 480)).toBe(transformed);
  });

  it('leaves non-Cloudinary URLs untouched', () => {
    const other = 'https://cdn.example.com/ep001.webp';
    expect(optimizeCloudinaryUrl(other, 480)).toBe(other);
    expect(optimizeCloudinaryUrl('', 480)).toBe('');
  });
});

describe('Router View Transition Initial-Load Guard', () => {
  let originalWindow: typeof global.window;
  let originalDocument: typeof global.document;
  let startViewTransitionMock: ReturnType<typeof vi.fn>;
  let reducedMotion = false;

  beforeEach(() => {
    originalWindow = global.window;
    originalDocument = global.document;
    reducedMotion = false;
    startViewTransitionMock = vi.fn((cb: () => void) => cb());

    const makePage = (id: string, active = false) => {
      const classes = new Set(active ? ['page', 'active'] : ['page']);
      return {
        id,
        style: {} as Record<string, string>,
        classList: {
          add: (c: string) => classes.add(c),
          remove: (c: string) => classes.delete(c),
          contains: (c: string) => classes.has(c),
        },
      };
    };

    const pages: Record<string, any> = {
      'page-home': makePage('page-home', true),
      'page-episodes': makePage('page-episodes', false),
    };

    const mockDoc: any = {
      title: '',
      startViewTransition: startViewTransitionMock,
      getElementById: vi.fn((id: string) => pages[id] || null),
      createElement: vi.fn(() => ({ setAttribute: vi.fn(), remove: vi.fn() })),
      querySelector: vi.fn(() => null),
      querySelectorAll: vi.fn(() => []),
      addEventListener: vi.fn(),
      head: { appendChild: vi.fn() },
    };

    const mockWin: any = {
      location: { pathname: '/', search: '', hash: '' },
      history: {
        state: {},
        pushState: vi.fn((_s, _t, url: string) => {
          mockWin.location.pathname = url.split('?')[0].split('#')[0];
        }),
        replaceState: vi.fn(),
      },
      matchMedia: vi.fn(() => ({ matches: reducedMotion })),
      addEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
      scrollTo: vi.fn(),
    };

    global.document = mockDoc;
    global.window = mockWin;
  });

  afterEach(() => {
    global.window = originalWindow;
    global.document = originalDocument;
  });

  it('skips startViewTransition on initial load and triggers it only on real SPA page switches', () => {
    initRouter();
    expect(startViewTransitionMock).not.toHaveBeenCalled();

    navigateTo('/episodes');
    expect(startViewTransitionMock).toHaveBeenCalledTimes(1);

    // Same-page navigation should not re-trigger view transition
    navigateTo('/episodes');
    expect(startViewTransitionMock).toHaveBeenCalledTimes(1);
  });

  it('skips startViewTransition when prefers-reduced-motion: reduce is set', () => {
    reducedMotion = true;
    initRouter();
    navigateTo('/episodes');
    expect(startViewTransitionMock).not.toHaveBeenCalled();
  });
});

describe('Self-Hosted Inter Font Configuration', () => {
  const rootDir = path.resolve(__dirname, '..');

  it('ships valid upright and italic Inter WOFF2 files and SIL OFL 1.1 license', () => {
    const uprightPath = path.join(rootDir, 'public/fonts/Inter-v21-Variable-Latin.woff2');
    const italicPath = path.join(rootDir, 'public/fonts/Inter-v21-Italic-Variable-Latin.woff2');
    const licensePath = path.join(rootDir, 'public/fonts/Inter-OFL.txt');

    for (const fontPath of [uprightPath, italicPath]) {
      expect(fs.existsSync(fontPath)).toBe(true);
      const buf = fs.readFileSync(fontPath);
      expect(buf.subarray(0, 4).toString('ascii')).toBe('wOF2');
    }

    expect(fs.existsSync(licensePath)).toBe(true);
    expect(fs.readFileSync(licensePath, 'utf8')).toContain('SIL OPEN FONT LICENSE');
  });

  it('configures immutable cache headers for /fonts/* in public/_headers', () => {
    const headersPath = path.join(rootDir, 'public/_headers');
    expect(fs.existsSync(headersPath)).toBe(true);
    const headers = fs.readFileSync(headersPath, 'utf8');
    expect(headers).toContain('/fonts/*');
    expect(headers).toContain('Cache-Control: public, max-age=31536000, immutable');
  });

  it('preloads upright Inter WOFF2 only and removes Fontshare/Neue Montreal from index.html', () => {
    const html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
    expect(html).toContain(
      '<link rel="preload" href="/fonts/Inter-v21-Variable-Latin.woff2" as="font" type="font/woff2" crossorigin>'
    );
    expect(html).not.toContain('Inter-v21-Italic-Variable-Latin.woff2');
    expect(html).not.toMatch(/fontshare|neue montreal/i);
  });

  it('declares Inter @font-face, Inter Fallback, font-size-adjust, and tokens in base.css', () => {
    const css = fs.readFileSync(path.join(rootDir, 'src/styles/base.css'), 'utf8');
    expect(css).toContain("font-family: 'Inter';");
    expect(css).toContain("url('/fonts/Inter-v21-Variable-Latin.woff2') format('woff2')");
    expect(css).toContain("url('/fonts/Inter-v21-Italic-Variable-Latin.woff2') format('woff2')");
    expect(css).toContain('font-style: normal;');
    expect(css).toContain('font-style: italic;');
    expect(css).toContain('font-display: swap;');
    expect(css).toContain("font-family: 'Inter Fallback';");
    expect(css).toContain('font-size-adjust: from-font;');
    expect(css).toMatch(/--font-sans:\s*'Inter'/);
    expect(css).toMatch(/--font-display:\s*'Hit and Run', 'Inter'/);
  });

  it('contains no Neue Montreal or fontshare references in src/ CSS files', () => {
    const cssFiles = [
      ...fs
        .readdirSync(path.join(rootDir, 'src/styles'))
        .map((f) => path.join(rootDir, 'src/styles', f)),
      path.join(rootDir, 'src/reviews/styles/reviews.css'),
      path.join(rootDir, 'src/glossary/styles/glossary.css'),
      path.join(rootDir, 'src/prep/styles/prep.css'),
    ].filter((p) => p.endsWith('.css'));

    for (const filePath of cssFiles) {
      const content = fs.readFileSync(filePath, 'utf8');
      expect(content).not.toMatch(/neue montreal|fontshare/i);
    }
  });
});
