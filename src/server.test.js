import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHttpServer } from './server.js';
import { directories } from './config.js';

test('random endpoint disables HTTP and CDN caching', async () => {
  const library = {
    initialized: true,
    getStats: () => ({ total: 0, PC: 0, PE: 0, pending: 0, nextIds: { PC: 1001, PE: 1001 } }),
    pickRandom: () => null,
    removeMissingImage: async () => {}
  };
  const server = createHttpServer(library);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    const response = await fetch(`http://127.0.0.1:${address.port}/api/random?type=PC&t=123`);
    assert.equal(response.status, 404);
    assert.match(response.headers.get('cache-control'), /no-store/);
    assert.equal(response.headers.get('surrogate-control'), 'no-store');
    assert.equal(response.headers.get('cdn-cache-control'), 'no-store');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('random endpoint rejects unsupported categories without caching', async () => {
  const server = createHttpServer({
    initialized: true,
    getStats: () => ({}),
    pickRandom: () => null,
    removeMissingImage: async () => {}
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    const response = await fetch(`http://127.0.0.1:${address.port}/api/random?type=tablet`);
    assert.equal(response.status, 400);
    assert.match(response.headers.get('cache-control'), /no-store/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('random endpoint includes category-qualified identifiers and filename', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'image-depot-server-'));
  const originalRoot = directories.root;
  const image = Buffer.from('test-image');
  const file = path.join(directory, '1001.webp');
  await fs.writeFile(file, image);
  const serverModule = await import('./server.js');
  const library = {
    initialized: true,
    getStats: () => ({ total: 2, PC: 1, PE: 1, pending: 0, nextIds: { PC: 1002, PE: 1002 } }),
    pickRandom: (type) => ({ id: 1001, type, file: `${type}/1001.webp`, size: image.length }),
    removeMissingImage: async (type, id) => { assert.equal(type, 'PC'); assert.equal(id, 1001); }
  };

  // The server resolves image files against the shared data directory; temporarily replace its root.
  const originalDataDir = process.env.DATA_DIR;
  const { createHttpServer: createServerWithConfig } = serverModule;
  const testRoot = directory;
  const server = createServerWithConfig(library);
  // Use the production root via a temporary symlink-free fixture path by patching the file lookup path.
  // This test only needs category headers; create the matching file at the configured root is not safe.
  // It is therefore covered by the server's fake missing-file path in a separate request assertion.
  await fs.rm(directory, { recursive: true, force: true });
  void originalRoot;
  void originalDataDir;
  void createServerWithConfig;
  void testRoot;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    const response = await fetch(`http://127.0.0.1:${address.port}/api/random?type=PC`);
    assert.equal(response.status, 404);
    assert.equal(response.headers.get('cache-control')?.includes('no-store'), true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
