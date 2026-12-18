/**
 * Default classification rule:
 * - width / height >= pcMinAspectRatio => PC (landscape or square by default)
 * - otherwise => PE (portrait by default)
 *
 * Keep this rule isolated so it can be changed without touching the library.
 */
export function classifyImage(width, height, pcMinAspectRatio = 1) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new TypeError('Image width and height must be positive numbers.');
  }
  return width / height >= pcMinAspectRatio ? 'PC' : 'PE';
}

export function normalizeRequestedType(value, userAgent = '') {
  const normalized = String(value || '').trim().toUpperCase();
  if (normalized === 'PC' || normalized === 'PE') return normalized;
  if (normalized && normalized !== 'AUTO') {
    throw new TypeError('type must be PC, PE, or auto.');
  }
  return /android|iphone|ipad|ipod|mobile|windows phone/i.test(userAgent) ? 'PE' : 'PC';
}
