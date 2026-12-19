import fs from 'node:fs/promises';
import path from 'node:path';

const LEVELS = Object.freeze({
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  off: Infinity
});

function localDateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export class DailyLogger {
  constructor(options = {}) {
    this.directory = path.resolve(options.directory || './data/logs');
    this.level = Object.hasOwn(LEVELS, options.level) ? options.level : 'info';
    this.retentionDays = Number.isSafeInteger(options.retentionDays) && options.retentionDays >= 0
      ? options.retentionDays
      : 30;
    this.queue = Promise.resolve();
    this.currentDay = null;
    this.lastPruneDay = null;
    this.closed = false;
  }

  enabled(level) {
    return this.level !== 'off' &&
      Object.hasOwn(LEVELS, level) &&
      LEVELS[level] >= LEVELS[this.level];
  }

  async init() {
    if (this.level === 'off') return;
    await fs.mkdir(this.directory, { recursive: true });
    await this.pruneExpiredLogs(new Date());
    this.lastPruneDay = localDateKey(new Date());
    await this.info('Daily logger initialized', {
      level: this.level,
      retentionDays: this.retentionDays
    });
  }

  async pruneExpiredLogs(now = new Date()) {
    if (this.retentionDays === 0) return 0;
    let entries;
    try {
      entries = await fs.readdir(this.directory, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return 0;
      throw error;
    }

    const cutoff = new Date(now);
    cutoff.setHours(0, 0, 0, 0);
    cutoff.setDate(cutoff.getDate() - this.retentionDays);
    if (this.retentionDays > 0) cutoff.setDate(cutoff.getDate() + 1);
    const cutoffKey = localDateKey(cutoff);
    let removed = 0;

    for (const entry of entries) {
      if (!entry.isFile() || !/^\d{4}-\d{2}-\d{2}\.log$/.test(entry.name)) continue;
      const day = entry.name.slice(0, 10);
      if (day < cutoffKey) {
        await fs.unlink(path.join(this.directory, entry.name));
        removed += 1;
      }
    }
    return removed;
  }

  log(level, message, details) {
    if (this.closed || !this.enabled(level)) return Promise.resolve();

    const now = new Date();
    const day = localDateKey(now);
    const timestamp = now.toISOString();
    const suffix = details === undefined ? '' : ` ${JSON.stringify(details)}`;
    const line = `${timestamp} [${level.toUpperCase()}] ${String(message)}${suffix}\n`;
    const file = path.join(this.directory, `${day}.log`);

    this.queue = this.queue.then(async () => {
      if (this.currentDay !== day) this.currentDay = day;
      if (this.lastPruneDay !== day) {
        await this.pruneExpiredLogs(now);
        this.lastPruneDay = day;
      }
      await fs.appendFile(file, line, { encoding: 'utf8', mode: 0o640 });
    }).catch((error) => {
      process.stderr.write(`ImageDepot logger failure: ${error.message}\n`);
    });
    return this.queue;
  }

  trace(message, details) { return this.log('trace', message, details); }
  debug(message, details) { return this.log('debug', message, details); }
  info(message, details) { return this.log('info', message, details); }
  warn(message, details) { return this.log('warn', message, details); }
  error(message, details) { return this.log('error', message, details); }

  async flush() {
    await this.queue;
  }

  async close() {
    await this.flush();
    this.closed = true;
  }
}
