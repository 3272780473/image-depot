import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createEmptyManifest, readManifest, writeManifestAtomic } from './manifest.js';

test('writes and reads the JSON index atomically', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'image-depot-'));
  const indexPath = path.join(directory, 'index.json');
  try {
    const manifest = createEmptyManifest(1001);
    manifest.images.push({ id: 1001, type: 'PC', file: 'PC/1001.webp' });
    await writeManifestAtomic(indexPath, manifest);
    const loaded = await readManifest(indexPath, 1001);
    assert.equal(loaded.images.length, 1);
    assert.equal(loaded.images[0].id, 1001);
    assert.equal(loaded.nextId, 1001);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
