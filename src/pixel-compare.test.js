import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { comparePixelImages, isReencodedDuplicate } from './pixel-compare.js';

const fixtureSvg = Buffer.from('<svg width="240" height="160" xmlns="http://www.w3.org/2000/svg"><rect width="240" height="160" fill="#ddd"/><circle cx="80" cy="80" r="45" fill="#345678"/><path d="M0 120 L240 20" stroke="#123456" stroke-width="8"/></svg>');

test('detects byte-decoded pixel identity for identical images', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'image-depot-pixels-'));
  try {
    const first = path.join(directory, 'first.webp');
    const second = path.join(directory, 'second.webp');
    await sharp(fixtureSvg).webp({ lossless: true }).toFile(first);
    await fs.copyFile(first, second);
    const result = await comparePixelImages(first, second, { chunkRows: 7 });
    assert.equal(result.pixelIdentical, true);
    assert.equal(result.mae, 0);
    assert.equal(result.psnrDb, Infinity);
    assert.equal(isReencodedDuplicate(result), true);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('identifies a high-quality re-encode using streamed RGB metrics', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'image-depot-reencode-'));
  try {
    const first = path.join(directory, 'quality-95.webp');
    const second = path.join(directory, 'quality-82.webp');
    await sharp(fixtureSvg).webp({ quality: 95 }).toFile(first);
    await sharp(fixtureSvg).webp({ quality: 82 }).toFile(second);
    const result = await comparePixelImages(first, second, { chunkRows: 11 });
    assert.equal(result.dimensionsMatch, true);
    assert.equal(result.pixelIdentical, false);
    assert.ok(Number.isFinite(result.mae));
    assert.ok(result.totalPixels > 0);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('does not compare images with different dimensions', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'image-depot-dimensions-'));
  try {
    const first = path.join(directory, 'first.webp');
    const second = path.join(directory, 'second.webp');
    await sharp(fixtureSvg).webp().toFile(first);
    await sharp(fixtureSvg).resize(120, 80).webp().toFile(second);
    const result = await comparePixelImages(first, second);
    assert.equal(result.comparable, false);
    assert.equal(result.reason, 'DIMENSIONS_DIFFER');
    assert.equal(isReencodedDuplicate(result), false);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('uses configurable MAE and PSNR thresholds', () => {
  const metrics = { comparable: true, dimensionsMatch: true, pixelIdentical: false, mae: 2, psnrDb: 38 };
  assert.equal(isReencodedDuplicate(metrics, { maxMae: 2.5, minPsnrDb: 37 }), true);
  assert.equal(isReencodedDuplicate(metrics, { maxMae: 1, minPsnrDb: 37 }), false);
});
