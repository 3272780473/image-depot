import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';

function unsafePathError() {
  const error = new Error('Managed image path is not a safe regular file.');
  error.code = 'EACCES';
  return error;
}

/**
 * Build a managed image path only from its validated category and numeric ID.
 * The persisted database file_path field is deliberately ignored.
 */
export function managedImagePath(root, image) {
  if (!image || !['PC', 'PE'].includes(image.type) ||
      !Number.isSafeInteger(image.id) || image.id < 1) {
    throw unsafePathError();
  }

  const resolvedRoot = path.resolve(root);
  const candidate = path.resolve(resolvedRoot, image.type, `${image.id}.webp`);
  const relative = path.relative(resolvedRoot, candidate);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw unsafePathError();
  }
  return candidate;
}

/**
 * Open an indexed image without following a symlink at the category or file
 * level. realpath checks ensure the opened object remains under the data root.
 */
export async function openManagedImage(root, image) {
  const filePath = managedImagePath(root, image);
  const rootPath = path.resolve(root);
  const categoryPath = path.join(rootPath, image.type);

  const categoryStat = await fs.lstat(categoryPath);
  if (!categoryStat.isDirectory() || categoryStat.isSymbolicLink()) throw unsafePathError();

  const fileStat = await fs.lstat(filePath);
  if (!fileStat.isFile() || fileStat.isSymbolicLink()) throw unsafePathError();

  const realRoot = await fs.realpath(rootPath);
  const realCategory = await fs.realpath(categoryPath);
  const expectedCategory = path.join(realRoot, image.type);
  if (realCategory !== expectedCategory) throw unsafePathError();

  const realFile = await fs.realpath(filePath);
  const expectedFile = path.join(realCategory, `${image.id}.webp`);
  if (realFile !== expectedFile) throw unsafePathError();

  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW || 0);
  const handle = await fs.open(realFile, flags);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw unsafePathError();
    return { handle, stat };
  } catch (error) {
    await handle.close().catch(() => {});
    throw error;
  }
}
