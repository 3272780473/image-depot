import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { managedImagePath, openManagedImage } from './path-security.js';

test('managed image paths are derived from type and ID, never the stored file path', () => {
  const root = path.join(os.tmpdir(), 'image-depot-managed');
  assert.equal(
    managedImagePath(root, { type: 'PC', id: 1001, file: '../../../../etc/passwd' }),
    path.join(root, 'PC', '1001.webp')
  );
  assert.throws(() => managedImagePath(root, { type: '../etc', id: 1001 }), { code: 'EACCES' });
  assert.throws(() => managedImagePath(root, { type: 'PC', id: 0 }), { code: 'EACCES' });
  assert.throws(() => managedImagePath(root, { type: 'PE', id: 1.5 }), { code: 'EACCES' });
});

test('managed image opener rejects symlinked category directories and image files', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'image-depot-path-security-'));
  const root = path.join(directory, 'images');
  const outside = path.join(directory, 'outside.webp');
  try {
    await fs.mkdir(path.join(root, 'PC'), { recursive: true });
    await fs.mkdir(path.join(root, 'PE'), { recursive: true });
    await fs.writeFile(outside, Buffer.from('not an actual image, path test only'));
    await fs.symlink(outside, path.join(root, 'PC', '1001.webp'));
    await assert.rejects(
      openManagedImage(root, { type: 'PC', id: 1001, file: 'PC/1001.webp' }),
      { code: 'EACCES' }
    );

    await fs.rm(path.join(root, 'PE'), { recursive: true });
    await fs.symlink(directory, path.join(root, 'PE'));
    await assert.rejects(
      openManagedImage(root, { type: 'PE', id: 1001 }),
      { code: 'EACCES' }
    );
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
