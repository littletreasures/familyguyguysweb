export interface ResolvedEntryAssets {
  css: string[];
  modulepreloads: string[];
  preconnects?: string[];
  imagePreloads?: string[];
}

export function resolveEntryAssets(
  manifest: Record<string, any>,
  entryKeys: string | string[]
): ResolvedEntryAssets;

export function buildRouteAssetsMap(
  manifest: Record<string, any>
): Record<string, ResolvedEntryAssets>;

export function injectHeadAssets(html: string, assets?: ResolvedEntryAssets | null): string;
