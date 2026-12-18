import path from 'node:path';

const positiveInt = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
};

const nonNegativeInt = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : fallback;
};

const positiveFloat = (value, fallback) => {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const boundedInt = (value, fallback, min, max) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
};

export function parseMaxImagePixels(value, fallback = 60000000) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (['0', 'false', 'unlimited'].includes(normalized)) return false;
  const parsed = Number(normalized);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function parseUpRecursionDepth(value, fallback = 30) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const parsed = Number(String(value).trim());
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

export const config = Object.freeze({
  host: process.env.HOST || '0.0.0.0',
  port: positiveInt(process.env.PORT, 3000),
  dataDir: path.resolve(process.env.DATA_DIR || './data'),
  firstImageId: positiveInt(process.env.FIRST_IMAGE_ID, 1001),
  webpQuality: Math.min(100, positiveInt(process.env.WEBP_QUALITY, 85)),
  maxImagePixels: parseMaxImagePixels(process.env.MAX_IMAGE_PIXELS),
  upRecursionDepth: parseUpRecursionDepth(process.env.UP_RECURSION_DEPTH),
  upDirectoryCleanupDelayMs: positiveInt(process.env.UP_DIRECTORY_CLEANUP_DELAY_MS, 10000),
  maxInputBytes: positiveInt(process.env.MAX_INPUT_BYTES, 50 * 1024 * 1024),
  pcMinAspectRatio: positiveFloat(process.env.PC_MIN_ASPECT_RATIO, 1),
  duplicatePhashMaxDistance: boundedInt(process.env.DUPLICATE_PHASH_MAX_DISTANCE, 5, 0, 64),
  reconciliationIntervalMs: nonNegativeInt(process.env.RECONCILIATION_INTERVAL_MS, 30 * 60 * 1000),
  watchStabilityMs: positiveInt(process.env.WATCH_STABILITY_MS, 1500),
  watchPolling: process.env.WATCH_BACKEND === 'polling',
  watchPollingInterval: positiveInt(process.env.WATCH_POLLING_INTERVAL, 500),
  corsOrigin: process.env.CORS_ORIGIN || '*'
});

export const directories = Object.freeze({
  root: path.join(config.dataDir, 'images'),
  images: path.join(config.dataDir, 'images'),
  upload: path.join(config.dataDir, 'images', 'UP'),
  pc: path.join(config.dataDir, 'images', 'PC'),
  pe: path.join(config.dataDir, 'images', 'PE'),
  index: path.join(config.dataDir, 'index.json')
});
