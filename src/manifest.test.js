import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createEmptyManifest, readManifest, writeManifestAtomic } from './manifest.js';

test('writes and reads the JSON index atomically with independent next IDs', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'image-depot-'));
  const indexPath = path.join(directory, 'index.json');
  try {
    const manifest = createEmptyManifest(1001);
    manifest.images.push(
      { id: 1001, type: 'PC', file: 'PC/1001.webp' },
      { id: 1001, type: 'PE', file: 'PE/1001.webp' }
    );
    await writeManifestAtomic(indexPath, manifest);
    const loaded = await readManifest(indexPath, 1001);
    assert.equal(loaded.version, 2);
    assert.equal(loaded.images.length, 2);
    assert.deepEqual(loaded.nextIds, { PC: 1002, PE: 1002 });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('migrates a version 1 index without renumbering existing images', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'image-depot-'));
  const indexPath = path.join(directory, 'index.json');
  try {
    await fs.writeFile(indexPath, JSON.stringify({
      version: 1,
      firstImageId: 1001,
      nextId: 1005,
      images: [
        { id: 1001, type: 'PC', file: 'PC/1001.webp' },
        { id: 1003, type: 'PC', file: 'PC/1003.webp' },
        { id: 1004, type: 'PC', file: 'PC/1004.webp' },
        { id: 1002, type: 'PE', file: 'PE/1002.webp' }
      ],
      pending: []
    }));
    const loaded = await readManifest(indexPath, 1001);
    assert.equal(loaded.version, 2);
    assert.deepEqual(loaded.nextIds, { PC: 1002, PE: 1001 });
    assert.deepEqual(loaded.images.map((image) => image.id), [1001, 1003, 1004, 1002]);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
