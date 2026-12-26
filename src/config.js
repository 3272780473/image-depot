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

export const nonNegativeFloat = (value, fallback) => {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
};

export const booleanValue = (value, fallback = true) => {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return fallback;
};

export const logLevelValue = (value, fallback = 'info') => {
  const normalized = String(value ?? '').trim().toLowerCase();
  return ['info', 'debug', 'warn', 'trace', 'off'].includes(normalized) ? normalized : fallback;
};

export const boundedInt = (value, fallback, min, max) => {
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
  duplicatePixelCompare: booleanValue(process.env.DUPLICATE_PIXEL_COMPARE, true),
  duplicatePixelMaeMax: nonNegativeFloat(process.env.DUPLICATE_PIXEL_MAE_MAX, 3),
  duplicatePixelPsnrMinDb: positiveFloat(process.env.DUPLICATE_PIXEL_PSNR_MIN_DB, 35),
  duplicatePixelCompareChunkRows: boundedInt(process.env.DUPLICATE_PIXEL_COMPARE_CHUNK_ROWS, 128, 1, 4096),
  processingConcurrency: boundedInt(process.env.PROCESS_CONCURRENCY, 2, 1, 32),
  logLevel: logLevelValue(process.env.LOG_LEVEL),
  logRetentionDays: nonNegativeInt(process.env.LOG_RETENTION_DAYS, 30),
  reconciliationIntervalMs: nonNegativeInt(process.env.RECONCILIATION_INTERVAL_MS, 10 * 60 * 1000),
  watchStabilityMs: positiveInt(process.env.WATCH_STABILITY_MS, 1500),
  watchPolling: process.env.WATCH_BACKEND === 'polling',
  watchPollingInterval: positiveInt(process.env.WATCH_POLLING_INTERVAL, 500),
  corsOrigin: process.env.CORS_ORIGIN || '*',
  mysqlHost: process.env.MYSQL_HOST || '',
  mysqlPort: positiveInt(process.env.MYSQL_PORT, 3306),
  mysqlDatabase: process.env.MYSQL_DATABASE || 'image_depot',
  mysqlUser: process.env.MYSQL_USER || 'image_depot',
  mysqlPassword: process.env.MYSQL_PASSWORD || '',
  mysqlConnectionLimit: boundedInt(process.env.MYSQL_CONNECTION_LIMIT, 10, 2, 64),
  mysqlConnectTimeoutMs: positiveInt(process.env.MYSQL_CONNECT_TIMEOUT_MS, 10000),
  mysqlSsl: booleanValue(process.env.MYSQL_SSL, false),
  mysqlServerPublicKeyBase64: process.env.MYSQL_SERVER_PUBLIC_KEY_BASE64 || '',
  imageDeleteConfirmMs: positiveInt(process.env.IMAGE_DELETE_CONFIRM_MS, 1500)
});

export const directories = Object.freeze({
  root: path.join(config.dataDir, 'images'),
  images: path.join(config.dataDir, 'images'),
  upload: path.join(config.dataDir, 'images', 'UP'),
  error: path.join(config.dataDir, 'images', 'error'),
  logs: path.join(config.dataDir, 'logs'),
  pc: path.join(config.dataDir, 'images', 'PC'),
  pe: path.join(config.dataDir, 'images', 'PE'),
  index: path.join(config.dataDir, 'index.json')
});
