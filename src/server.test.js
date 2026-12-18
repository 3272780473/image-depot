import test from 'node:test';
import assert from 'node:assert/strict';
import { createHttpServer } from './server.js';

test('random endpoint disables HTTP and CDN caching', async () => {
  const library = {
    initialized: true,
    getStats: () => ({ total: 0, PC: 0, PE: 0, pending: 0, nextId: 1001 }),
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
