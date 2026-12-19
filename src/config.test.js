import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMaxImagePixels, parseUpRecursionDepth, booleanValue, logLevelValue, boundedInt, nonNegativeFloat } from './config.js';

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

test('parses the supported log levels and falls back for invalid values', () => {
  assert.equal(logLevelValue('info'), 'info');
  assert.equal(logLevelValue('DEBUG'), 'debug');
  assert.equal(logLevelValue('warn'), 'warn');
  assert.equal(logLevelValue('trace'), 'trace');
  assert.equal(logLevelValue('off'), 'off');
  assert.equal(logLevelValue('verbose'), 'info');
});

test('parses boolean duplicate-comparison configuration', () => {
  assert.equal(booleanValue('true'), true);
  assert.equal(booleanValue('0'), false);
  assert.equal(booleanValue('no'), false);
  assert.equal(booleanValue('unknown', true), true);
});

test('bounds processing concurrency and pixel metric thresholds', () => {
  assert.equal(boundedInt('4', 2, 1, 32), 4);
  assert.equal(boundedInt('0', 2, 1, 32), 2);
  assert.equal(boundedInt('64', 2, 1, 32), 2);
  assert.equal(nonNegativeFloat('2.75', 3), 2.75);
  assert.equal(nonNegativeFloat('-1', 3), 3);
});
