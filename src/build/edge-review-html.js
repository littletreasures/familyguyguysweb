/**
 * edge-review-html.js — Lightweight zero-React HTML renderer for episode review pages.
 * Used by the Cloudflare Worker only as a fallback when an episode is newly published
 * in Supabase between static builds.
 */
import { formatSeconds } from './format-time.js';
import { resolveEpisodeImage } from './build-page-metadata.js';
import { validateAudioUrlShape } from './validate-audio.js';
import { deriveRssEmbed } from './rss-embed.js';
import { optimizeCloudinaryUrl } from './cloudinary-url.js';

const DEFAULT_COHOSTS = [
  { id: '01201e1a-dafd-424a-b596-ff9ece65f1aa', name: 'Jason Hackett', role: 'Host' },
  { id: 'e08c8c4b-ecf5-427e-8890-fe9cef0a2c9a', name: 'Tyler Simpson', role: 'Host' },
  { id: '0a3dfd13-90b2-47db-b0af-2e0c0df21cff', name: 'Collin Brown', role: 'Host' },
];

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatRating(val) {
  const rounded = Math.round((val + Number.EPSILON) * 100) / 100;
  return String(rounded);
}

const COHOST_THEME = {
  '01201e1a-dafd-424a-b596-ff9ece65f1aa': {
    name: 'Jason Hackett',
    photo: '/hosts/jasonhost.webp',
    themeClass: 'host-bg-jason',
    fallbackBg: '#aa6200',
  },
  'e08c8c4b-ecf5-427e-8890-fe9cef0a2c9a': {
    name: 'Tyler Simpson',
    photo: '/hosts/tylerhost.webp',
    themeClass: 'host-bg-tyler',
    fallbackBg: '#5c1a1a',
  },
  '0a3dfd13-90b2-47db-b0af-2e0c0df21cff': {
    name: 'Collin Brown',
    photo: '/hosts/collinhost.webp',
    themeClass: 'host-bg-collin',
    fallbackBg: '#1a6b6b',
  },
};

export function renderEdgeEpisodeBodyHtml({ episode, transcript = null, cohosts = [] }) {
  const epNumber = episode.episode_number ?? episode.episodeNumber ?? 1;
  const epSeason = episode.season ?? 1;
  const airDate = episode.air_date ?? episode.airDate ?? 'Original Air Date Unknown';
  const runtime = episode.runtime ?? '22 min';
  const imdbRating = episode.imdb_rating ?? episode.imdbRating ?? 'N/A';
  const rawPodcastUrl = episode.podcast_url ?? episode.podcastUrl;
  const { imageUrl: thumbnailUrl } = resolveEpisodeImage(episode);
  const hasTranscript = Boolean(
    transcript && Array.isArray(transcript.sections) && transcript.sections.length > 0
  );

  const isAudioValid = rawPodcastUrl && validateAudioUrlShape(rawPodcastUrl).valid;
  const safePodcastUrl = isAudioValid ? rawPodcastUrl : null;
  const rssEmbed = safePodcastUrl ? deriveRssEmbed(safePodcastUrl) : null;

  let audioHtml = '';
  if (safePodcastUrl) {
    if (rssEmbed) {
      audioHtml = `
        <div class="episode-audio-action">
          <div class="rss-embed-wrapper">
            <iframe src="${escapeHtml(rssEmbed.embedUrl)}" title="Family Guy Guys podcast player: ${escapeHtml(episode.title)}" width="100%" height="202" frameborder="0" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen="" scrolling="no" loading="lazy"><a href="${escapeHtml(rssEmbed.pageUrl)}">${escapeHtml(episode.title)} | RSS.com</a></iframe>
            <a href="${escapeHtml(rssEmbed.pageUrl)}" target="_blank" rel="noopener noreferrer" class="rss-embed-external-link">Open on RSS.com ↗</a>
          </div>
        </div>`;
    } else {
      audioHtml = `
        <div class="episode-audio-action">
          <a href="${escapeHtml(safePodcastUrl)}" target="_blank" rel="noopener noreferrer" class="listen-podcast-btn">▶ Listen to Full Episode Audio</a>
        </div>`;
    }
  }

  const hostList = cohosts && cohosts.length > 0 ? cohosts : DEFAULT_COHOSTS;
  const episodeReviews = episode.reviews || [];

  const hostCardsHtml = hostList
    .map((host) => {
      const hostId = String(host.id || '').toLowerCase();
      const mapped = COHOST_THEME[hostId] || {
        name: host.name || 'Host',
        photo: null,
        themeClass: 'host-bg-jason',
        fallbackBg: '#aa6200',
      };
      const name = mapped.name || host.name || 'Host';
      const firstName = name.split(' ')[0].toUpperCase();
      const initials = name
        .split(/\s+/)
        .map((p) => p[0])
        .join('')
        .slice(0, 2)
        .toUpperCase();

      const rev = episodeReviews.find((r) => {
        const rId = String(r.cohost_id || r.cohostId || '').toLowerCase();
        return rId === hostId || rId === String(host.name || '').toLowerCase();
      });

      const scaleMax = rev?.rating_scale_max || rev?.ratingScaleMax || 5;
      const terminology = rev?.rating_terminology || rev?.ratingTerminology || 'Quahogs';
      const rawRating = rev?.rating;
      const ratingVal =
        rawRating !== null && rawRating !== undefined ? (Number(rawRating) / 5) * scaleMax : null;
      const pullQuote = rev?.pull_quote || rev?.pullQuote;
      const reviewText = rev?.review || 'No review yet.';

      const scoreHtml =
        ratingVal === null
          ? '<span class="score-unrated">Not Rated</span>'
          : `<div class="score-stars-wrapper"><span class="score-pill">${escapeHtml(formatRating(ratingVal))}/${escapeHtml(scaleMax)} ${escapeHtml(terminology)}</span></div>`;

      const avatarHtml = mapped.photo
        ? `<img src="${escapeHtml(mapped.photo)}" alt="${escapeHtml(name)}" class="host-avatar-img" width="80" height="80" loading="lazy">`
        : `<div class="host-avatar-fallback" style="background-color:${escapeHtml(mapped.fallbackBg)};"><span class="host-avatar-initials">${escapeHtml(initials)}</span><div class="host-avatar-name-bar">${escapeHtml(firstName)}</div></div>`;

      return `
        <div class="host-review-card">
          <div class="host-avatar-col">${avatarHtml}</div>
          <div class="host-review-body">
            <div class="host-metric-header ${escapeHtml(mapped.themeClass)}">
              <span class="host-metric-label">${escapeHtml(firstName)}&#39;S METRIC</span>
              <div class="host-metric-score">${scoreHtml}</div>
            </div>
            ${pullQuote ? `<p class="host-pull-quote">&quot;${escapeHtml(pullQuote)}&quot;</p>` : ''}
            <p class="host-review-text">${escapeHtml(reviewText)}</p>
          </div>
        </div>`;
    })
    .join('\n');

  const transcriptIntroHtml = transcript?.intro
    ? `<div class="episode-editorial-intro" aria-label="Transcript Overview"><h2 class="intro-heading">Transcript Overview &amp; Notes</h2><p class="intro-text">${escapeHtml(transcript.intro)}</p></div>`
    : '';

  const transcriptBodyHtml =
    hasTranscript && transcript?.sections
      ? `<details class="episode-transcript-wrapper transcript-collapse" id="transcript-details">
          <summary class="transcript-header-bar transcript-summary">
            <h2 class="transcript-section-title">Full Spoken Podcast Transcript</h2>
            <div class="transcript-summary-meta">
              <span class="transcript-wordcount">${transcript.word_count ? `${Number(transcript.word_count).toLocaleString()} words` : 'Full Length'}</span>
              <span class="transcript-expand-badge"><span class="transcript-expand-text">Read Transcript</span><span class="transcript-expand-icon" aria-hidden="true">▾</span></span>
            </div>
          </summary>
          <div class="transcript-body" id="prerendered-transcript">
            <div class="transcript-sections-list">
              ${transcript.sections
                .map(
                  (section) => `
                <section id="${escapeHtml(section.id)}" class="transcript-section-block" aria-labelledby="heading-${escapeHtml(section.id)}">
                  <div class="section-meta-header">
                    <h3 id="heading-${escapeHtml(section.id)}" class="section-title">${escapeHtml(section.heading)}</h3>
                    <span class="section-time-range">${escapeHtml(formatSeconds(section.start_seconds))} – ${escapeHtml(formatSeconds(section.end_seconds))}</span>
                  </div>
                  <div class="section-entries">
                    ${(section.entries || [])
                      .map(
                        (entry) => `
                      <div class="dialogue-entry">
                        <div class="entry-header">
                          <span class="speaker-label">${escapeHtml(entry.speaker)}</span>
                          <span class="timestamp-label">${escapeHtml(formatSeconds(entry.start_seconds))}</span>
                        </div>
                        <div class="dialogue-content"><p>${escapeHtml(entry.text)}</p></div>
                      </div>`
                      )
                      .join('')}
                  </div>
                </section>`
                )
                .join('')}
            </div>
          </div>
        </details>`
      : `<div class="episode-transcript-wrapper">
          <div class="transcript-header-bar"><h2 class="transcript-section-title">Full Spoken Podcast Transcript</h2></div>
          <div class="no-transcript-fallback">
            <p class="no-transcript-msg">The full transcribed conversation for this episode is currently being curated.</p>
            <p class="no-transcript-sub">Listen to the complete audio discussion above, or explore other reviewed episodes.</p>
          </div>
        </div>`;

  return `
    <article class="episode-detail-container" id="prerendered-episode-content">
      <nav aria-label="Breadcrumb" class="detail-breadcrumb">
        <ol class="breadcrumb-list">
          <li><a href="/">Home</a></li>
          <li aria-hidden="true" class="breadcrumb-separator">/</li>
          <li><a href="/reviews">Reviews</a></li>
          <li aria-hidden="true" class="breadcrumb-separator">/</li>
          <li aria-current="page">Season ${escapeHtml(epSeason)}, Episode ${escapeHtml(epNumber)}</li>
        </ol>
      </nav>
      <div class="back-link-wrapper">
        <a href="/reviews" class="back-link">← Back to Episode Catalog</a>
      </div>
      <header class="episode-hero-card">
        <div class="episode-hero-content">
          <div class="episode-badges">
            <span class="badge-season">Season ${escapeHtml(epSeason)}, Episode ${escapeHtml(epNumber)}</span>
            <span class="badge-runtime">${escapeHtml(runtime)}</span>
            <span class="badge-rating">★ IMDb ${escapeHtml(imdbRating)}</span>
          </div>
          <h1 class="episode-main-title">${escapeHtml(episode.title)}</h1>
          <p class="episode-air-date">Original Air Date: ${escapeHtml(airDate)}</p>
          ${episode.summary ? `<p class="episode-synopsis">${escapeHtml(episode.summary)}</p>` : ''}
          ${audioHtml}
        </div>
        <div class="episode-hero-media">
          <img src="${escapeHtml(optimizeCloudinaryUrl(thumbnailUrl, 720))}" alt="${escapeHtml(episode.title)} Episode Thumbnail" class="episode-thumbnail" loading="eager" fetchpriority="high" decoding="async" width="480" height="270">
        </div>
      </header>
      <section class="host-ratings-section" aria-label="Host Ratings and Reviews">
        <div class="host-ratings-banner"><h2 class="host-ratings-title">Host Ratings for This Episode</h2></div>
        <div class="host-reviews-list">${hostCardsHtml}</div>
      </section>
      <section class="visitor-reviews-static-section" aria-label="Community Reviews">
        <div id="visitor-reviews-root" data-episode-id="${escapeHtml(episode.id)}">
          <noscript>
            <div class="visitor-reviews-nojs">
              <h3>Community Reviews &amp; Ratings</h3>
              <p>Visitor reviews require JavaScript to load and submit. Please enable JavaScript in your browser to view community ratings or leave your own review!</p>
            </div>
          </noscript>
        </div>
      </section>
      <section class="episode-transcript-container" aria-label="Episode Transcript">
        ${transcriptIntroHtml}
        ${transcriptBodyHtml}
      </section>
    </article>`;
}
