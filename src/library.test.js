import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { ImageLibrary } from './library.js';
import { readManifest } from './manifest.js';

async function createFixture() {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'image-depot-library-'));
  const root = path.join(dataDir, 'images');
  const directories = {
    root,
    images: root,
    upload: path.join(root, 'UP'),
    pc: path.join(root, 'PC'),
    pe: path.join(root, 'PE'),
    index: path.join(dataDir, 'index.json')
  };
  await Promise.all([
    fs.mkdir(directories.upload, { recursive: true }),
    fs.mkdir(directories.pc, { recursive: true }),
    fs.mkdir(directories.pe, { recursive: true })
  ]);
  const config = {
    firstImageId: 1001,
    webpQuality: 85,
    maxImagePixels: 60000000,
    maxInputBytes: 50 * 1024 * 1024,
    pcMinAspectRatio: 1,
    duplicatePhashMaxDistance: 5,
    watchStabilityMs: 100,
    watchPolling: false,
    watchPollingInterval: 100
  };
  const library = new ImageLibrary({ config, directories });
  await library.init();
  return { dataDir, directories, library };
}

async function waitFor(predicate, timeoutMs = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Timed out waiting for ImageDepot upload processing.');
}

function svgImage(type) {
  if (type === 'PC') {
    return Buffer.from('<svg width="120" height="60" xmlns="http://www.w3.org/2000/svg"><rect width="120" height="60" fill="#fff"/><rect x="0" y="0" width="120" height="28" fill="#000"/><circle cx="88" cy="44" r="9" fill="#777"/></svg>');
  }
  return Buffer.from('<svg width="60" height="120" xmlns="http://www.w3.org/2000/svg"><rect width="60" height="120" fill="#fff"/><rect x="0" y="0" width="28" height="120" fill="#000"/><circle cx="44" cy="88" r="9" fill="#777"/></svg>');
}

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
    const stored = await readManifest(fixture.directories.index);
    assert.equal(stored.version, 2);
  } finally {
    await fixture.library.close();
    await fs.rm(fixture.dataDir, { recursive: true, force: true });
  }
});

test('keeps an exact duplicate in UP with a category and ID marker', async () => {
  const fixture = await createFixture();
  try {
    const existing = path.join(fixture.directories.pc, '1001.webp');
    await sharp(svgImage('PC')).webp({ quality: 85 }).toFile(existing);
    await fixture.library.close();
    const library = new ImageLibrary({ config: fixture.library.config, directories: fixture.directories });
    await library.init();
    const upload = path.join(fixture.directories.upload, 'renamed-copy.webp');
    await fs.copyFile(existing, upload);
    await waitFor(async () => {
      const names = await fs.readdir(fixture.directories.upload);
      return names.some((name) => name.startsWith('renamed-copy__DUPLICATE_OF_PC_1001'));
    });
    const names = await fs.readdir(fixture.directories.upload);
    assert.equal(names.length, 1);
    assert.match(names[0], /^renamed-copy__DUPLICATE_OF_PC_1001(?:__\d+)?\.webp$/);
    assert.equal(library.manifest.images.length, 1);
    assert.equal(await fs.stat(existing).then(() => true), true);
    await library.close();
  } finally {
    await fs.rm(fixture.dataDir, { recursive: true, force: true });
  }
});

test('marks visually matching re-encoded input as similar and never imports it', async () => {
  const fixture = await createFixture();
  try {
    const existing = path.join(fixture.directories.pc, '1001.webp');
    await sharp(svgImage('PC')).webp({ quality: 85 }).toFile(existing);
    await fixture.library.close();
    const library = new ImageLibrary({ config: fixture.library.config, directories: fixture.directories });
    await library.init();
    const upload = path.join(fixture.directories.upload, 'same-picture.png');
    await sharp(existing).png().toFile(upload);
    await waitFor(async () => {
      const names = await fs.readdir(fixture.directories.upload);
      return names.some((name) => name.startsWith('same-picture__SIMILAR_TO_PC_1001'));
    });
    const names = await fs.readdir(fixture.directories.upload);
    assert.equal(names.length, 1);
    assert.match(names[0], /^same-picture__SIMILAR_TO_PC_1001(?:__\d+)?\.png$/);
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
    const library = new ImageLibrary({ config: fixture.library.config, directories: fixture.directories });
    await library.init();
    assert.equal(library.manifest.images.length, 0);
    assert.equal(await fs.stat(marked).then(() => true), true);
    assert.deepEqual(await fs.readdir(fixture.directories.upload), ['kept__DUPLICATE_OF_PC_1001.webp']);
    await library.close();
  } finally {
    await fs.rm(fixture.dataDir, { recursive: true, force: true });
  }
});
