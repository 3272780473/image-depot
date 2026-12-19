import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DailyLogger } from './logger.js';

test('writes timestamped daily log entries and respects the configured threshold', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'image-depot-logs-'));
  try {
    const logger = new DailyLogger({ directory, level: 'warn', retentionDays: 30 });
    await logger.init();
    await logger.info('hidden info');
    await logger.debug('hidden debug');
    await logger.warn('visible warning', { file: 'bad.jpg' });
    await logger.flush();
    const day = new Date();
    const key = [day.getFullYear(), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0')].join('-');
    const content = await fs.readFile(path.join(directory, key + '.log'), 'utf8');
    assert.match(content, /\\[WARN\\] visible warning/);
    assert.doesNotMatch(content, /hidden info|hidden debug/);
    await logger.close();
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('off level writes no files', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'image-depot-logs-off-'));
  try {
    const logger = new DailyLogger({ directory, level: 'off', retentionDays: 30 });
    await logger.init();
    await logger.warn('hidden');
    assert.deepEqual(await fs.readdir(directory), []);
    await logger.close();
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('retention removes only expired daily log files', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'image-depot-logs-retention-'));
  try {
    await fs.writeFile(path.join(directory, '2020-01-01.log'), 'old');
    await fs.writeFile(path.join(directory, '2020-01-01.txt'), 'keep');
    await fs.mkdir(path.join(directory, 'nested'));
    const logger = new DailyLogger({ directory, level: 'info', retentionDays: 7 });
    await logger.pruneExpiredLogs(new Date('2026-12-19T12:00:00'));
    assert.equal(await fs.stat(path.join(directory, '2020-01-01.log')).then(() => false, () => true), true);
    assert.equal(await fs.readFile(path.join(directory, '2020-01-01.txt'), 'utf8'), 'keep');
    assert.equal(await fs.stat(path.join(directory, 'nested')).then(() => true), true);
    await logger.close();
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
