import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { ImageLibrary } from './library.js';
import { MemoryIndexStore } from './testing/memory-store.js';

async function createFixture(options = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'image-depot-library-'));
  const root = path.join(dataDir, 'images');
  const directories = {
    root,
    images: root,
    upload: path.join(root, 'UP'),
    error: path.join(root, 'error'),
    logs: path.join(dataDir, 'logs'),
    pc: path.join(root, 'PC'),
    pe: path.join(root, 'PE'),
    index: path.join(dataDir, 'index.json')
  };
  await Promise.all([
    fs.mkdir(directories.upload, { recursive: true }),
    fs.mkdir(directories.error, { recursive: true }),
    fs.mkdir(directories.logs, { recursive: true }),
    fs.mkdir(directories.pc, { recursive: true }),
    fs.mkdir(directories.pe, { recursive: true })
  ]);
  const config = {
    firstImageId: 1001,
    webpQuality: 85,
    maxImagePixels: options.maxImagePixels ?? 60000000,
    maxInputBytes: options.maxInputBytes ?? 50 * 1024 * 1024,
    pcMinAspectRatio: 1,
    duplicatePhashMaxDistance: 5,
    duplicatePixelCompare: true,
    duplicatePixelMaeMax: 3,
    duplicatePixelPsnrMinDb: 35,
    duplicatePixelCompareChunkRows: 16,
    processingConcurrency: options.processingConcurrency ?? 2,
    logLevel: 'off',
    logRetentionDays: 30,
    reconciliationIntervalMs: options.reconciliationIntervalMs ?? 0,
    watchStabilityMs: 100,
    watchPolling: false,
    watchPollingInterval: 100,
    upRecursionDepth: options.upRecursionDepth ?? 30,
    upDirectoryCleanupDelayMs: options.upDirectoryCleanupDelayMs ?? 50,
    imageDeleteConfirmMs: options.imageDeleteConfirmMs ?? 100
  };
  const library = new ImageLibrary({ config, directories, store: new MemoryIndexStore() });
  await library.init();
  return { dataDir, directories, library };
}

async function waitFor(predicate, timeoutMs = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('Timed out waiting for ImageDepot operation.');
}

function svgImage(type, variant = 0) {
  if (type === 'PC') {
    return Buffer.from(`<svg width="120" height="60" xmlns="http://www.w3.org/2000/svg"><rect width="120" height="60" fill="#fff"/><rect x="${variant}" y="0" width="120" height="28" fill="#000"/><circle cx="88" cy="44" r="9" fill="#777"/></svg>`);
  }
  return Buffer.from(`<svg width="60" height="120" xmlns="http://www.w3.org/2000/svg"><rect width="60" height="120" fill="#fff"/><rect x="0" y="${variant}" width="28" height="120" fill="#000"/><circle cx="44" cy="88" r="9" fill="#777"/></svg>`);
}

test('supports a disabled pixel-count limit while preserving landscape and portrait classification', async () => {
  const fixture = await createFixture({ maxImagePixels: false });
  try {
    assert.equal(fixture.library.config.maxImagePixels, false);
    await sharp(svgImage('PC')).png().toFile(path.join(fixture.directories.upload, 'landscape.png'));
    await sharp(svgImage('PE')).png().toFile(path.join(fixture.directories.upload, 'portrait.png'));
    await waitFor(() => fixture.library.manifest.images.length === 2);
    assert.deepEqual(
      fixture.library.manifest.images.map((image) => image.type).sort(),
      ['PC', 'PE']
    );
  } finally {
    await fixture.library.close();
    await fs.rm(fixture.dataDir, { recursive: true, force: true });
  }
});

test('allocates PC and PE image IDs independently', async () => {
  const fixture = await createFixture();
  try {
    await sharp(svgImage('PC')).png().toFile(path.join(fixture.directories.upload, 'landscape.png'));
    await sharp(svgImage('PE')).png().toFile(path.join(fixture.directories.upload, 'portrait.png'));
    await waitFor(() => fixture.library.manifest.images.length === 2);
    const pc = fixture.library.manifest.images.find((image) => image.type === 'PC');
    const pe = fixture.library.manifest.images.find((image) => image.type === 'PE');
    assert.equal(pc.id, 1001);
    assert.equal(pe.id, 1001);
    assert.equal(pc.file, 'PC/1001.webp');
    assert.equal(pe.file, 'PE/1001.webp');
    assert.deepEqual(fixture.library.getStats().nextIds, { PC: 1002, PE: 1002 });
    assert.equal((await sharp(path.join(fixture.directories.root, pc.file)).metadata()).format, 'webp');
    assert.equal((await sharp(path.join(fixture.directories.root, pe.file)).metadata()).format, 'webp');
    assert.equal(fixture.library.manifest.version, 3);
    assert.equal(fixture.library.manifest.images.length, 2);
  } finally {
    await fixture.library.close();
    await fs.rm(fixture.dataDir, { recursive: true, force: true });
  }
});

test('moves an exact duplicate into error with a category and ID marker', async () => {
  const fixture = await createFixture();
  try {
    const existing = path.join(fixture.directories.pc, '1001.webp');
    await sharp(svgImage('PC')).webp({ quality: 85 }).toFile(existing);
    await fixture.library.close();
    const library = new ImageLibrary({ config: fixture.library.config, directories: fixture.directories, store: new MemoryIndexStore() });
    await library.init();
    const upload = path.join(fixture.directories.upload, 'renamed-copy.webp');
    await fs.copyFile(existing, upload);
    await waitFor(async () => {
      const names = await fs.readdir(fixture.directories.error);
      return names.some((name) => name.startsWith('renamed-copy__DUPLICATE_OF_PC_1001'));
    });
    const names = await fs.readdir(fixture.directories.error);
    assert.equal(names.length, 1);
    assert.match(names[0], /^renamed-copy__DUPLICATE_OF_PC_1001(?:__\d+)?\.webp$/);
    assert.equal(library.manifest.images.length, 1);
    assert.equal(await fs.stat(existing).then(() => true), true);
    await library.close();
  } finally {
    await fs.rm(fixture.dataDir, { recursive: true, force: true });
  }
});

test('detects visually identical re-encoded input as duplicate and quarantines it', async () => {
  const fixture = await createFixture();
  try {
    const existing = path.join(fixture.directories.pc, '1001.webp');
    await sharp(svgImage('PC')).webp({ quality: 85 }).toFile(existing);
    await fixture.library.close();
    const library = new ImageLibrary({ config: fixture.library.config, directories: fixture.directories, store: new MemoryIndexStore() });
    await library.init();
    const upload = path.join(fixture.directories.upload, 'same-picture.png');
    await sharp(existing).png().toFile(upload);
    await waitFor(async () => {
      const names = await fs.readdir(fixture.directories.error);
      return names.some((name) => name.startsWith('same-picture__DUPLICATE_OF_PC_1001'));
    });
    const names = await fs.readdir(fixture.directories.error);
    assert.equal(names.length, 1);
    assert.match(names[0], /^same-picture__DUPLICATE_OF_PC_1001(?:__\d+)?\.png$/);
    assert.equal(library.manifest.images.length, 1);
    await library.close();
  } finally {
    await fs.rm(fixture.dataDir, { recursive: true, force: true });
  }
});

test('does not reprocess marked duplicate files after restart', async () => {
  const fixture = await createFixture();
  try {
    const marked = path.join(fixture.directories.upload, 'kept__DUPLICATE_OF_PC_1001.webp');
    await sharp(svgImage('PC')).webp().toFile(marked);
    await fixture.library.close();
    const library = new ImageLibrary({ config: fixture.library.config, directories: fixture.directories, store: new MemoryIndexStore() });
    await library.init();
    assert.equal(library.manifest.images.length, 0);
    assert.equal(await fs.stat(path.join(fixture.directories.error, path.basename(marked))).then(() => true), true);
    assert.deepEqual(await fs.readdir(fixture.directories.upload), []);
    await library.close();
  } finally {
    await fs.rm(fixture.dataDir, { recursive: true, force: true });
  }
});

test('moves non-image content into error and marks it without leaving a pending import', async () => {
  const fixture = await createFixture();
  try {
    const content = Buffer.from('this is not an image, despite the jpg extension');
    await fs.writeFile(path.join(fixture.directories.upload, 'misleading-photo.jpg'), content);
    await waitFor(async () => {
      const names = await fs.readdir(fixture.directories.error);
      return names.some((name) => name.startsWith('misleading-photo__REJECTED_NOT_IMAGE'));
    });
    const name = (await fs.readdir(fixture.directories.error))[0];
    assert.match(name, /^misleading-photo__REJECTED_NOT_IMAGE\.jpg$/);
    assert.deepEqual(await fs.readFile(path.join(fixture.directories.error, name)), content);
    assert.equal(fixture.library.manifest.pending.length, 0);
    assert.equal(fixture.library.manifest.images.length, 0);
  } finally {
    await fixture.library.close();
    await fs.rm(fixture.dataDir, { recursive: true, force: true });
  }
});

test('marks arbitrary non-image files in UP instead of silently ignoring them', async () => {
  const fixture = await createFixture();
  try {
    await fs.writeFile(path.join(fixture.directories.upload, 'notes.txt'), 'not an image');
    await waitFor(async () => (await fs.readdir(fixture.directories.error))
      .some((name) => name.startsWith('notes__REJECTED_NOT_IMAGE')));
    assert.equal(fixture.library.manifest.pending.length, 0);
    assert.equal(fixture.library.manifest.images.length, 0);
  } finally {
    await fixture.library.close();
    await fs.rm(fixture.dataDir, { recursive: true, force: true });
  }
});

test('detects actual image content regardless of the uploaded filename extension', async () => {
  const fixture = await createFixture();
  try {
    const wrongExtension = path.join(fixture.directories.upload, 'real-photo.data');
    await sharp(svgImage('PC')).png().toFile(wrongExtension);
    await waitFor(() => fixture.library.manifest.images.length === 1);
    const image = fixture.library.manifest.images[0];
    assert.equal(image.file, 'PC/1001.webp');
    assert.equal((await sharp(path.join(fixture.directories.root, image.file)).metadata()).format, 'webp');
    await waitFor(async () => (await fs.readdir(fixture.directories.upload)).length === 0);
  } finally {
    await fixture.library.close();
    await fs.rm(fixture.dataDir, { recursive: true, force: true });
  }
});

test('quarantines uploads larger than the configured MAX_INPUT_BYTES threshold', async () => {
  const fixture = await createFixture({ maxInputBytes: 32 });
  try {
    const content = Buffer.alloc(128, 0x41);
    await fs.writeFile(path.join(fixture.directories.upload, 'large-upload.png'), content);
    await waitFor(async () => (await fs.readdir(fixture.directories.error))
      .some((name) => name.startsWith('large-upload__REJECTED_TOO_LARGE')));
    const name = (await fs.readdir(fixture.directories.error))[0];
    assert.deepEqual(await fs.readFile(path.join(fixture.directories.error, name)), content);
    assert.match(name, /^large-upload__REJECTED_TOO_LARGE\.png$/);
    assert.equal(fixture.library.manifest.pending.length, 0);
    assert.equal(fixture.library.manifest.images.length, 0);
  } finally {
    await fixture.library.close();
    await fs.rm(fixture.dataDir, { recursive: true, force: true });
  }
});

test('moves empty uploads into error with an explicit marker', async () => {
  const fixture = await createFixture();
  try {
    await fs.writeFile(path.join(fixture.directories.upload, 'empty.png'), Buffer.alloc(0));
    await waitFor(async () => (await fs.readdir(fixture.directories.error))
      .some((name) => name.startsWith('empty__REJECTED_EMPTY')));
    assert.equal(fixture.library.manifest.pending.length, 0);
  } finally {
    await fixture.library.close();
    await fs.rm(fixture.dataDir, { recursive: true, force: true });
  }
});

test('moves failed image processing attempts into error with no stale pending reservation', async () => {
  const fixture = await createFixture();
  try {
    fixture.library.createPendingOutput = async () => {
      throw new Error('simulated processing failure');
    };
    await sharp(svgImage('PC')).png().toFile(path.join(fixture.directories.upload, 'processing-error.png'));
    await waitFor(async () => (await fs.readdir(fixture.directories.error))
      .some((name) => name.startsWith('processing-error__REJECTED_PROCESSING_ERROR')));
    assert.equal(fixture.library.manifest.pending.length, 0);
    assert.equal(fixture.library.manifest.images.length, 0);
  } finally {
    await fixture.library.close();
    await fs.rm(fixture.dataDir, { recursive: true, force: true });
  }
});

test('preserves valid WebP bytes without re-encoding', async () => {
  const fixture = await createFixture();
  try {
    const input = path.join(fixture.directories.upload, 'already-webp.webp');
    await sharp(svgImage('PC')).webp({ lossless: true }).toFile(input);
    const originalHash = crypto.createHash('sha256').update(await fs.readFile(input)).digest('hex');
    await waitFor(() => fixture.library.manifest.images.length === 1);
    const output = path.join(fixture.directories.pc, '1001.webp');
    const outputHash = crypto.createHash('sha256').update(await fs.readFile(output)).digest('hex');
    assert.equal(outputHash, originalHash);
    await waitFor(async () => (await fs.readdir(fixture.directories.upload)).length === 0);
  } finally {
    await fixture.library.close();
    await fs.rm(fixture.dataDir, { recursive: true, force: true });
  }
});

test('periodically adopts external files and never overlaps reconciliation runs', async () => {
  const fixture = await createFixture({ reconciliationIntervalMs: 40 });
  try {
    let activeRuns = 0;
    let maximumActiveRuns = 0;
    let calls = 0;
    const original = fixture.library.reconcileOutputFolders.bind(fixture.library);
    fixture.library.reconcileOutputFolders = async (options) => {
      activeRuns += 1;
      calls += 1;
      maximumActiveRuns = Math.max(maximumActiveRuns, activeRuns);
      try {
        await new Promise((resolve) => setTimeout(resolve, 100));
        return await original(options);
      } finally {
        activeRuns -= 1;
      }
    };

    await sharp(svgImage('PC')).webp().toFile(path.join(fixture.directories.pc, '1001.webp'));
    await sharp(svgImage('PE')).webp().toFile(path.join(fixture.directories.pe, '1001.webp'));
    await waitFor(() => fixture.library.manifest.images.length === 2);
    await waitFor(() => calls >= 2);
    await waitFor(() => fixture.library.getStats().reconciliation.completedRuns >= 3);
    assert.equal(maximumActiveRuns, 1);
    assert.deepEqual(fixture.library.getStats().nextIds, { PC: 1002, PE: 1002 });
  } finally {
    await fixture.library.close();
    await fs.rm(fixture.dataDir, { recursive: true, force: true });
  }
});

test('periodic reconciliation releases deleted IDs for the next upload', async () => {
  const fixture = await createFixture({ reconciliationIntervalMs: 40 });
  try {
    const first = path.join(fixture.directories.pc, '1001.webp');
    await sharp(svgImage('PC')).webp().toFile(first);
    await waitFor(() => fixture.library.manifest.images.some((image) => image.file === 'PC/1001.webp'));
    await fs.unlink(first);
    await waitFor(() => fixture.library.manifest.images.length === 0 && fixture.library.manifest.nextIds.PC === 1001);
    await sharp(svgImage('PC', 3)).png().toFile(path.join(fixture.directories.upload, 'replacement.png'));
    await waitFor(() => fixture.library.manifest.images.length === 1);
    assert.equal(fixture.library.manifest.images[0].file, 'PC/1001.webp');
  } finally {
    await fixture.library.close();
    await fs.rm(fixture.dataDir, { recursive: true, force: true });
  }
});


test('imports a file at depth 30 and removes its emptied directory tree in one final pass', async () => {
  const fixture = await createFixture({ upRecursionDepth: 30 });
  let library = fixture.library;
  try {
    await library.close();
    let directory = fixture.directories.upload;
    for (let depth = 1; depth <= 30; depth += 1) {
      directory = path.join(directory, `level-${depth}`);
    }
    await fs.mkdir(directory, { recursive: true });
    await sharp(svgImage('PC', 7)).png().toFile(path.join(directory, 'depth-30.png'));

    library = new ImageLibrary({ config: library.config, directories: fixture.directories, store: new MemoryIndexStore() });
    await library.init();

    assert.equal(library.manifest.images.length, 1);
    assert.equal(library.manifest.images[0].type, 'PC');
    assert.equal(library.manifest.images[0].file, 'PC/1001.webp');
    assert.deepEqual(await fs.readdir(fixture.directories.upload), []);
  } finally {
    await library.close();
    await fs.rm(fixture.dataDir, { recursive: true, force: true });
  }
});

test('does not process files deeper than the configured UP recursion depth', async () => {
  const fixture = await createFixture({ upRecursionDepth: 30 });
  let library = fixture.library;
  try {
    await library.close();

    let acceptedDirectory = fixture.directories.upload;
    let ignoredDirectory = fixture.directories.upload;
    for (let depth = 1; depth <= 30; depth += 1) {
      acceptedDirectory = path.join(acceptedDirectory, `accepted-${depth}`);
      await fs.mkdir(acceptedDirectory, { recursive: true });
    }
    for (let depth = 1; depth <= 31; depth += 1) {
      ignoredDirectory = path.join(ignoredDirectory, `ignored-${depth}`);
      await fs.mkdir(ignoredDirectory, { recursive: true });
    }
    await sharp(svgImage('PC', 9)).png().toFile(path.join(acceptedDirectory, 'accepted.png'));
    await sharp(svgImage('PE', 11)).png().toFile(path.join(ignoredDirectory, 'too-deep.png'));

    library = new ImageLibrary({ config: library.config, directories: fixture.directories, store: new MemoryIndexStore() });
    await library.init();

    assert.equal(library.manifest.images.length, 1);
    assert.equal(library.manifest.images[0].file, 'PC/1001.webp');
    assert.equal(await fs.stat(path.join(ignoredDirectory, 'too-deep.png')).then(() => true), true);
    assert.equal(await fs.stat(acceptedDirectory).then(() => true).catch(() => false), false);
    assert.equal(await fs.stat(ignoredDirectory).then(() => true), true);
  } finally {
    await library.close();
    await fs.rm(fixture.dataDir, { recursive: true, force: true });
  }
});

test('moves nested duplicate and invalid files to error, then removes only empty UP directories', async () => {
  const fixture = await createFixture({ upRecursionDepth: 30 });
  let library = fixture.library;
  try {
    await library.close();
    const existing = path.join(fixture.directories.pc, '1001.webp');
    await sharp(svgImage('PC')).webp({ quality: 85 }).toFile(existing);

    const duplicateA = path.join(fixture.directories.upload, 'batch-a', 'inner', 'duplicate.webp');
    const duplicateB = path.join(fixture.directories.upload, 'batch-b', 'inner', 'duplicate.webp');
    const invalidA = path.join(fixture.directories.upload, 'batch-a', 'inner', 'bad.txt');
    const invalidB = path.join(fixture.directories.upload, 'batch-b', 'inner', 'bad.txt');
    await Promise.all([
      fs.mkdir(path.dirname(duplicateA), { recursive: true }),
      fs.mkdir(path.dirname(duplicateB), { recursive: true }),
      fs.mkdir(path.join(fixture.directories.upload, 'keep-non-empty'), { recursive: true })
    ]);
    await fs.copyFile(existing, duplicateA);
    await fs.copyFile(existing, duplicateB);
    await fs.writeFile(invalidA, Buffer.from('invalid-a'));
    await fs.writeFile(invalidB, Buffer.from('invalid-b'));
    await fs.writeFile(path.join(fixture.directories.upload, 'keep-non-empty', '.keep'), 'keep');

    library = new ImageLibrary({ config: library.config, directories: fixture.directories, store: new MemoryIndexStore() });
    await library.init();

    const errorEntries = await fs.readdir(fixture.directories.error);
    const uploadEntries = await fs.readdir(fixture.directories.upload);
    assert.equal(errorEntries.filter((name) => name.startsWith('duplicate__DUPLICATE_OF_PC_1001')).length, 2);
    assert.equal(errorEntries.filter((name) => name.startsWith('bad__REJECTED_NOT_IMAGE')).length, 2);
    assert.equal(uploadEntries.includes('keep-non-empty'), true);
    assert.equal(await fs.stat(path.join(fixture.directories.upload, 'keep-non-empty', '.keep')).then(() => true), true);
    assert.equal(await fs.stat(path.join(fixture.directories.upload, 'batch-a')).then(() => true).catch(() => false), false);
    assert.equal(await fs.stat(path.join(fixture.directories.upload, 'batch-b')).then(() => true).catch(() => false), false);

    const movedInvalid = errorEntries.filter((name) => name.startsWith('bad__REJECTED_NOT_IMAGE'));
    const contents = await Promise.all(movedInvalid.map((name) => fs.readFile(path.join(fixture.directories.error, name), 'utf8')));
    assert.deepEqual(contents.sort(), ['invalid-a', 'invalid-b']);
    assert.equal(library.manifest.images.length, 1);
  } finally {
    await library.close();
    await fs.rm(fixture.dataDir, { recursive: true, force: true });
  }
});

test('live watcher imports nested files and debounces a final empty-directory cleanup pass', async () => {
  const fixture = await createFixture({ upRecursionDepth: 30, upDirectoryCleanupDelayMs: 50 });
  try {
    const nested = path.join(fixture.directories.upload, 'live', 'nested');
    await fs.mkdir(nested, { recursive: true });
    await sharp(svgImage('PE', 13)).png().toFile(path.join(nested, 'live-portrait.png'));

    await waitFor(() => fixture.library.manifest.images.length === 1, 8000);
    assert.equal(fixture.library.manifest.images[0].type, 'PE');
    await waitFor(async () => (await fs.readdir(fixture.directories.upload)).length === 0, 8000);
  } finally {
    await fixture.library.close();
    await fs.rm(fixture.dataDir, { recursive: true, force: true });
  }
});

test('processes uploads concurrently up to PROCESS_CONCURRENCY without colliding IDs', async () => {
  const fixture = await createFixture({ processingConcurrency: 2 });
  try {
    fixture.library.config.duplicatePhashMaxDistance = 0;
    let active = 0;
    let maximumActive = 0;
    const original = fixture.library.createPendingOutput.bind(fixture.library);
    fixture.library.createPendingOutput = async (...args) => {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      try {
        await new Promise((resolve) => setTimeout(resolve, 100));
        return await original(...args);
      } finally {
        active -= 1;
      }
    };

    const colors = ['#ff0000', '#00aa00', '#0000ff', '#ffaa00'];
    await Promise.all(colors.map((color, index) => {
      const svg = Buffer.from(`<svg width="160" height="90" xmlns="http://www.w3.org/2000/svg"><rect width="160" height="90" fill="${color}"/><circle cx="${20 + index * 35}" cy="45" r="12" fill="#ffffff"/></svg>`);
      return sharp(svg).png().toFile(path.join(fixture.directories.upload, `parallel-${index}.png`));
    }));

    await waitFor(() => fixture.library.manifest.images.length === 4, 10000);
    assert.equal(maximumActive, 2);
    assert.equal(new Set(fixture.library.manifest.images.map((image) => image.file)).size, 4);
    assert.deepEqual(fixture.library.getStats().nextIds, { PC: 1005, PE: 1001 });
  } finally {
    await fixture.library.close();
    await fs.rm(fixture.dataDir, { recursive: true, force: true });
  }
});


test('file deletion watcher fills an interior gap using the highest image ID and preserves image UID', async () => {
  const fixture = await createFixture({ reconciliationIntervalMs: 0, imageDeleteConfirmMs: 80 });
  try {
    const sources = [];
    for (const [id, variant] of [[1001, 1], [1002, 2], [1003, 3]]) {
      const file = path.join(fixture.directories.pc, id + '.webp');
      await sharp(svgImage('PC', variant)).webp({ lossless: true }).toFile(file);
      sources.push(file);
    }

    await fixture.library.reconcileOutputFolders();
    fixture.library.refreshRuntimeIndexes();
    assert.deepEqual(fixture.library.manifest.images.map((image) => image.id).sort((a, b) => a - b), [1001, 1002, 1003]);

    const tailBefore = fixture.library.manifest.images.find((image) => image.id === 1003);
    const tailBytes = await fs.readFile(path.join(fixture.directories.pc, '1003.webp'));
    await fs.unlink(path.join(fixture.directories.pc, '1002.webp'));

    await waitFor(async () => {
      const movedPath = path.join(fixture.directories.pc, '1002.webp');
      const lastPath = path.join(fixture.directories.pc, '1003.webp');
      if (!(await fs.stat(movedPath).then(() => true).catch(() => false))) return false;
      if (await fs.stat(lastPath).then(() => true).catch(() => false)) return false;
      const record = fixture.library.manifest.images.find((image) => image.id === 1002);
      return record && record.imageUid === tailBefore.imageUid;
    }, 8000);

    assert.deepEqual(await fs.readFile(path.join(fixture.directories.pc, '1002.webp')), tailBytes);
    assert.deepEqual(fixture.library.manifest.images.map((image) => image.id).sort((a, b) => a - b), [1001, 1002]);
    assert.equal(fixture.library.getStats().nextIds.PC, 1003);
  } finally {
    await fixture.library.close();
    await fs.rm(fixture.dataDir, { recursive: true, force: true });
  }
});


test('startup resumes a staged tail-to-gap repair after a simulated process interruption', async () => {
  const fixture = await createFixture({ reconciliationIntervalMs: 0 });
  let library = fixture.library;
  try {
    const first = path.join(fixture.directories.pc, '1001.webp');
    const tail = path.join(fixture.directories.pc, '1002.webp');
    await sharp(svgImage('PC', 1)).webp({ lossless: true }).toFile(first);
    await sharp(svgImage('PC', 2)).webp({ lossless: true }).toFile(tail);
    await library.reconcileOutputFolders();
    library.refreshRuntimeIndexes();

    const tailRecord = library.manifest.images.find((image) => image.type === 'PC' && image.id === 1002);
    const tailBytes = await fs.readFile(tail);
    await fs.unlink(first);
    await library.store.deleteImage('PC', 1001);

    const temporary = path.join(fixture.directories.pc, '.repair-resume-test.tmp');
    await fs.rename(tail, temporary);
    const jobData = {
      type: 'PC',
      missingId: 1001,
      sourceId: 1002,
      imageUid: tailRecord.imageUid,
      sourcePath: 'PC/1002.webp',
      temporaryPath: 'PC/.repair-resume-test.tmp',
      targetPath: 'PC/1001.webp'
    };
    const jobId = await library.store.createRepairJob(jobData);
    await library.store.updateRepairJobState(jobId, 'staged');

    await library.close();
    library = new ImageLibrary({
      config: fixture.library.config,
      directories: fixture.directories,
      store: new MemoryIndexStore()
    });
    await library.init();

    const repaired = path.join(fixture.directories.pc, '1001.webp');
    assert.deepEqual(await fs.readFile(repaired), tailBytes);
    assert.equal(await fs.stat(path.join(fixture.directories.pc, '1002.webp')).then(() => true).catch(() => false), false);
    assert.equal(library.manifest.images.length, 1);
    assert.equal(library.manifest.images[0].id, 1001);
    assert.equal(library.manifest.images[0].imageUid, tailRecord.imageUid);
    assert.equal((await library.store.getOpenRepairJobs()).length, 0);
  } finally {
    await library.close();
    await fs.rm(fixture.dataDir, { recursive: true, force: true });
  }
});


test('reserves the smallest free PC and PE IDs from incremental sets', async () => {
  const fixture = await createFixture({ reconciliationIntervalMs: 0 });
  try {
    assert.equal(fixture.library.reserveNextId('PC'), 1001);
    assert.equal(fixture.library.reserveNextId('PC'), 1002);
    assert.equal(fixture.library.reserveNextId('PE'), 1001);
    assert.equal(fixture.library.reserveNextId('PE'), 1002);

    fixture.library.releaseReservedId('PC', 1001);
    assert.equal(fixture.library.reserveNextId('PC'), 1001);
    assert.equal(fixture.library.reserveNextId('PC'), 1003);
  } finally {
    await fixture.library.close();
    await fs.rm(fixture.dataDir, { recursive: true, force: true });
  }
});

test('does not follow symbolic links in the UP directory', async () => {
  const fixture = await createFixture();
  try {
    const outside = path.join(fixture.dataDir, 'outside.png');
    const link = path.join(fixture.directories.upload, 'linked-image.png');
    await sharp(svgImage('PC')).png().toFile(outside);
    await fs.symlink(outside, link);

    const inspection = await fixture.library.inspectUpload(link);
    assert.equal(inspection, null);
    assert.equal(fixture.library.manifest.images.length, 0);
    assert.equal((await fs.lstat(link)).isSymbolicLink(), true);
    assert.equal((await sharp(outside).metadata()).format, 'png');
  } finally {
    await fixture.library.close();
    await fs.rm(fixture.dataDir, { recursive: true, force: true });
  }
});

