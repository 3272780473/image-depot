import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import chokidar from 'chokidar';
import { config, directories } from './config.js';
import { classifyImage } from './classifier.js';
import { findFirstMissingId } from './id.js';
import { createEmptyManifest, readManifest, writeManifestAtomic } from './manifest.js';

const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif', '.tif', '.tiff']);
const ID_WEBP_PATTERN = /^(\d+)\.webp$/i;

async function fileHash(filePath) {
  const hash = crypto.createHash('sha256');
  const stream = (await import('node:fs')).createReadStream(filePath);
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest('hex');
}

async function exists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function orientedSize(metadata) {
  const swap = [5, 6, 7, 8].includes(metadata.orientation);
  return {
    width: swap ? metadata.height : metadata.width,
    height: swap ? metadata.width : metadata.height
  };
}

function imageRelativePath(type, id) {
  return `${type}/${id}.webp`;
}

function uniqueUploadName(name) {
  const extension = path.extname(name).toLowerCase();
  const stem = path.basename(name, path.extname(name))
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}._-]+/gu, '_')
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 100) || 'image';
  return `${stem}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}${extension}`;
}

export class ImageLibrary {
  constructor(options = {}) {
    this.config = options.config || config;
    this.directories = options.directories || directories;
    this.manifest = createEmptyManifest(this.config.firstImageId);
    this.watcher = null;
    this.queue = Promise.resolve();
    this.queued = new Set();
    this.startupAdded = new Set();
    this.initializing = false;
    this.initialized = false;
  }

  async save() {
    this.manifest.nextId = findFirstMissingId(
      [...this.manifest.images, ...this.manifest.pending],
      this.config.firstImageId
    );
    this.manifest.updatedAt = new Date().toISOString();
    await writeManifestAtomic(this.directories.index, this.manifest);
  }

  async init() {
    await Promise.all([
      fs.mkdir(this.directories.upload, { recursive: true }),
      fs.mkdir(this.directories.pc, { recursive: true }),
      fs.mkdir(this.directories.pe, { recursive: true })
    ]);
    this.manifest = await readManifest(this.directories.index, this.config.firstImageId);

    // Start the watcher before the initial UP scan so additions during startup are not missed.
    // Events are buffered until the startup batch finishes to prevent double-processing.
    this.initializing = true;
    this.watcher = chokidar.watch(this.directories.upload, {
      ignoreInitial: true,
      awaitWriteFinish: {
        stabilityThreshold: this.config.watchStabilityMs,
        pollInterval: 200
      },
      backend: this.config.watchPolling ? 'polling' : 'auto',
      pollingInterval: this.config.watchPollingInterval,
      ignored: (candidate) => path.basename(candidate).startsWith('.')
    });
    this.watcher.on('add', (filePath) => {
      if (this.initializing) this.startupAdded.add(filePath);
      else void this.enqueue(filePath);
    });
    this.watcher.on('error', (error) => console.error('UP watcher error:', error));
    await new Promise((resolve, reject) => {
      this.watcher.once('ready', resolve);
      this.watcher.once('error', reject);
    });

    await this.recoverPending();
    await this.reconcileOutputFolders();
    await this.processExistingUploads();
    this.initializing = false;
    for (const filePath of this.startupAdded) void this.enqueue(filePath);
    this.startupAdded.clear();
    this.initialized = true;
    console.log(`Image library ready: ${this.manifest.images.length} images, next ID ${this.manifest.nextId}.`);
  }

  async reconcileOutputFolders() {
    const previous = new Map(this.manifest.images.map((image) => [`${image.type}/${image.id}`, image]));
    const found = new Map();

    for (const type of ['PC', 'PE']) {
      const folder = type === 'PC' ? this.directories.pc : this.directories.pe;
      const entries = await fs.readdir(folder, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile() || entry.name.startsWith('.')) continue;
        const filePath = path.join(folder, entry.name);
        const match = entry.name.match(ID_WEBP_PATTERN);
        if (!match) {
          if (IMAGE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
            const destination = path.join(this.directories.upload, uniqueUploadName(entry.name));
            await fs.rename(filePath, destination).catch((error) => {
              console.warn(`Unable to move unmanaged image ${filePath} to UP: ${error.message}`);
            });
          }
          continue;
        }

        const id = Number(match[1]);
        if (!Number.isSafeInteger(id) || id < this.config.firstImageId) {
          const destination = path.join(this.directories.upload, uniqueUploadName(entry.name));
          await fs.rename(filePath, destination).catch((error) => {
            console.warn(`Out-of-range image could not be moved to UP (${filePath}): ${error.message}`);
          });
          continue;
        }
        try {
          const metadata = await sharp(filePath, { limitInputPixels: this.config.maxImagePixels }).metadata();
          if (metadata.format !== 'webp' || !metadata.width || !metadata.height) {
            const destination = path.join(this.directories.upload, uniqueUploadName(entry.name));
            await fs.rename(filePath, destination).catch((error) => {
              console.warn(`Invalid WebP could not be moved to UP (${filePath}): ${error.message}`);
            });
            continue;
          }
          const key = String(id);
          if (found.has(key)) {
            const destination = path.join(this.directories.upload, uniqueUploadName(entry.name));
            await fs.rename(filePath, destination).catch((error) => {
              console.error(`Duplicate image ID ${id} could not be moved to UP (${filePath}): ${error.message}`);
            });
            continue;
          }
          const old = previous.get(`${type}/${id}`);
          const stat = await fs.stat(filePath);
          const unchanged = old && old.size === stat.size && old.mtimeMs === stat.mtimeMs;
          const outputSha256 = unchanged && old.outputSha256
            ? old.outputSha256
            : await fileHash(filePath);
          found.set(key, {
            id,
            type,
            file: imageRelativePath(type, id),
            width: metadata.width,
            height: metadata.height,
            size: stat.size,
            mtimeMs: stat.mtimeMs,
            sourceSha256: old?.sourceSha256 || outputSha256,
            outputSha256,
            addedAt: old?.addedAt || stat.birthtime.toISOString()
          });
        } catch (error) {
          console.warn(`Unable to inspect ${filePath}: ${error.message}`);
        }
      }
    }

    this.manifest.images = [...found.values()].sort((a, b) => a.id - b.id);
    await this.save();
  }

  async recoverPending() {
    const completed = [];
    const staleIds = new Set();
    const sourceFilesToRemove = [];

    for (const pending of [...this.manifest.pending]) {
      if (!Number.isSafeInteger(pending.id) || pending.id < this.config.firstImageId || !['PC', 'PE'].includes(pending.type) || typeof pending.sourceName !== 'string' || path.basename(pending.sourceName) !== pending.sourceName) {
        console.error('Ignoring malformed pending index entry.');
        staleIds.add(pending.id);
        continue;
      }
      pending.file = imageRelativePath(pending.type, pending.id);
      const sourcePath = path.join(this.directories.upload, pending.sourceName);
      const targetPath = path.join(this.directories.root, pending.file);
      try {
        if (await exists(targetPath) || await exists(sourcePath)) {
          const record = await this.createPendingOutput(pending, sourcePath);
          completed.push(record);
          if (await exists(sourcePath)) sourceFilesToRemove.push(sourcePath);
        } else {
          staleIds.add(pending.id);
          console.warn(`Discarded stale pending index entry for image ${pending.id}; both source and output are missing.`);
        }
      } catch (error) {
        console.error(`Could not recover pending image ${pending.id}: ${error.message}`);
      }
    }

    if (completed.length || staleIds.size) {
      const completedIds = new Set(completed.map((record) => record.id));
      for (const record of completed) {
        const index = this.manifest.images.findIndex((image) => image.id === record.id);
        if (index >= 0) this.manifest.images[index] = record;
        else this.manifest.images.push(record);
      }
      this.manifest.pending = this.manifest.pending.filter(
        (item) => !completedIds.has(item.id) && !staleIds.has(item.id)
      );
      await this.save();
      for (const sourcePath of sourceFilesToRemove) await fs.unlink(sourcePath).catch(() => {});
    }
  }

  async processExistingUploads() {
    const entries = await fs.readdir(this.directories.upload, { withFileTypes: true });
    const files = entries
      .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
      .map((entry) => path.join(this.directories.upload, entry.name))
      .sort((a, b) => a.localeCompare(b));

    const prepared = [];
    const reservedIds = [...this.manifest.images, ...this.manifest.pending].map((image) => ({ id: image.id }));
    const knownHashes = new Set(
      [...this.manifest.images, ...this.manifest.pending]
        .map((image) => image.sourceSha256)
        .filter(Boolean)
    );

    for (const sourcePath of files) {
      const pending = await this.preparePending(sourcePath, reservedIds, knownHashes);
      if (!pending) continue;
      reservedIds.push({ id: pending.id });
      knownHashes.add(pending.sourceSha256);
      prepared.push({ pending, sourcePath });
    }

    if (!prepared.length) return;

    this.manifest.pending.push(...prepared.map(({ pending }) => pending));
    await this.save();

    const completed = [];
    const sourceFilesToRemove = [];
    for (const { pending, sourcePath } of prepared) {
      try {
        completed.push(await this.createPendingOutput(pending, sourcePath));
        sourceFilesToRemove.push(sourcePath);
      } catch (error) {
        console.error(`Unable to process ${sourcePath}; it remains in UP: ${error.message}`);
      }
    }

    if (completed.length) {
      const completedIds = new Set(completed.map((record) => record.id));
      this.manifest.images.push(...completed);
      this.manifest.pending = this.manifest.pending.filter((item) => !completedIds.has(item.id));
      await this.save();
      for (const sourcePath of sourceFilesToRemove) await fs.unlink(sourcePath).catch(() => {});
    }
  }

  async preparePending(
    sourcePath,
    reservedIds = [...this.manifest.images, ...this.manifest.pending],
    knownHashes = new Set([...this.manifest.images, ...this.manifest.pending].map((image) => image.sourceSha256).filter(Boolean))
  ) {
    if (!(await exists(sourcePath))) return null;
    const stat = await fs.stat(sourcePath);
    if (!stat.isFile() || stat.size === 0) return null;
    if (stat.size > this.config.maxInputBytes) {
      console.error(`Image exceeds MAX_INPUT_BYTES and remains in UP: ${sourcePath}`);
      return null;
    }
    if (!IMAGE_EXTENSIONS.has(path.extname(sourcePath).toLowerCase())) return null;

    const sourceSha256 = await fileHash(sourcePath);
    if (knownHashes.has(sourceSha256)) {
      await fs.unlink(sourcePath).catch(() => {});
      console.log(`Skipped duplicate input ${path.basename(sourcePath)}.`);
      return null;
    }

    let metadata;
    try {
      metadata = await sharp(sourcePath, { animated: true, limitInputPixels: this.config.maxImagePixels }).metadata();
      if (!metadata.width || !metadata.height || !metadata.format) throw new Error('Unsupported or invalid image.');
    } catch (error) {
      console.error(`Invalid image remains in UP: ${sourcePath}: ${error.message}`);
      return null;
    }

    const dimensions = orientedSize(metadata);
    const type = classifyImage(dimensions.width, dimensions.height, this.config.pcMinAspectRatio);
    const id = findFirstMissingId(reservedIds, this.config.firstImageId);
    return {
      id,
      type,
      file: imageRelativePath(type, id),
      sourceName: path.basename(sourcePath),
      sourceSha256,
      width: dimensions.width,
      height: dimensions.height,
      startedAt: new Date().toISOString()
    };
  }

  enqueue(filePath) {
    if (this.queued.has(filePath)) return this.queue;
    this.queued.add(filePath);
    this.queue = this.queue
      .then(() => this.processUpload(filePath))
      .catch((error) => console.error(`UP processing queue error: ${error.message}`))
      .finally(() => this.queued.delete(filePath));
    return this.queue;
  }

  async processUpload(sourcePath) {
    const pending = await this.preparePending(sourcePath);
    if (!pending) return;
    this.manifest.pending.push(pending);
    await this.save();
    const record = await this.createPendingOutput(pending, sourcePath);
    this.manifest.images.push(record);
    this.manifest.pending = this.manifest.pending.filter((item) => item.id !== pending.id);
    await this.save();
    if (await exists(sourcePath)) await fs.unlink(sourcePath);
    console.log(`Imported ${path.basename(sourcePath)} -> ${pending.file}`);
  }

  async createPendingOutput(pending, sourcePath) {
    const targetPath = path.join(this.directories.root, imageRelativePath(pending.type, pending.id));
    const temporaryPath = `${targetPath}.${process.pid}.${crypto.randomBytes(5).toString('hex')}.tmp`;
    await fs.mkdir(path.dirname(targetPath), { recursive: true });

    if (!(await exists(targetPath))) {
      if (!(await exists(sourcePath))) throw new Error('Both pending source and output file are missing.');
      const metadata = await sharp(sourcePath, { animated: true, limitInputPixels: this.config.maxImagePixels }).metadata();
      if (metadata.format === 'webp') {
        await fs.copyFile(sourcePath, temporaryPath, constants.COPYFILE_EXCL);
      } else {
        await sharp(sourcePath, { animated: true, limitInputPixels: this.config.maxImagePixels })
          .rotate()
          .webp({ quality: this.config.webpQuality })
          .toFile(temporaryPath);
      }
      await fs.rename(temporaryPath, targetPath);
    }

    const outputMetadata = await sharp(targetPath).metadata();
    if (outputMetadata.format !== 'webp') throw new Error('The output file is not valid WebP.');
    const stat = await fs.stat(targetPath);
    return {
      id: pending.id,
      type: pending.type,
      file: imageRelativePath(pending.type, pending.id),
      width: outputMetadata.width || pending.width,
      height: outputMetadata.height || pending.height,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      sourceSha256: pending.sourceSha256,
      outputSha256: await fileHash(targetPath),
      addedAt: pending.startedAt || new Date().toISOString()
    };
  }

  async removeMissingImage(id) {
    this.manifest.images = this.manifest.images.filter((image) => image.id !== id);
    await this.save();
  }

  pickRandom(type) {
    const candidates = this.manifest.images.filter((image) => image.type === type);
    if (!candidates.length) return null;
    return candidates[crypto.randomInt(0, candidates.length)];
  }

  getStats() {
    const pc = this.manifest.images.filter((image) => image.type === 'PC').length;
    const pe = this.manifest.images.filter((image) => image.type === 'PE').length;
    return {
      total: pc + pe,
      PC: pc,
      PE: pe,
      pending: this.manifest.pending.length,
      nextId: this.manifest.nextId,
      updatedAt: this.manifest.updatedAt
    };
  }

  async close() {
    if (this.watcher) await this.watcher.close();
    this.initialized = false;
  }
}
