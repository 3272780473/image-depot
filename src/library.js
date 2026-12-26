import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import chokidar from 'chokidar';
import { config, directories } from './config.js';
import { classifyImage } from './classifier.js';
import { findFirstMissingId, imageKey } from './id.js';
import { computePerceptualHash, perceptualHashDistance } from './phash.js';
import { createEmptyManifest } from './manifest.js';
import { DailyLogger } from './logger.js';
import { comparePixelImages, isReencodedDuplicate } from './pixel-compare.js';
import { MySqlIndexStore } from './mysql-store.js';
import { managedImagePath } from './path-security.js';

const SUPPORTED_IMAGE_FORMATS = new Set(['jpeg', 'png', 'webp', 'gif', 'avif', 'tiff']);
const ID_WEBP_PATTERN = /^(\d+)\.webp$/i;
const UPLOAD_STATUS_MARKER_PATTERN = /__(?:(?:DUPLICATE_OF|SIMILAR_TO)_(?:PC|PE)_\d+(?:__\d+)?|REJECTED_(?:NOT_IMAGE|UNSUPPORTED_FORMAT|TOO_LARGE|EMPTY|PROCESSING_ERROR)(?:__\d+)?)$/i;
const PHASH_BANDS = 8;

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

function resolveManagedRelativePath(root, relativePath, type) {
  if (typeof relativePath !== 'string' || !relativePath || path.isAbsolute(relativePath)) return null;
  const normalized = relativePath.replace(/\\/g, '/');
  const parts = normalized.split('/');
  if (parts.length !== 2 || parts[0] !== type || parts.some((part) => !part || part === '.' || part === '..')) return null;
  const resolved = path.resolve(root, ...parts);
  const relative = path.relative(path.resolve(root), resolved);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return null;
  return resolved;
}

function isMarkedUploadFile(filePath) {
  return UPLOAD_STATUS_MARKER_PATTERN.test(path.basename(filePath, path.extname(filePath)));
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

function recordKey(record) {
  return imageKey(record.type, record.id);
}

function resolveUploadRelativePath(uploadRoot, relativePath) {
  if (typeof relativePath !== 'string' || !relativePath.trim() || path.isAbsolute(relativePath)) return null;
  const segments = relativePath.split(/[\\/]+/);
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) return null;
  const root = path.resolve(uploadRoot);
  const resolved = path.resolve(root, ...segments);
  const relative = path.relative(root, resolved);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return null;
  return resolved;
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
    this.closed = false;
    this.integrityBlocked = false;
    this.reconciliationTimer = null;
    this.reconciliationPromise = null;
    this.lastReconciliationAt = null;
    this.lastReconciliationDurationMs = null;
    this.reconciliationCount = 0;
    this.uploadDirectoryCleanupTimer = null;
    this.logger = options.logger || new DailyLogger({ directory: this.directories.logs || path.join(this.config.dataDir || './data', 'logs'), level: this.config.logLevel || 'info', retentionDays: this.config.logRetentionDays ?? 30 });
    this.store = options.store || new MySqlIndexStore(this.config);
    this.outputWatcher = null;
    this.outputRepairTimers = new Map();
    this.internalFsEvents = new Set();
    this.duplicateIndex = null;
    this.imagesByType = { PC: [], PE: [] };
    this.usedIds = { PC: new Set(), PE: new Set() };
    this.reservationQueue = Promise.resolve();
    this.uploadQueue = [];
    this.activeWorkers = 0;
    this.activeTasks = new Set();
    this.uploadsPaused = false;
  }

  withReservationLock(task) {
    const run = this.reservationQueue.then(task, task);
    this.reservationQueue = run.catch((error) => {
      this.logger.error('Manifest reservation lock failed', { error: error.message });
    });
    return run;
  }

  async save() {
    for (const record of [...this.manifest.images, ...this.manifest.pending]) {
      record.imageUid ||= record.uid || crypto.randomUUID();
      record.uid = record.imageUid;
    }
    const records = [...this.manifest.images, ...this.manifest.pending];
    this.manifest.nextIds = {
      PC: findFirstMissingId(records, 'PC', this.manifest.firstImageId),
      PE: findFirstMissingId(records, 'PE', this.manifest.firstImageId)
    };
    this.manifest.updatedAt = new Date().toISOString();
    await this.store.syncManifest(this.manifest);
  }

  isNestedUploadPath(filePath) {
    return path.dirname(path.resolve(filePath)) !== path.resolve(this.directories.upload);
  }

  async moveFileToError(sourcePath, preferredName = path.basename(sourcePath)) {
    if (!(await exists(sourcePath))) return null;
    await fs.mkdir(this.directories.error, { recursive: true });

    const source = path.resolve(sourcePath);
    const safeName = path.basename(preferredName || path.basename(source));
    const errorRoot = path.resolve(this.directories.error);
    if (path.dirname(source) === errorRoot && path.basename(source) === safeName) return source;

    const extension = path.extname(safeName);
    const stem = path.basename(safeName, extension);
    let destination = path.join(errorRoot, safeName);
    let suffix = 2;
    while (await exists(destination)) {
      destination = path.join(errorRoot, `${stem}__${suffix++}${extension}`);
    }
    await fs.rename(source, destination);
    return destination;
  }

  async collectUploadFiles() {
    const files = [];
    const maximumDepth = Number.isSafeInteger(this.config.upRecursionDepth) && this.config.upRecursionDepth >= 0
      ? this.config.upRecursionDepth
      : 30;
    const pendingDirectories = [{ directory: this.directories.upload, depth: 0 }];

    while (pendingDirectories.length) {
      const current = pendingDirectories.pop();
      let entries;
      try {
        entries = await fs.readdir(current.directory, { withFileTypes: true });
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        throw error;
      }

      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const entryPath = path.join(current.directory, entry.name);
        if (entry.isDirectory()) {
          if (current.depth < maximumDepth) {
            pendingDirectories.push({ directory: entryPath, depth: current.depth + 1 });
          }
        } else if (entry.isFile()) {
          files.push(entryPath);
        }
      }
    }

    return files.sort((left, right) => left.localeCompare(right));
  }

  async removeEmptyUploadDirectories() {
    const uploadRoot = path.resolve(this.directories.upload);
    const directories = [];
    const pendingDirectories = [uploadRoot];

    // Collect the whole directory tree first. Deletion happens only in the
    // final bottom-up pass, after all files in the current batch were handled.
    while (pendingDirectories.length) {
      const directory = pendingDirectories.pop();
      let entries;
      try {
        entries = await fs.readdir(directory, { withFileTypes: true });
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        this.logger.warn('Unable to inspect UP directory', { directory, error: error.message });
        continue;
      }

      if (directory !== uploadRoot) directories.push(directory);
      for (const entry of entries) {
        if (entry.isDirectory()) pendingDirectories.push(path.join(directory, entry.name));
      }
    }

    directories.sort((left, right) => {
      const leftDepth = path.relative(uploadRoot, left).split(path.sep).length;
      const rightDepth = path.relative(uploadRoot, right).split(path.sep).length;
      return rightDepth - leftDepth;
    });

    let removed = 0;
    for (const directory of directories) {
      try {
        const entries = await fs.readdir(directory);
        if (entries.length !== 0) continue;
        await fs.rmdir(directory);
        removed += 1;
      } catch (error) {
        // ENOTEMPTY is expected when a file arrives after the scan; never force-delete it.
        if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) {
          this.logger.warn('Unable to remove empty UP directory', { directory, error: error.message });
        }
      }
    }

    if (removed) this.logger.info('UP directory cleanup completed', { removedDirectories: removed });
    return removed;
  }

  scheduleUploadDirectoryCleanup() {
    if (this.closed) return;
    if (this.uploadDirectoryCleanupTimer) clearTimeout(this.uploadDirectoryCleanupTimer);
    const delay = Number.isSafeInteger(this.config.upDirectoryCleanupDelayMs) && this.config.upDirectoryCleanupDelayMs > 0
      ? this.config.upDirectoryCleanupDelayMs
      : 10000;
    this.uploadDirectoryCleanupTimer = setTimeout(() => {
      this.uploadDirectoryCleanupTimer = null;
      const cleanup = this.queue
        .then(() => this.removeEmptyUploadDirectories())
        .catch((error) => this.logger.error('UP directory cleanup failed', { error: error.message }));
      this.queue = cleanup;
    }, delay);
    this.uploadDirectoryCleanupTimer.unref?.();
  }

  async markUploadFile(sourcePath, reason) {
    if (!(await exists(sourcePath))) return null;
    if (isMarkedUploadFile(sourcePath)) {
      return this.moveFileToError(sourcePath, path.basename(sourcePath));
    }

    const extension = path.extname(sourcePath);
    const originalStem = path.basename(sourcePath, extension)
      .normalize('NFKC')
      .replace(/[^\p{L}\p{N}._-]+/gu, '_')
      .replace(/^\.+|\.+$/g, '')
      .slice(0, 100) || 'upload';
    const base = `${originalStem}__REJECTED_${reason}`;
    const destination = await this.moveFileToError(sourcePath, `${base}${extension}`);
    this.logger.warn('Upload quarantined in images/error', { reason, file: path.basename(destination || sourcePath), source: sourcePath });
    return destination;
  }

  async init() {
    await this.logger.init();
    await Promise.all([
      fs.mkdir(this.directories.upload, { recursive: true }),
      fs.mkdir(this.directories.error, { recursive: true }),
      fs.mkdir(this.directories.pc, { recursive: true }),
      fs.mkdir(this.directories.pe, { recursive: true })
    ]);
    this.logger.info('ImageDepot starting', { dataDir: this.config.dataDir, processingConcurrency: this.config.processingConcurrency });
    await this.store.init(this.directories.index, this.config.firstImageId);
    this.manifest = await this.store.loadManifest(this.config.firstImageId);
    await this.recoverRepairJobs();

    this.initializing = true;
    this.watcher = chokidar.watch(this.directories.upload, {
      ignoreInitial: true,
      awaitWriteFinish: {
        stabilityThreshold: this.config.watchStabilityMs,
        pollInterval: 200
      },
      backend: this.config.watchPolling ? 'polling' : 'auto',
      pollingInterval: this.config.watchPollingInterval,
      depth: this.config.upRecursionDepth,
      followSymlinks: false,
      ignored: (candidate) => path.basename(candidate).startsWith('.')
    });
    this.watcher.on('add', (filePath) => {
      if (this.initializing) this.startupAdded.add(filePath);
      else void this.enqueue(filePath);
    });
    this.watcher.on('error', (error) => this.logger.error('UP watcher error', { error: error.message }));

    this.outputWatcher = chokidar.watch([this.directories.pc, this.directories.pe], {
      ignoreInitial: true,
      persistent: true,
      followSymlinks: false,
      awaitWriteFinish: false,
      ignored: (candidate) => path.basename(candidate).startsWith('.')
    });
    this.outputWatcher.on('unlink', (filePath) => this.handleManagedImageUnlink(filePath));
    this.outputWatcher.on('error', (error) => this.logger.error('Managed image watcher error', { error: error.message }));

    await Promise.all([
      new Promise((resolve, reject) => {
        this.watcher.once('ready', resolve);
        this.watcher.once('error', reject);
      }),
      new Promise((resolve, reject) => {
        this.outputWatcher.once('ready', resolve);
        this.outputWatcher.once('error', reject);
      })
    ]);

    await this.recoverPending();
    await this.reconcileOutputFolders({ forceSave: true });
    await this.compactMissingNumbers();
    this.refreshRuntimeIndexes();
    await this.processExistingUploads();
    this.initializing = false;
    for (const filePath of this.startupAdded) void this.enqueue(filePath);
    this.startupAdded.clear();
    this.initialized = true;
    this.scheduleReconciliation();
    this.logger.info('Image library ready', { total: this.manifest.images.length, PC: this.manifest.images.filter((item) => item.type === 'PC').length, PE: this.manifest.images.filter((item) => item.type === 'PE').length, nextIds: this.manifest.nextIds, reconciliationIntervalMs: this.config.reconciliationIntervalMs });
  }

  async reconcileOutputFolders(options = {}) {
    const startedAt = Date.now();
    const forceSave = options.forceSave === true;
    const previous = new Map(this.manifest.images.map((image) => [recordKey(image), image]));
    const found = new Map();
    let scanned = 0;

    for (const type of ['PC', 'PE']) {
      const folder = type === 'PC' ? this.directories.pc : this.directories.pe;
      const entries = await fs.readdir(folder, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile() || entry.name.startsWith('.')) continue;
        const filePath = path.join(folder, entry.name);
        const match = entry.name.match(ID_WEBP_PATTERN);
        if (!match) {
          await this.moveFileToError(filePath, uniqueUploadName(entry.name)).catch((error) => this.logger.warn('Unable to quarantine unmanaged file', { file: filePath, error: error.message }));
          continue;
        }

        const id = Number(match[1]);
        if (!Number.isSafeInteger(id) || id < this.manifest.firstImageId) {
          await this.moveFileToError(filePath, uniqueUploadName(entry.name)).catch((error) => this.logger.warn('Unable to quarantine out-of-range image', { file: filePath, error: error.message }));
          continue;
        }

        const key = imageKey(type, id);
        if (found.has(key)) {
          await this.moveFileToError(filePath, uniqueUploadName(entry.name)).catch((error) => this.logger.error('Unable to quarantine duplicate image ID', { key: `${type}/${id}`, file: filePath, error: error.message }));
          continue;
        }

        const old = previous.get(key);
        try {
          const stat = await fs.stat(filePath);
          scanned += 1;
          const unchanged = old &&
            old.size === stat.size &&
            old.mtimeMs === stat.mtimeMs &&
            (old.ctimeMs === undefined || old.ctimeMs === stat.ctimeMs) &&
            old.outputSha256 &&
            old.pHash &&
            old.width &&
            old.height;

          // v1.1 indexes do not store ctimeMs. Trust their prior validation once
          // when size/mtime still match, then persist ctimeMs for later cheap scans.
          // A directory entry plus unchanged stat data avoids decoding and hashing
          // all 50k images on every periodic reconciliation pass.
          if (unchanged) {
            const canonicalFile = imageRelativePath(type, id);
            found.set(key, old.file === canonicalFile && old.ctimeMs === stat.ctimeMs
              ? old
              : { ...old, file: canonicalFile, ctimeMs: stat.ctimeMs });
            continue;
          }

          const metadata = await sharp(filePath, {
            limitInputPixels: this.config.maxImagePixels
          }).metadata();
          if (metadata.format !== 'webp' || !metadata.width || !metadata.height) {
            if (old) found.set(key, old);
            this.logger.warn('Ignored invalid or non-WebP managed file', { file: filePath });
            continue;
          }

          const outputSha256 = await fileHash(filePath);
          const pHash = await computePerceptualHash(filePath, this.config.maxImagePixels);
          found.set(key, {
            imageUid: old?.imageUid || old?.uid || crypto.randomUUID(),
            id,
            type,
            file: imageRelativePath(type, id),
            width: metadata.width,
            height: metadata.height,
            size: stat.size,
            mtimeMs: stat.mtimeMs,
            ctimeMs: stat.ctimeMs,
            sourceSha256: old?.sourceSha256 || outputSha256,
            outputSha256,
            pHash,
            addedAt: old?.addedAt || stat.birthtime.toISOString()
          });
        } catch (error) {
          // Do not release an existing ID because of a transient read/permission error.
          if (old) found.set(key, old);
          this.logger.warn('Unable to inspect managed image; existing index entry preserved', { file: filePath, error: error.message });
        }
      }
    }

    const changed = forceSave ||
      previous.size !== found.size ||
      [...found.entries()].some(([key, record]) => previous.get(key) !== record);

    if (changed) {
      this.manifest.images = [...found.values()].sort((a, b) => (
        a.type.localeCompare(b.type) || a.id - b.id
      ));
      await this.save();
      this.refreshRuntimeIndexes();
    }

    const result = {
      scanned,
      indexed: found.size,
      added: [...found.keys()].filter((key) => !previous.has(key)).length,
      removed: [...previous.keys()].filter((key) => !found.has(key)).length,
      changed,
      durationMs: Date.now() - startedAt
    };
    this.lastReconciliationAt = new Date().toISOString();
    this.lastReconciliationDurationMs = result.durationMs;
    this.reconciliationCount += 1;
    return result;
  }

  scheduleReconciliation() {
    const interval = this.config.reconciliationIntervalMs;
    if (this.closed || !Number.isSafeInteger(interval) || interval <= 0) return;
    if (this.reconciliationTimer) clearTimeout(this.reconciliationTimer);
    this.reconciliationTimer = setTimeout(() => {
      this.reconciliationTimer = null;
      void this.enqueueReconciliation();
    }, interval);
    this.reconciliationTimer.unref?.();
  }

  async waitForUploadsIdle() {
    while (this.activeWorkers > 0 || this.uploadQueue.length > 0) {
      if (this.activeTasks.size) await Promise.allSettled([...this.activeTasks]);
      else await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  enqueueReconciliation() {
    if (this.closed) return Promise.resolve(null);
    if (this.reconciliationPromise) return this.reconciliationPromise;

    const run = this.queue.then(async () => {
      if (this.closed) return null;
      this.uploadsPaused = true;
      try {
        await this.waitForUploadsIdle();
        if (this.closed) return null;
        this.logger.info('Starting scheduled PC/PE reconciliation.');
        const result = await this.withReservationLock(async () => {
          const summary = await this.reconcileOutputFolders();
          const repairs = await this.compactMissingNumbers();
          this.refreshRuntimeIndexes();
          return { ...summary, repairs };
        });
        this.logger.info('Scheduled reconciliation completed', result);
        return result;
      } catch (error) {
        this.integrityBlocked = true;
        this.initialized = false;
        this.uploadsPaused = true;
        this.logger.error('Scheduled reconciliation failed; service is held unready until restart/recovery', { error: error.message });
        return null;
      } finally {
        if (!this.integrityBlocked) {
          this.uploadsPaused = false;
          this.pumpUploadQueue();
        }
      }
    });

    this.reconciliationPromise = run
      .catch((error) => {
        this.integrityBlocked = true;
        this.initialized = false;
        this.uploadsPaused = true;
        this.logger.error('Scheduled reconciliation failed; service is held unready until restart/recovery', { error: error.message });
        return null;
      })
      .finally(() => {
        this.reconciliationPromise = null;
        if (!this.integrityBlocked) this.scheduleReconciliation();
      });
    this.queue = this.reconciliationPromise;
    return this.reconciliationPromise;
  }

  refreshRuntimeIndexes() {
    const records = [...this.manifest.images, ...this.manifest.pending];
    this.imagesByType = {
      PC: this.manifest.images.filter((image) => image.type === 'PC'),
      PE: this.manifest.images.filter((image) => image.type === 'PE')
    };
    this.usedIds = {
      PC: new Set(records.filter((image) => image.type === 'PC').map((image) => Number(image.id))),
      PE: new Set(records.filter((image) => image.type === 'PE').map((image) => Number(image.id)))
    };
    this.manifest.nextIds = {
      PC: findFirstMissingId(records, 'PC', this.manifest.firstImageId),
      PE: findFirstMissingId(records, 'PE', this.manifest.firstImageId)
    };
    this.duplicateIndex = this.createDuplicateIndex(records);
  }

  reserveNextId(type) {
    const used = this.usedIds[type];
    if (!used) throw new Error('Unsupported image category: ' + type);
    let candidate = Number(this.manifest.nextIds?.[type]) || this.manifest.firstImageId;
    while (used.has(candidate)) candidate += 1;
    used.add(candidate);
    let next = candidate + 1;
    while (used.has(next)) next += 1;
    this.manifest.nextIds[type] = next;
    return candidate;
  }

  releaseReservedId(type, id) {
    const used = this.usedIds[type];
    if (!used) return;
    used.delete(Number(id));
    const current = Number(this.manifest.nextIds?.[type]) || this.manifest.firstImageId;
    let next = Math.min(current, Number(id));
    while (used.has(next)) next += 1;
    this.manifest.nextIds[type] = next;
  }

  removeFromDuplicateIndex(record) {
    if (!this.duplicateIndex || !record) return;
    const targetKey = recordKey(record);
    for (const [hash, image] of this.duplicateIndex.exact) {
      if (recordKey(image) === targetKey) this.duplicateIndex.exact.delete(hash);
    }
    this.duplicateIndex.perceptual = this.duplicateIndex.perceptual.filter((image) => recordKey(image) !== targetKey);
    for (const band of this.duplicateIndex.bands) {
      for (const [value, bucket] of band) {
        const remaining = bucket.filter((image) => recordKey(image) !== targetKey);
        if (remaining.length) band.set(value, remaining);
        else band.delete(value);
      }
    }
  }

  async recoverRepairJobs() {
    const jobs = await this.store.getOpenRepairJobs();
    const unresolved = [];
    for (const job of jobs) {
      const source = resolveManagedRelativePath(this.directories.root, job.sourcePath, job.type);
      const temporary = resolveManagedRelativePath(this.directories.root, job.temporaryPath, job.type);
      const target = resolveManagedRelativePath(this.directories.root, job.targetPath, job.type);
      if (!source || !temporary || !target) {
        await this.store.updateRepairJobState(job.id, 'blocked', 'Repair journal contains an unsafe or invalid relative path.');
        this.logger.error('Image repair recovery rejected an unsafe journal path', { jobId: job.id, type: job.type });
        unresolved.push(job.id);
        continue;
      }
      const sourceExists = await exists(source);
      const temporaryExists = await exists(temporary);
      const targetExists = await exists(target);
      try {
        if (targetExists && !sourceExists && !temporaryExists) {
          await this.store.commitRepairJob(job);
          this.logger.warn('Recovered completed filesystem move from repair journal', { jobId: job.id, target: job.targetPath });
          continue;
        }
        if (temporaryExists && !sourceExists && !targetExists) {
          await fs.rename(temporary, target);
          await this.store.updateRepairJobState(job.id, 'moved');
          await this.store.commitRepairJob(job);
          this.logger.warn('Completed staged image repair after restart', { jobId: job.id, target: job.targetPath });
          continue;
        }
        if (sourceExists && !temporaryExists && !targetExists) {
          await fs.rename(source, temporary);
          await this.store.updateRepairJobState(job.id, 'staged');
          await fs.rename(temporary, target);
          await this.store.updateRepairJobState(job.id, 'moved');
          await this.store.commitRepairJob(job);
          this.logger.warn('Resumed interrupted image repair after restart', { jobId: job.id, target: job.targetPath });
          continue;
        }
        const message = 'Repair paths are ambiguous; no file was overwritten or deleted.';
        await this.store.updateRepairJobState(job.id, 'blocked', message);
        this.logger.error('Image repair recovery requires manual review', { jobId: job.id, sourceExists, temporaryExists, targetExists });
        unresolved.push(job.id);
      } catch (error) {
        await this.store.updateRepairJobState(job.id, 'blocked', error.message).catch(() => {});
        this.logger.error('Image repair recovery failed; journal retained', { jobId: job.id, error: error.message });
        unresolved.push(job.id);
      }
    }
    if (unresolved.length) {
      throw new Error('Image repair recovery is blocked by unresolved repair_jobs: ' + unresolved.join(', '));
    }
    this.manifest = await this.store.loadManifest(this.config.firstImageId);
  }

  excludeMissingImageFromRuntime(type, id) {
    const record = this.manifest.images.find((image) => image.type === type && image.id === Number(id));
    if (!record) return;
    this.imagesByType[type] = this.imagesByType[type].filter((image) => image.id !== Number(id));
    this.removeFromDuplicateIndex(record);
  }

  handleManagedImageUnlink(filePath) {
    const resolved = path.resolve(filePath);
    if (this.internalFsEvents.has(resolved) || this.closed) return;
    const type = resolved.startsWith(path.resolve(this.directories.pc) + path.sep) ? 'PC'
      : resolved.startsWith(path.resolve(this.directories.pe) + path.sep) ? 'PE' : null;
    const match = path.basename(resolved).match(ID_WEBP_PATTERN);
    if (!type || !match) return;
    this.excludeMissingImageFromRuntime(type, Number(match[1]));
    const oldTimer = this.outputRepairTimers.get(type);
    if (oldTimer) clearTimeout(oldTimer);
    const timer = setTimeout(() => {
      this.outputRepairTimers.delete(type);
      void this.reconcileManagedImages(type, 'filesystem-unlink');
    }, this.config.imageDeleteConfirmMs);
    timer.unref?.();
    this.outputRepairTimers.set(type, timer);
  }

  async reconcileManagedImages(type, trigger) {
    if (this.closed) return;
    this.uploadsPaused = true;
    try {
      await this.waitForUploadsIdle();
      if (this.closed) return;
      await this.withReservationLock(async () => {
        const repairs = await this.compactType(type);
        this.refreshRuntimeIndexes();
        this.logger.info('Managed image deletion reconciliation completed', { type, trigger, ...repairs });
      });
    } catch (error) {
      this.integrityBlocked = true;
      this.initialized = false;
      this.uploadsPaused = true;
      this.logger.error('Managed image integrity is blocked; service is held unready until restart/recovery', { type, trigger, error: error.message });
    } finally {
      if (!this.integrityBlocked && !this.closed) {
        this.uploadsPaused = false;
        this.pumpUploadQueue();
      }
    }
  }

  async compactMissingNumbers() {
    const result = {};
    for (const type of ['PC', 'PE']) result[type] = await this.compactType(type);
    return result;
  }

  async compactType(type) {
    const folder = type === 'PC' ? this.directories.pc : this.directories.pe;
    const entries = await fs.readdir(folder, { withFileTypes: true });
    const ids = new Set(entries
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name.match(ID_WEBP_PATTERN))
      .filter(Boolean)
      .map((match) => Number(match[1]))
      .filter((id) => Number.isSafeInteger(id) && id >= this.manifest.firstImageId));
    const missingRecords = this.manifest.images.filter((image) => image.type === type && !ids.has(image.id));
    for (const missing of missingRecords) {
      await this.store.deleteImage(type, missing.id);
      this.logger.warn('Removed missing image record after directory entry confirmation', { type, id: missing.id, imageUid: missing.imageUid });
    }
    if (missingRecords.length) {
      const missingIds = new Set(missingRecords.map((image) => image.id));
      this.manifest.images = this.manifest.images.filter((image) => !(image.type === type && missingIds.has(image.id)));
    }
    let moved = 0;
    for (;;) {
      const sorted = [...ids].sort((a, b) => a - b);
      if (!sorted.length) break;
      let gap = this.manifest.firstImageId;
      for (const id of sorted) {
        if (id === gap) gap += 1;
        else if (id > gap) break;
      }
      const tailId = sorted[sorted.length - 1];
      if (gap >= tailId) break;
      const record = this.manifest.images.find((image) => image.type === type && image.id === tailId);
      if (!record) {
        this.logger.error('Cannot compact image numbering because the tail file has no database record', { type, tailId, gap });
        break;
      }
      const source = path.join(folder, tailId + '.webp');
      const target = path.join(folder, gap + '.webp');
      if (await exists(target)) {
        this.logger.error('Cannot compact image numbering because the target path already exists', { type, gap, tailId });
        break;
      }
      const temporary = path.join(folder, '.repair-' + crypto.randomUUID() + '.tmp');
      const relative = (value) => path.relative(this.directories.root, value).split(path.sep).join('/');
      const jobData = {
        type,
        missingId: gap,
        sourceId: tailId,
        imageUid: record.imageUid || record.uid,
        sourcePath: relative(source),
        temporaryPath: relative(temporary),
        targetPath: relative(target)
      };
      const jobId = await this.store.createRepairJob(jobData);
      const job = { id: jobId, ...jobData };
      try {
        this.internalFsEvents.add(path.resolve(source));
        await fs.rename(source, temporary);
        await this.store.updateRepairJobState(jobId, 'staged');
        await fs.rename(temporary, target);
        await this.store.updateRepairJobState(jobId, 'moved');
        await this.store.commitRepairJob(job);
      } catch (error) {
        await this.store.updateRepairJobState(jobId, 'blocked', error.message).catch(() => {});
        this.logger.error('Image number compaction interrupted; repair journal retained', { jobId, type, gap, tailId, error: error.message });
        throw new Error('Image number compaction is blocked; repair job ' + jobId + ' requires recovery.', { cause: error });
      } finally {
        const sourceKey = path.resolve(source);
        const timer = setTimeout(() => this.internalFsEvents.delete(sourceKey), 10000);
        timer.unref?.();
      }
      this.manifest.images = this.manifest.images.filter((image) => !(image.type === type && image.id === gap) && image.imageUid !== record.imageUid);
      record.id = gap;
      record.file = type + '/' + gap + '.webp';
      this.manifest.images.push(record);
      ids.delete(tailId);
      ids.add(gap);
      moved += 1;
      this.logger.info('Image number compacted from tail', { type, fromId: tailId, toId: gap, imageUid: record.imageUid });
    }
    if (moved || missingRecords.length) {
      this.manifest.images.sort((a, b) => a.type.localeCompare(b.type) || a.id - b.id);
      this.manifest.nextIds = {
        PC: findFirstMissingId([...this.manifest.images, ...this.manifest.pending], 'PC', this.manifest.firstImageId),
        PE: findFirstMissingId([...this.manifest.images, ...this.manifest.pending], 'PE', this.manifest.firstImageId)
      };
    }
    return { moved };
  }

  createDuplicateIndex(records) {
    const index = {
      exact: new Map(),
      perceptual: [],
      bands: Array.from({ length: PHASH_BANDS }, () => new Map())
    };
    for (const record of records) this.addToDuplicateIndex(index, record);
    return index;
  }

  addToDuplicateIndex(index, record) {
    if (!['PC', 'PE'].includes(record.type) || !Number.isSafeInteger(record.id)) return;
    if (record.sourceSha256 && !index.exact.has(record.sourceSha256)) {
      index.exact.set(record.sourceSha256, record);
    }
    if (record.outputSha256 && !index.exact.has(record.outputSha256)) {
      index.exact.set(record.outputSha256, record);
    }
    if (!/^[a-f0-9]{16}$/i.test(record.pHash || '')) return;
    index.perceptual.push(record);
    for (let band = 0; band < PHASH_BANDS; band += 1) {
      const value = record.pHash.slice(band * 2, band * 2 + 2).toLowerCase();
      const bucket = index.bands[band].get(value) || [];
      bucket.push(record);
      index.bands[band].set(value, bucket);
    }
  }

  findDuplicate(sourceSha256, pHash, duplicateIndex) {
    const exact = duplicateIndex.exact.get(sourceSha256);
    if (exact) return { kind: 'DUPLICATE', image: exact, distance: 0 };

    const threshold = this.config.duplicatePhashMaxDistance ?? 5;
    if (threshold <= 0 || !pHash) return null;

    // For the default small Hamming threshold, split the 64-bit hash into
    // eight byte bands. A match within five bits must share at least one band.
    // This safely narrows 50k records to a much smaller candidate set.
    let candidates;
    if (threshold < PHASH_BANDS) {
      const candidateSet = new Map();
      for (let band = 0; band < PHASH_BANDS; band += 1) {
        const value = pHash.slice(band * 2, band * 2 + 2).toLowerCase();
        for (const record of duplicateIndex.bands[band].get(value) || []) {
          candidateSet.set(recordKey(record), record);
        }
      }
      candidates = candidateSet.values();
    } else {
      candidates = duplicateIndex.perceptual;
    }

    let best = null;
    for (const record of candidates) {
      const distance = perceptualHashDistance(pHash, record.pHash);
      if (distance <= threshold && (!best || distance < best.distance)) {
        best = { kind: 'SIMILAR', image: record, distance };
      }
    }
    return best;
  }

  async recoverPending() {
    const completed = [];
    const staleKeys = new Set();
    const malformedPending = new Set();
    const failedKeys = new Set();
    const sourceFilesToRemove = [];
    const failedSources = [];

    for (const pending of [...this.manifest.pending]) {
      if (!Number.isSafeInteger(pending.id) || pending.id < this.manifest.firstImageId ||
          !['PC', 'PE'].includes(pending.type) || typeof pending.sourceName !== 'string' ||
          !resolveUploadRelativePath(this.directories.upload, pending.sourceName)) {
        this.logger.error('Ignoring malformed pending index entry');
        malformedPending.add(pending);
        if (['PC', 'PE'].includes(pending.type) && Number.isSafeInteger(pending.id)) {
          staleKeys.add(imageKey(pending.type, pending.id));
        }
        continue;
      }
      pending.file = imageRelativePath(pending.type, pending.id);
      const sourcePath = resolveUploadRelativePath(this.directories.upload, pending.sourceName);
      const targetPath = path.join(this.directories.root, pending.file);
      try {
        if (await exists(targetPath) || await exists(sourcePath)) {
          const record = await this.createPendingOutput(pending, sourcePath);
          completed.push(record);
          if (await exists(sourcePath)) sourceFilesToRemove.push(sourcePath);
        } else {
          staleKeys.add(recordKey(pending));
          this.logger.warn('Discarded stale pending image; source and output are missing', { type: pending.type, id: pending.id });
        }
      } catch (error) {
        failedKeys.add(recordKey(pending));
        if (await exists(sourcePath)) failedSources.push(sourcePath);
        this.logger.error('Could not recover pending image', { type: pending.type, id: pending.id, error: error.message });
      }
    }

    if (completed.length || staleKeys.size || malformedPending.size || failedKeys.size) {
      const completedKeys = new Set(completed.map(recordKey));
      for (const record of completed) {
        const index = this.manifest.images.findIndex((image) => recordKey(image) === recordKey(record));
        if (index >= 0) this.manifest.images[index] = record;
        else this.manifest.images.push(record);
      }
      this.manifest.pending = this.manifest.pending.filter(
        (item) => !malformedPending.has(item) &&
          !completedKeys.has(recordKey(item)) &&
          !staleKeys.has(recordKey(item)) &&
          !failedKeys.has(recordKey(item))
      );
      await this.save();
      for (const sourcePath of sourceFilesToRemove) await fs.unlink(sourcePath).catch(() => {});
      for (const sourcePath of failedSources) {
        await this.markUploadFile(sourcePath, 'PROCESSING_ERROR').catch((error) => {
          this.logger.error('Unable to quarantine failed recovery input', { source: sourcePath, error: error.message });
        });
      }
    }
  }

  async processExistingUploads() {
    const files = await this.collectUploadFiles();
    const candidates = [];

    for (const sourcePath of files) {
      if (isMarkedUploadFile(sourcePath)) {
        await this.moveFileToError(sourcePath, path.basename(sourcePath)).catch((error) => {
          this.logger.error('Unable to migrate previously marked upload to error directory', { source: sourcePath, error: error.message });
        });
      } else {
        candidates.push(sourcePath);
      }
    }

    await this.processFilesWithConcurrency(candidates);
    await this.removeEmptyUploadDirectories();
  }

  async processFilesWithConcurrency(files) {
    let cursor = 0;
    const concurrency = Math.max(1, Math.min(32, this.config.processingConcurrency || 2));
    const worker = async () => {
      this.activeWorkers += 1;
      try {
        while (cursor < files.length) {
          const current = files[cursor++];
          await this.processUpload(current).catch((error) => {
            this.logger.error('Upload worker failed', { file: current, error: error.message });
          });
        }
      } finally {
        this.activeWorkers -= 1;
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, () => worker()));
  }
  async markDuplicate(sourcePath, match) {
    const extension = path.extname(sourcePath);
    const originalStem = path.basename(sourcePath, extension)
      .replace(/__(?:DUPLICATE_OF|SIMILAR_TO)_(?:PC|PE)_\d+(?:__\d+)?$/i, '')
      .slice(0, 100) || 'image';
    const marker = match.kind === 'DUPLICATE' ? 'DUPLICATE_OF' : 'SIMILAR_TO';
    const base = `${originalStem}__${marker}_${match.image.type}_${match.image.id}`;
    const destination = await this.moveFileToError(sourcePath, `${base}${extension}`);

    this.logger.info(match.kind === 'DUPLICATE' ? 'Exact duplicate quarantined' : 'Visual similar image quarantined', {
      file: path.basename(destination || sourcePath),
      matchedImage: `${match.image.type}/${match.image.id}`,
      pHashDistance: match.distance,
      pixelMetrics: match.pixelMetrics || null,
      duplicateReason: match.duplicateReason || null
    });
    return destination;
  }

  async inspectUpload(sourcePath) {
    if (!(await exists(sourcePath)) || isMarkedUploadFile(sourcePath)) return null;
    let stat;
    try {
      stat = await fs.lstat(sourcePath);
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
    // Never let an UP symlink redirect image processing outside the upload tree.
    if (!stat.isFile() || stat.isSymbolicLink()) {
      this.logger.warn('Ignoring non-regular upload entry', { file: path.basename(sourcePath) });
      return null;
    }
    if (stat.size === 0) {
      await this.markUploadFile(sourcePath, 'EMPTY');
      return null;
    }
    if (stat.size > this.config.maxInputBytes) {
      await this.markUploadFile(sourcePath, 'TOO_LARGE');
      return null;
    }

    let metadata;
    try {
      metadata = await sharp(sourcePath, {
        animated: true,
        limitInputPixels: this.config.maxImagePixels
      }).metadata();
    } catch {
      await this.markUploadFile(sourcePath, 'NOT_IMAGE');
      return null;
    }

    if (!metadata.width || !metadata.height || !metadata.format) {
      await this.markUploadFile(sourcePath, 'NOT_IMAGE');
      return null;
    }
    if (!SUPPORTED_IMAGE_FORMATS.has(metadata.format)) {
      await this.markUploadFile(sourcePath, 'UNSUPPORTED_FORMAT');
      return null;
    }

    // Decode a small raster to catch corrupt files with plausible headers.
    try {
      await sharp(sourcePath, {
        animated: true,
        limitInputPixels: this.config.maxImagePixels
      })
        .rotate()
        .resize(1, 1, { fit: 'inside' })
        .toBuffer();
    } catch {
      await this.markUploadFile(sourcePath, 'NOT_IMAGE');
      return null;
    }

    let sourceSha256;
    let pHash;
    try {
      sourceSha256 = await fileHash(sourcePath);
      pHash = await computePerceptualHash(sourcePath, this.config.maxImagePixels);
    } catch (error) {
      this.logger.warn('Unable to hash image; quarantining input', { file: sourcePath, error: error.message });
      await this.markUploadFile(sourcePath, 'NOT_IMAGE');
      return null;
    }

    const dimensions = orientedSize(metadata);
    return {
      sourceSha256,
      pHash,
      width: dimensions.width,
      height: dimensions.height
    };
  }

  async preparePending(sourcePath, inspection, duplicateIndex) {
    if (!inspection || !(await exists(sourcePath))) return null;

    const exactMatch = this.findDuplicate(inspection.sourceSha256, null, duplicateIndex);
    if (exactMatch) {
      await this.markDuplicate(sourcePath, exactMatch);
      return null;
    }

    const similarMatch = this.findDuplicate(inspection.sourceSha256, inspection.pHash, duplicateIndex);
    if (similarMatch) {
      let match = similarMatch;
      if (this.config.duplicatePixelCompare !== false) {
        const existingPath = managedImagePath(this.directories.root, similarMatch.image);
        try {
          if (await exists(existingPath)) {
            const pixelMetrics = await comparePixelImages(sourcePath, existingPath, {
              maxImagePixels: this.config.maxImagePixels,
              chunkRows: this.config.duplicatePixelCompareChunkRows
            });
            if (isReencodedDuplicate(pixelMetrics, {
              maxMae: this.config.duplicatePixelMaeMax,
              minPsnrDb: this.config.duplicatePixelPsnrMinDb
            })) {
              match = {
                ...similarMatch,
                kind: 'DUPLICATE',
                pixelMetrics,
                duplicateReason: pixelMetrics.pixelIdentical ? 'PIXELS_IDENTICAL' : 'REENCODED_PIXEL_MATCH'
              };
            } else {
              match = { ...similarMatch, pixelMetrics };
            }
          }
        } catch (error) {
          this.logger.warn('Pixel-level duplicate comparison failed; preserving pHash similarity classification', {
            source: sourcePath,
            matchedImage: `${similarMatch.image.type}/${similarMatch.image.id}`,
            error: error.message
          });
        }
      }
      await this.markDuplicate(sourcePath, match);
      return null;
    }

    const type = classifyImage(inspection.width, inspection.height, this.config.pcMinAspectRatio);
    const id = this.reserveNextId(type);
    return {
      id,
      type,
      file: imageRelativePath(type, id),
      sourceName: path.relative(this.directories.upload, sourcePath).split(path.sep).join('/'),
      imageUid: crypto.randomUUID(),
      sourceSha256: inspection.sourceSha256,
      pHash: inspection.pHash,
      width: inspection.width,
      height: inspection.height,
      startedAt: new Date().toISOString()
    };
  }

  enqueue(filePath) {
    if (this.closed || this.queued.has(filePath)) return Promise.resolve();
    this.queued.add(filePath);
    let resolveTask;
    const result = new Promise((resolve) => { resolveTask = resolve; });
    this.uploadQueue.push({ filePath, resolve: resolveTask });
    this.pumpUploadQueue();
    return result;
  }

  pumpUploadQueue() {
    const concurrency = Math.max(1, Math.min(32, this.config.processingConcurrency || 2));
    while (!this.uploadsPaused && this.activeWorkers < concurrency && this.uploadQueue.length) {
      const item = this.uploadQueue.shift();
      this.activeWorkers += 1;
      const task = this.processUpload(item.filePath)
        .catch((error) => this.logger.error('UP processing task failed', { file: item.filePath, error: error.message }))
        .finally(() => {
          this.activeWorkers -= 1;
          this.queued.delete(item.filePath);
          this.activeTasks.delete(task);
          item.resolve();
          if (this.isNestedUploadPath(item.filePath)) this.scheduleUploadDirectoryCleanup();
          this.pumpUploadQueue();
        });
      this.activeTasks.add(task);
    }
  }

  async processUpload(sourcePath) {
    if (isMarkedUploadFile(sourcePath)) {
      await this.moveFileToError(sourcePath, path.basename(sourcePath));
      return;
    }

    let inspection;
    try {
      inspection = await this.inspectUpload(sourcePath);
    } catch (error) {
      this.logger.error('Unable to inspect upload; quarantining input', { file: sourcePath, error: error.message });
      await this.markUploadFile(sourcePath, 'PROCESSING_ERROR').catch((markError) => {
        this.logger.error('Unable to quarantine failed upload', { file: sourcePath, error: markError.message });
      });
      return;
    }
    if (!inspection) return;

    let pending;
    try {
      pending = await this.withReservationLock(async () => {
        const duplicateIndex = this.duplicateIndex || this.createDuplicateIndex([...this.manifest.images, ...this.manifest.pending]);
        const prepared = await this.preparePending(sourcePath, inspection, duplicateIndex);
        if (!prepared) return null;
        this.manifest.pending.push(prepared);
        try {
          await this.store.insertPending(prepared);
        } catch (error) {
          this.manifest.pending = this.manifest.pending.filter((item) => recordKey(item) !== recordKey(prepared));
          this.releaseReservedId(prepared.type, prepared.id);
          throw error;
        }
        this.addToDuplicateIndex(this.duplicateIndex, prepared);
        this.logger.debug('Image processing slot reserved', { file: sourcePath, image: `${prepared.type}/${prepared.id}` });
        return prepared;
      });
    } catch (error) {
      this.logger.error('Unable to reserve upload; quarantining input', { file: sourcePath, error: error.message });
      await this.markUploadFile(sourcePath, 'PROCESSING_ERROR').catch((markError) => {
        this.logger.error('Unable to quarantine failed upload', { file: sourcePath, error: markError.message });
      });
      return;
    }
    if (!pending) return;

    try {
      const record = await this.createPendingOutput(pending, sourcePath);
      await this.withReservationLock(async () => {
        await this.store.commitUpload(record, pending);
        this.manifest.images.push(record);
        this.manifest.pending = this.manifest.pending.filter((item) => recordKey(item) !== recordKey(pending));
        this.removeFromDuplicateIndex(pending);
        this.addToDuplicateIndex(this.duplicateIndex, record);
        this.imagesByType[record.type].push(record);
      });
      if (await exists(sourcePath)) await fs.unlink(sourcePath);
      this.logger.info('Image imported', { source: path.basename(sourcePath), image: pending.file, type: pending.type, id: pending.id });
    } catch (error) {
      await this.withReservationLock(async () => {
        await this.store.removePending(pending);
        this.manifest.pending = this.manifest.pending.filter((item) => recordKey(item) !== recordKey(pending));
        this.removeFromDuplicateIndex(pending);
        this.releaseReservedId(pending.type, pending.id);
      });
      await this.markUploadFile(sourcePath, 'PROCESSING_ERROR').catch((markError) => {
        this.logger.error('Unable to quarantine failed upload', { file: sourcePath, error: markError.message });
      });
      this.logger.error('Image conversion or commit failed', { file: sourcePath, image: pending.file, error: error.message });
    }
  }
  async createPendingOutput(pending, sourcePath) {
    const targetPath = path.join(this.directories.root, imageRelativePath(pending.type, pending.id));
    const temporaryPath = `${targetPath}.${process.pid}.${crypto.randomBytes(5).toString('hex')}.tmp`;
    await fs.mkdir(path.dirname(targetPath), { recursive: true });

    if (!(await exists(targetPath))) {
      if (!(await exists(sourcePath))) throw new Error('Both pending source and output file are missing.');
      const metadata = await sharp(sourcePath, {
        animated: true,
        limitInputPixels: this.config.maxImagePixels
      }).metadata();
      if (metadata.format === 'webp') {
        await fs.copyFile(sourcePath, temporaryPath, constants.COPYFILE_EXCL);
      } else {
        await sharp(sourcePath, {
          animated: true,
          limitInputPixels: this.config.maxImagePixels
        })
          .rotate()
          .webp({ quality: this.config.webpQuality })
          .toFile(temporaryPath);
      }
      await fs.rename(temporaryPath, targetPath);
    }

    const outputMetadata = await sharp(targetPath).metadata();
    if (outputMetadata.format !== 'webp') throw new Error('The output file is not valid WebP.');
    const stat = await fs.stat(targetPath);
    const outputSha256 = await fileHash(targetPath);
    const pHash = pending.pHash || await computePerceptualHash(targetPath, this.config.maxImagePixels);
    return {
      imageUid: pending.imageUid || pending.uid || crypto.randomUUID(),
      id: pending.id,
      type: pending.type,
      file: imageRelativePath(pending.type, pending.id),
      width: outputMetadata.width || pending.width,
      height: outputMetadata.height || pending.height,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      ctimeMs: stat.ctimeMs,
      sourceSha256: pending.sourceSha256 || outputSha256,
      outputSha256,
      pHash,
      addedAt: pending.startedAt || new Date().toISOString()
    };
  }

  async removeMissingImage(type, id) {
    return this.handleMissingImage(type, id);
  }

  async handleMissingImage(type, id) {
    const record = this.manifest.images.find((image) => image.type === type && image.id === Number(id));
    if (!record) return;
    this.excludeMissingImageFromRuntime(type, id);
    this.logger.warn('Random API found a missing managed image; scheduling number compaction', { type, id });
    const oldTimer = this.outputRepairTimers.get(type);
    if (oldTimer) clearTimeout(oldTimer);
    const timer = setTimeout(() => {
      this.outputRepairTimers.delete(type);
      void this.reconcileManagedImages(type, 'api-missing-image');
    }, this.config.imageDeleteConfirmMs);
    timer.unref?.();
    this.outputRepairTimers.set(type, timer);
  }

  pickRandom(type) {
    const candidates = this.imagesByType[type];
    if (!candidates || !candidates.length) return null;
    return candidates[crypto.randomInt(0, candidates.length)];
  }

  getStats() {
    const pc = this.imagesByType.PC.length;
    const pe = this.imagesByType.PE.length;
    return {
      total: pc + pe,
      PC: pc,
      PE: pe,
      pending: this.manifest.pending.length,
      processing: { concurrency: this.config.processingConcurrency || 2, activeWorkers: this.activeWorkers, queuedFiles: this.uploadQueue.length },
      nextIds: { ...this.manifest.nextIds },
      reconciliation: {
        intervalMs: this.config.reconciliationIntervalMs,
        lastCompletedAt: this.lastReconciliationAt,
        lastDurationMs: this.lastReconciliationDurationMs,
        completedRuns: this.reconciliationCount
      },
      updatedAt: this.manifest.updatedAt
    };
  }

  async close() {
    this.closed = true;
    this.uploadsPaused = this.integrityBlocked;
    if (this.reconciliationTimer) {
      clearTimeout(this.reconciliationTimer);
      this.reconciliationTimer = null;
    }
    if (this.uploadDirectoryCleanupTimer) {
      clearTimeout(this.uploadDirectoryCleanupTimer);
      this.uploadDirectoryCleanupTimer = null;
    }
    for (const timer of this.outputRepairTimers.values()) clearTimeout(timer);
    this.outputRepairTimers.clear();
    if (this.watcher) {
      await this.watcher.close();
      this.watcher = null;
    }
    if (this.outputWatcher) {
      await this.outputWatcher.close();
      this.outputWatcher = null;
    }
    // Let an in-flight reconciliation finish before resuming queued uploads.
    await this.queue.catch(() => {});
    this.uploadsPaused = false;
    while (this.activeTasks.size || (!this.integrityBlocked && this.uploadQueue.length)) {
      if (!this.integrityBlocked && this.uploadQueue.length) this.pumpUploadQueue();
      if (this.activeTasks.size) await Promise.allSettled([...this.activeTasks]);
      else if (this.uploadQueue.length) await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await this.reservationQueue.catch(() => {});
    await this.removeEmptyUploadDirectories().catch((error) => {
      this.logger.warn('Final UP directory cleanup failed', { error: error.message });
    });
    this.initialized = false;
    this.logger.info('ImageDepot stopped');
    await this.logger.close();
    await this.store.close();
  }
}
