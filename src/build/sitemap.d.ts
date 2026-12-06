export interface SitemapRoute {
  path: string;
  changefreq: string;
  priority: string;
}

export interface SitemapEpisodeInput {
  id: string;
  title?: string | null;
  season?: number | null;
  episode_number?: number | null;
  episodeNumber?: number | null;
  watch_status?: string | null;
  updated_at?: string | null;
  created_at?: string | null;
  air_date?: string | null;
  airDate?: string | null;
}

export const STATIC_SITEMAP_ROUTES: SitemapRoute[];
export function buildSitemapXml(
  episodes?: SitemapEpisodeInput[],
  siteUrl?: string
): string;
