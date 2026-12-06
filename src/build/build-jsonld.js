/**
 * build-jsonld.js — Schema.org structured data generator for podcast episode review & transcript pages.
 * Implements nested AudioObject.transcript on associatedMedia.
 */
import { resolveEpisodeImage } from './build-page-metadata.js';
import { buildEpisodeCanonicalUrl, formatEpisodeCodeDisplay } from './episode-slug.js';

export function buildEpisodeJsonLd(episode, transcript = null) {
  const epId = episode.id;
  const epTitle = episode.title || 'Untitled Episode';
  const season = episode.season ?? 1;
  const episodeNumber = episode.episode_number ?? episode.episodeNumber ?? 1;
  const code = formatEpisodeCodeDisplay(season, episodeNumber);
  const canonicalUrl = buildEpisodeCanonicalUrl({ id: epId, title: epTitle });
  const { imageUrl } = resolveEpisodeImage(episode);

  const podcastAudioUrl = episode.podcast_url || episode.podcastUrl;
  const datePublished =
    transcript?.published_at || episode.air_date || episode.airDate || undefined;

  const creators = [
    { '@type': 'Person', name: 'Jason Hackett' },
    { '@type': 'Person', name: 'Collin Brown' },
    { '@type': 'Person', name: 'Tyler Simpson' },
  ];

  const podcastEpisode = {
    '@type': 'PodcastEpisode',
    name: `${epTitle} (Family Guy ${code})`,
    description:
      transcript?.seo_description ||
      episode.summary ||
      `Family Guy Guys podcast review and discussion of Family Guy ${code}: ${epTitle}`,
    url: canonicalUrl,
    episodeNumber,
    image: imageUrl,
    creator: creators,
    partOfSeason: {
      '@type': 'PodcastSeason',
      seasonNumber: season,
    },
    partOfSeries: {
      '@type': 'PodcastSeries',
      name: 'Family Guy Guys Podcast',
      url: 'https://familyguyguys.com',
      sameAs: [
        'https://open.spotify.com/show/033Z7yYNKcNhJok71mZjUc',
        'https://podcasts.apple.com/podcast/id6796769827',
        'https://www.youtube.com/@FamilyGuyGuysPod',
      ],
    },
  };

  if (datePublished) {
    podcastEpisode.datePublished = datePublished;
  }

  if (podcastAudioUrl) {
    const audioObject = {
      '@type': 'AudioObject',
      contentUrl: podcastAudioUrl,
    };
    if (transcript && transcript.plain_text) {
      audioObject.transcript = transcript.plain_text;
    }
    podcastEpisode.associatedMedia = audioObject;
  } else if (transcript && transcript.plain_text) {
    podcastEpisode.transcript = transcript.plain_text;
  }

  return {
    '@context': 'https://schema.org',
    '@graph': [podcastEpisode],
  };
}
