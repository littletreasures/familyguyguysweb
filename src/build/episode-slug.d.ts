export const SITE_ORIGIN: string;

export interface EpisodeSlugInput {
  id?: string | null;
  title?: string | null;
}

export function slugifyTitle(title: string | null | undefined): string;
export function buildEpisodeSlug(episode: EpisodeSlugInput | null | undefined): string;
export function formatEpisodeCodeDisplay(
  season: number | string | null | undefined,
  episodeNumber: number | string | null | undefined
): string;
export function buildEpisodeCanonicalPath(episode: EpisodeSlugInput | null | undefined): string;
export function buildEpisodeCanonicalUrl(episode: EpisodeSlugInput | null | undefined): string;
export function parseEpisodeCodeFromSlug(
  segment: string | null | undefined
): { season: number; episodeNumber: number } | null;
