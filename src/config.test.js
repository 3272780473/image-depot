import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMaxImagePixels, parseUpRecursionDepth } from './config.js';

test('uses the default pixel limit when MAX_IMAGE_PIXELS is unset or empty', () => {
  assert.equal(parseMaxImagePixels(undefined), 60000000);
  assert.equal(parseMaxImagePixels(''), 60000000);
});

test('disables the pixel-count guard for zero, false, or unlimited', () => {
  assert.equal(parseMaxImagePixels('0'), false);
  assert.equal(parseMaxImagePixels('false'), false);
  assert.equal(parseMaxImagePixels('unlimited'), false);
});

test('accepts positive integral pixel limits and falls back for invalid values', () => {
  assert.equal(parseMaxImagePixels('82944000'), 82944000);
  assert.equal(parseMaxImagePixels('-1'), 60000000);
  assert.equal(parseMaxImagePixels('not-a-number'), 60000000);
  assert.equal(parseMaxImagePixels('1.5'), 60000000);
});

test('defaults UP recursive scanning to 30 nested directory levels', () => {
  assert.equal(parseUpRecursionDepth(undefined), 30);
  assert.equal(parseUpRecursionDepth(''), 30);
});

test('accepts configurable UP recursion depth including root-only mode', () => {
  assert.equal(parseUpRecursionDepth('0'), 0);
  assert.equal(parseUpRecursionDepth('30'), 30);
  assert.equal(parseUpRecursionDepth('128'), 128);
});

test('uses the safe default for invalid UP recursion depth values', () => {
  assert.equal(parseUpRecursionDepth('-1'), 30);
  assert.equal(parseUpRecursionDepth('1.5'), 30);
  assert.equal(parseUpRecursionDepth('not-a-number'), 30);
});
