import test from 'node:test';
import http from 'node:http';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHttpServer } from './server.js';


test('malformed Host headers do not crash request handling or the server', async () => {
  const server = createHttpServer({
    initialized: true,
    getStats: () => ({}),
    pickRandom: () => null
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    const response = await new Promise((resolve, reject) => {
      const request = http.request({
        host: '127.0.0.1',
        port: address.port,
        path: '/healthz',
        method: 'GET',
        headers: { host: '[' }
      }, resolve);
      request.once('error', reject);
      request.end();
    });
    assert.equal(response.statusCode, 200);
    response.resume();
    await new Promise((resolve, reject) => {
      response.once('end', resolve);
      response.once('error', reject);
    });

    const followUp = await fetch(`http://127.0.0.1:${address.port}/healthz`);
    assert.equal(followUp.status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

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

test('random endpoint returns category-qualified identity for overlapping numeric IDs', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'image-depot-server-'));
  const root = path.join(directory, 'images');
  const pcDirectory = path.join(root, 'PC');
  const peDirectory = path.join(root, 'PE');
  await fs.mkdir(pcDirectory, { recursive: true });
  await fs.mkdir(peDirectory, { recursive: true });
  const pc = Buffer.from('pc-image-bytes');
  const pe = Buffer.from('pe-image-bytes');
  await fs.writeFile(path.join(pcDirectory, '1001.webp'), pc);
  await fs.writeFile(path.join(peDirectory, '1001.webp'), pe);
  const library = {
    initialized: true,
    getStats: () => ({ total: 2, PC: 1, PE: 1, pending: 0, nextIds: { PC: 1002, PE: 1002 } }),
    pickRandom: (type) => ({ id: 1001, type, imageUid: `stable-${type.toLowerCase()}-uid`, file: '../../../../outside.webp', size: type === 'PC' ? pc.length : pe.length }),
    removeMissingImage: async () => {}
  };
  const server = createHttpServer(library, { directories: { root } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    for (const type of ['PC', 'PE']) {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/random?type=${type}`);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('x-image-id'), '1001');
      assert.equal(response.headers.get('x-image-type'), type);
      assert.equal(response.headers.get('x-image-key'), `${type}:1001`);
      assert.equal(response.headers.get('x-image-uid'), `stable-${type.toLowerCase()}-uid`);
      assert.match(response.headers.get('content-disposition'), new RegExp(`${type}-1001\\.webp`));
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), type === 'PC' ? pc : pe);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(directory, { recursive: true, force: true });
  }
});
