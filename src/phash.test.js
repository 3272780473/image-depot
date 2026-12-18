import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { computePerceptualHash, perceptualHashDistance } from './phash.js';

test('computes the same perceptual hash for identical visual content with different encodings', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'image-depot-phash-'));
  const pngPath = path.join(directory, 'source.png');
  const webpPath = path.join(directory, 'renamed.webp');
  try {
    const pixels = Buffer.alloc(96 * 64 * 3);
    for (let y = 0; y < 64; y += 1) {
      for (let x = 0; x < 96; x += 1) {
        const offset = (y * 96 + x) * 3;
        pixels[offset] = x < 48 ? 30 : 220;
        pixels[offset + 1] = y < 32 ? 80 : 180;
        pixels[offset + 2] = (x + y) % 256;
      }
    }
    await sharp(pixels, { raw: { width: 96, height: 64, channels: 3 } }).png().toFile(pngPath);
    await sharp(pngPath).webp({ lossless: true }).toFile(webpPath);
    const first = await computePerceptualHash(pngPath);
    const second = await computePerceptualHash(webpPath);
    assert.ok(perceptualHashDistance(first, second) <= 6);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('returns a Hamming distance and rejects malformed hashes', () => {
  assert.equal(perceptualHashDistance('0000000000000000', '0000000000000001'), 1);
  assert.equal(perceptualHashDistance('0000000000000000', 'ffffffffffffffff'), 64);
  assert.equal(perceptualHashDistance('invalid', '0000000000000000'), Number.POSITIVE_INFINITY);
});
