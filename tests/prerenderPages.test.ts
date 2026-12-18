import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import * as cheerio from 'cheerio';
import { runStaticPagesPrerender } from '../src/scripts/prerender-pages.js';

describe('Static Pages Prerendering Pipeline (/episodes, /headers-gaggs, /contact, /guest)', () => {
  let tempDir: string;
  let templateHtmlPath: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pages-prerender-test-'));
    templateHtmlPath = path.join(tempDir, 'index.html');
    const mockBaseHtml = `<!DOCTYPE html><html lang="en"><head>
      <title>Family Guy Guys — A Chronological Rewatch Podcast</title>
      <link rel="canonical" href="https://familyguyguys.com/">
      <meta name="description" content="Home description">
      <meta property="og:url" content="https://familyguyguys.com/">
      <meta property="og:title" content="Home">
      <meta property="og:description" content="Home desc">
      <meta property="twitter:url" content="https://familyguyguys.com/">
      <meta property="twitter:title" content="Home">
      <meta property="twitter:description" content="Home desc">
      <script type="application/ld+json">{"@type":"PodcastSeries"}</script>
    </head><body>
      <nav class="nav-links">
        <a href="/" id="nav-home" class="active">Home</a>
        <a href="/episodes" id="nav-episodes">Episodes</a>
        <a href="/reviews" id="nav-reviews">Reviews</a>
        <a href="/glossary" id="nav-glossary">Glossary</a>
        <a href="/contact" id="nav-contact">Contact</a>
      </nav>
      <main>
        <div class="page active" id="page-home"><h1>Family Guy Guys</h1></div>
        <div class="page" id="page-episodes">
          <h1>Episode Feed</h1>
          <div id="episodesList"></div>
        </div>
        <div class="page" id="page-headers-gaggs"><div id="headers-gaggs-app"></div></div>
        <div class="page" id="page-reviews"><div id="review-app"></div></div>
        <div class="page" id="page-prep"><div id="prep-app"></div></div>
        <div class="page" id="page-contact"><h1>Contact Us</h1></div>
        <div class="page" id="page-guest"><h1>BE OUR GUEST, UNFORTUNATELY.</h1></div>
      </main>
    </body></html>`;
    fs.writeFileSync(templateHtmlPath, mockBaseHtml, 'utf8');
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('prerenders /episodes, /headers-gaggs, /contact, and /guest with self-canonical tags and stripped sibling pages', async () => {
    const outDir = path.join(tempDir, 'dist');
    const sampleEpisodes = [
      {
        id: 's1e1',
        season: 1,
        episode_number: 1,
        title: 'Death Has a Shadow',
        summary: 'Pilot summary',
        watch_status: 'published',
      },
      {
        id: 's02e12',
        season: 2,
        episode_number: 12,
        title: 'Fifteen Minutes of Shame',
        summary: 'Shame summary',
        watch_status: 'published',
      },
    ];

    const result = await runStaticPagesPrerender({
      templatePath: templateHtmlPath,
      outDir,
      episodes: sampleEpisodes,
    });

    expect(result.generatedPaths).toHaveLength(4);

    const expectations = [
      {
        dir: 'episodes',
        pageId: 'page-episodes',
        canonical: 'https://familyguyguys.com/episodes',
        title: 'Episode Feed — Family Guy Guys',
      },
      {
        dir: 'headers-gaggs',
        pageId: 'page-headers-gaggs',
        canonical: 'https://familyguyguys.com/headers-gaggs',
        title: 'The Headers-Gaggs Test — Family Guy Guys',
      },
      {
        dir: 'contact',
        pageId: 'page-contact',
        canonical: 'https://familyguyguys.com/contact',
        title: 'Contact Us — Family Guy Guys',
      },
      {
        dir: 'guest',
        pageId: 'page-guest',
        canonical: 'https://familyguyguys.com/guest',
        title: 'Be Our Guest — Family Guy Guys',
      },
    ];

    for (const item of expectations) {
      const filePath = path.join(outDir, item.dir, 'index.html');
      expect(fs.existsSync(filePath)).toBe(true);
      const html = fs.readFileSync(filePath, 'utf8');
      const $ = cheerio.load(html);

      expect($('link[rel="canonical"]')).toHaveLength(1);
      expect($('link[rel="canonical"]').attr('href')).toBe(item.canonical);
      expect($('title').text().trim()).toBe(item.title);
      expect($('meta[property="og:url"]').attr('content')).toBe(item.canonical);
      expect($('meta[property="twitter:url"]').attr('content')).toBe(item.canonical);
      expect($('.page')).toHaveLength(1);
      expect($(`#${item.pageId}`).hasClass('active')).toBe(true);
      expect($('h1')).toHaveLength(1);

      const jsonLdRaw = $('script[type="application/ld+json"]').html() || '{}';
      const jsonLd = JSON.parse(jsonLdRaw);
      expect(jsonLd.url).toBe(item.canonical);
    }

    // Verify /episodes contains static crawlable episode review links
    const episodesHtml = fs.readFileSync(path.join(outDir, 'episodes', 'index.html'), 'utf8');
    expect(episodesHtml).toContain('href="/reviews/s02e12-fifteen-minutes-of-shame"');
    expect(episodesHtml).toContain('href="/reviews/s1e1-death-has-a-shadow"');

    // Verify clean homepage index.html has strictly 1 <h1> and strips sibling pages
    const homeHtml = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
    const $home = cheerio.load(homeHtml);
    expect($home('.page')).toHaveLength(1);
    expect($home('#page-home').hasClass('active')).toBe(true);
    expect($home('h1')).toHaveLength(1);
    expect($home('h1').text().trim()).toBe('Family Guy Guys');

    // Verify _spa-shell.html has noindex, follow and retains #page-reviews and #page-prep without #page-home or <h1>
    const spaShellHtml = fs.readFileSync(path.join(outDir, '_spa-shell.html'), 'utf8');
    const $spa = cheerio.load(spaShellHtml);
    expect($spa('meta[name="robots"]').attr('content')).toBe('noindex, follow');
    expect($spa('#page-home')).toHaveLength(0);
    expect($spa('#page-reviews')).toHaveLength(1);
    expect($spa('#page-prep')).toHaveLength(1);
    expect($spa('h1')).toHaveLength(0);
  });
});
