import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMaxImagePixels } from './config.js';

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
