import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { findFirstMissingId } from './id.js';

function calculateNextIds(images, pending, firstImageId) {
  const records = [...images, ...pending];
  return {
    PC: findFirstMissingId(records, 'PC', firstImageId),
    PE: findFirstMissingId(records, 'PE', firstImageId)
  };
}

export function createEmptyManifest(firstImageId = 1001) {
  return {
    version: 2,
    firstImageId,
    nextIds: { PC: firstImageId, PE: firstImageId },
    updatedAt: new Date().toISOString(),
    images: [],
    pending: []
  };
}

export async function writeManifestAtomic(indexPath, manifest) {
  const directory = path.dirname(indexPath);
  await fs.mkdir(directory, { recursive: true });
  const temporaryPath = `${indexPath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const firstImageId = manifest.firstImageId || 1001;
  const images = [...manifest.images].sort((a, b) => (
    a.type.localeCompare(b.type) || a.id - b.id
  ));
  const pending = [...manifest.pending];
  const value = {
    ...manifest,
    version: 2,
    nextIds: calculateNextIds(images, pending, firstImageId),
    updatedAt: new Date().toISOString(),
    images,
    pending
  };
  delete value.nextId;
  await fs.writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx', mode: 0o644 });
  await fs.rename(temporaryPath, indexPath);
}

export async function readManifest(indexPath, firstImageId = 1001, logger = null) {
  try {
    const raw = await fs.readFile(indexPath, 'utf8');
    const value = JSON.parse(raw);
    if (![1, 2].includes(value.version) || !Array.isArray(value.images) || !Array.isArray(value.pending)) {
      throw new Error('Unsupported or invalid index format.');
    }

    const normalizedFirstImageId = Number.isSafeInteger(value.firstImageId) && value.firstImageId > 0
      ? value.firstImageId
      : firstImageId;
    return {
      ...value,
      version: 2,
      firstImageId: normalizedFirstImageId,
      nextIds: calculateNextIds(value.images, value.pending, normalizedFirstImageId)
    };
  } catch (error) {
    if (error.code === 'ENOENT') return createEmptyManifest(firstImageId);
    const backupPath = `${indexPath}.invalid-${Date.now()}`;
    await fs.rename(indexPath, backupPath).catch(() => {});
    if (logger?.error) logger.error('Index file was invalid and was preserved', { backupPath, error: error.message });
    else console.error(`Index file was invalid and has been preserved at ${backupPath}:`, error.message);
    return createEmptyManifest(firstImageId);
  }
}
