import test from 'node:test';
import assert from 'node:assert/strict';
import { findFirstMissingId, nextImageId, imageKey } from './id.js';

test('reuses the smallest missing number independently for each category', () => {
  const images = [
    { id: 1001, type: 'PC' },
    { id: 1003, type: 'PC' },
    { id: 1004, type: 'PC' },
    { id: 1002, type: 'PE' }
  ];
  assert.equal(findFirstMissingId(images, 'PC'), 1002);
  assert.equal(findFirstMissingId(images, 'PE'), 1001);
});

test('allows the same numeric ID in PC and PE', () => {
  const images = [{ id: 1001, type: 'PC' }, { id: 1001, type: 'PE' }];
  assert.equal(findFirstMissingId(images, 'PC'), 1002);
  assert.equal(findFirstMissingId(images, 'PE'), 1002);
  assert.notEqual(imageKey('PC', 1001), imageKey('PE', 1001));
});

test('starts each category at the configured first image number', () => {
  assert.equal(findFirstMissingId([], 'PC'), 1001);
  assert.equal(findFirstMissingId([], 'PE'), 1001);
  assert.equal(nextImageId([], 'PC'), 1001);
  assert.equal(nextImageId([], 'PE'), 1001);
});

test('calculates the next sequential ID within one category', () => {
  const images = [
    { id: 1001, type: 'PC' },
    { id: 1005, type: 'PC' },
    { id: 1008, type: 'PE' }
  ];
  assert.equal(nextImageId(images, 'PC'), 1006);
  assert.equal(nextImageId(images, 'PE'), 1009);
});

test('rejects unknown categories', () => {
  assert.throws(() => findFirstMissingId([], 'tablet'), /Unsupported image type/);
});
