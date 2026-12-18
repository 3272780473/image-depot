import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyImage, normalizeRequestedType } from './classifier.js';

test('classifies landscape and square images as PC and portrait images as PE', () => {
  assert.equal(classifyImage(1920, 1080), 'PC');
  assert.equal(classifyImage(1000, 1000), 'PC');
  assert.equal(classifyImage(1080, 1920), 'PE');
});

test('supports a configurable PC aspect ratio', () => {
  assert.equal(classifyImage(1200, 1000, 1.2), 'PC');
  assert.equal(classifyImage(1100, 1000, 1.2), 'PE');
});

test('accepts explicit PC/PE and detects mobile user agents in auto mode', () => {
  assert.equal(normalizeRequestedType('pc'), 'PC');
  assert.equal(normalizeRequestedType('PE'), 'PE');
  assert.equal(normalizeRequestedType('auto', 'Mozilla/5.0 iPhone'), 'PE');
  assert.equal(normalizeRequestedType('', 'Mozilla/5.0 Windows NT 10.0'), 'PC');
  assert.throws(() => normalizeRequestedType('tablet-ish'), /type must be PC, PE, or auto/);
});
