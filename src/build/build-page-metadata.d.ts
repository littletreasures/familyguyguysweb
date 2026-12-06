export function buildEpisodePageMetadata(
  episode: Record<string, any>,
  transcript?: Record<string, any> | null
): {
  title: string;
  description: string;
  canonicalUrl: string;
  hasTranscript: boolean;
  og: Record<string, string>;
  twitter: Record<string, string>;
};
export function resolveEpisodeImage(episode: Record<string, any>): {
  imageUrl: string;
  isFallback: boolean;
};
