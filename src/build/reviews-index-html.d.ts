export const REVIEWS_INDEX_TITLE: string;
export const REVIEWS_INDEX_DESCRIPTION: string;

export function buildReviewsIndexJsonLd(
  publishedEpisodes?: Array<Record<string, any>>
): Record<string, unknown>;

export function normalizeReviewsBootstrapPayload(params?: {
  episodes?: Array<Record<string, any>>;
  reviews?: Array<Record<string, any>> | null;
  cohosts?: Array<Record<string, any>>;
  config?: Record<string, any> | null;
}): {
  episodes: Array<Record<string, unknown>>;
  reviews: Array<Record<string, unknown>>;
  cohosts: Array<Record<string, unknown>>;
  config: Record<string, unknown> | null;
};

export function assembleReviewsIndexHtml(params: {
  templateHtml: string;
  episodes?: Array<Record<string, any>>;
  reviews?: Array<Record<string, any>> | null;
  cohosts?: Array<Record<string, any>>;
  config?: Record<string, any> | null;
  routeAssets?: Record<string, any> | null;
}): string;
