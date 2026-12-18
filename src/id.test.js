import test from 'node:test';
import assert from 'node:assert/strict';
import { findFirstMissingId, nextImageId } from './id.js';

test('reuses the smallest missing image number first', () => {
  const images = [{ id: 1001 }, { id: 1003 }, { id: 1004 }];
  assert.equal(findFirstMissingId(images), 1002);
});

test('starts at the configured first image number for an empty library', () => {
  assert.equal(findFirstMissingId([]), 1001);
  assert.equal(nextImageId([]), 1001);
});

test('calculates nextId from the maximum active number', () => {
  assert.equal(nextImageId([{ id: 1001 }, { id: 1005 }]), 1006);
});
