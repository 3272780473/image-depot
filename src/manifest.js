import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export function createEmptyManifest(firstImageId = 1001) {
  return {
    version: 1,
    firstImageId,
    nextId: firstImageId,
    updatedAt: new Date().toISOString(),
    images: [],
    pending: []
  };
}

export async function writeManifestAtomic(indexPath, manifest) {
  const directory = path.dirname(indexPath);
  await fs.mkdir(directory, { recursive: true });
  const temporaryPath = `${indexPath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const value = {
    ...manifest,
    updatedAt: new Date().toISOString(),
    images: [...manifest.images].sort((a, b) => a.id - b.id)
  };
  await fs.writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx', mode: 0o644 });
  await fs.rename(temporaryPath, indexPath);
}

export async function readManifest(indexPath, firstImageId = 1001) {
  try {
    const raw = await fs.readFile(indexPath, 'utf8');
    const value = JSON.parse(raw);
    if (value.version !== 1 || !Array.isArray(value.images) || !Array.isArray(value.pending)) {
      throw new Error('Unsupported or invalid index format.');
    }
    return value;
  } catch (error) {
    if (error.code === 'ENOENT') return createEmptyManifest(firstImageId);
    const backupPath = `${indexPath}.invalid-${Date.now()}`;
    await fs.rename(indexPath, backupPath).catch(() => {});
    console.error(`Index file was invalid and has been preserved at ${backupPath}:`, error.message);
    return createEmptyManifest(firstImageId);
  }
}
