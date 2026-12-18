/**
 * cloudinary-url.js — Pure-ESM helper to add responsive Cloudinary transforms
 * (`f_auto,q_auto,w_<width>,c_limit`) when a Cloudinary upload URL has no transforms yet.
 */

export function optimizeCloudinaryUrl(url, width = 480) {
  if (!url || typeof url !== 'string') return url;
  const trimmed = url.trim();
  const match = trimmed.match(/^(https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/)(.+)$/i);
  if (!match) return url;

  const [, prefix, rest] = match;
  const firstSegment = rest.split('/')[0] || '';

  // Skip if transformations are already present (e.g., contains commas or transform prefixes like w_, f_, q_, c_)
  if (firstSegment.includes(',') || /^(?:f|q|w|h|c|dpr|e|g|ar|bo|r|b)_/i.test(firstSegment)) {
    return trimmed;
  }

  const safeWidth = Number.isFinite(width) && width > 0 ? Math.round(width) : 480;
  return `${prefix}f_auto,q_auto,w_${safeWidth},c_limit/${rest}`;
}
