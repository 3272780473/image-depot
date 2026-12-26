import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import mysql from 'mysql2/promise';
import { findFirstMissingId } from './id.js';

function dateToSql(value) {
  const date = value ? new Date(value) : new Date();
  if (!Number.isFinite(date.getTime())) return new Date().toISOString().slice(0, 23).replace('T', ' ');
  return date.toISOString().slice(0, 23).replace('T', ' ');
}

function dateFromSql(value) {
  if (!value) return new Date().toISOString();
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value).replace(' ', 'T') + (String(value).endsWith('Z') ? '' : 'Z')).toISOString();
}

function imageRow(record) {
  return [
    record.imageUid || record.uid || crypto.randomUUID(),
    record.type,
    record.id,
    record.file || record.filePath,
    record.width || 0,
    record.height || 0,
    record.size || 0,
    record.mtimeMs ?? null,
    record.ctimeMs ?? null,
    record.sourceSha256 || null,
    record.outputSha256 || null,
    record.pHash || null,
    dateToSql(record.addedAt)
  ];
}

function pendingRow(record) {
  return [
    record.imageUid || record.uid || crypto.randomUUID(),
    record.type,
    record.id,
    record.sourceName,
    record.sourceSha256 || null,
    record.pHash || null,
    record.width || 0,
    record.height || 0,
    dateToSql(record.startedAt)
  ];
}

function rowToImage(row) {
  return {
    imageUid: row.image_uid,
    uid: row.image_uid,
    type: row.type,
    id: Number(row.image_id),
    file: row.file_path,
    width: Number(row.width),
    height: Number(row.height),
    size: Number(row.size_bytes),
    mtimeMs: row.mtime_ms === null ? null : Number(row.mtime_ms),
    ctimeMs: row.ctime_ms === null ? null : Number(row.ctime_ms),
    sourceSha256: row.source_sha256,
    outputSha256: row.output_sha256,
    pHash: row.phash,
    addedAt: dateFromSql(row.added_at)
  };
}

function rowToPending(row) {
  return {
    imageUid: row.image_uid,
    uid: row.image_uid,
    type: row.type,
    id: Number(row.image_id),
    sourceName: row.source_name,
    sourceSha256: row.source_sha256,
    pHash: row.phash,
    width: Number(row.width),
    height: Number(row.height),
    startedAt: dateFromSql(row.started_at)
  };
}

function sameImage(a, b) {
  return a && b &&
    a.imageUid === (b.imageUid || b.uid) &&
    a.file === b.file &&
    Number(a.width) === Number(b.width) &&
    Number(a.height) === Number(b.height) &&
    Number(a.size) === Number(b.size) &&
    Number(a.mtimeMs ?? 0) === Number(b.mtimeMs ?? 0) &&
    Number(a.ctimeMs ?? 0) === Number(b.ctimeMs ?? 0) &&
    (a.sourceSha256 || null) === (b.sourceSha256 || null) &&
    (a.outputSha256 || null) === (b.outputSha256 || null) &&
    (a.pHash || null) === (b.pHash || null) &&
    dateToSql(a.addedAt) === dateToSql(b.addedAt);
}

function samePending(a, b) {
  return a && b &&
    a.imageUid === (b.imageUid || b.uid) &&
    a.sourceName === b.sourceName &&
    (a.sourceSha256 || null) === (b.sourceSha256 || null) &&
    (a.pHash || null) === (b.pHash || null) &&
    Number(a.width) === Number(b.width) &&
    Number(a.height) === Number(b.height) &&
    dateToSql(a.startedAt) === dateToSql(b.startedAt);
}

function key(type, id) {
  return type + ':' + Number(id);
}

export function decodePinnedServerPublicKey(encoded) {
  if (encoded === undefined || encoded === null || String(encoded).trim() === '') return undefined;

  const compact = String(encoded).trim().replace(/\\s+/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) {
    throw new Error('MYSQL_SERVER_PUBLIC_KEY_BASE64 must contain valid base64.');
  }

  const decoded = Buffer.from(compact, 'base64');
  if (!decoded.length || decoded.toString('base64').replace(/=+$/, '') !== compact.replace(/=+$/, '')) {
    throw new Error('MYSQL_SERVER_PUBLIC_KEY_BASE64 must contain valid base64.');
  }

  const pem = decoded.toString('utf8');
  let publicKey;
  try {
    publicKey = crypto.createPublicKey(pem);
  } catch {
    throw new Error('MYSQL_SERVER_PUBLIC_KEY_BASE64 must decode to a valid PEM RSA public key.');
  }

  if (publicKey.type !== 'public' || publicKey.asymmetricKeyType !== 'rsa') {
    throw new Error('The pinned MySQL server public key must be an RSA public key.');
  }

  return pem;
}

export class MySqlIndexStore {
  constructor(config) {
    this.config = config;
    this.pool = null;
    this.lockConnection = null;
    const dbLock = 'image-depot:db:' + crypto.createHash('sha256').update(config.mysqlDatabase).digest('hex').slice(0, 40);
    const dataLock = 'image-depot:data:' + crypto.createHash('sha256').update(path.resolve(config.dataDir || './data')).digest('hex').slice(0, 39);
    this.lockNames = [dbLock, dataLock];
    this.initialized = false;
  }

  async init(indexPath, firstImageId = 1001) {
    if (!this.config.mysqlHost || !this.config.mysqlDatabase || !this.config.mysqlUser || !this.config.mysqlPassword) {
      throw new Error('MySQL is required. Configure MYSQL_HOST, MYSQL_DATABASE, MYSQL_USER and MYSQL_PASSWORD.');
    }

    const serverPublicKey = decodePinnedServerPublicKey(this.config.mysqlServerPublicKeyBase64);

    this.pool = mysql.createPool({
      host: this.config.mysqlHost,
      port: this.config.mysqlPort,
      database: this.config.mysqlDatabase,
      user: this.config.mysqlUser,
      password: this.config.mysqlPassword,
      connectionLimit: Math.max(2, this.config.mysqlConnectionLimit || 10),
      waitForConnections: true,
      queueLimit: 0,
      connectTimeout: this.config.mysqlConnectTimeoutMs,
      timezone: 'Z',
      charset: 'utf8mb4',
      enableKeepAlive: true,
      decimalNumbers: true,
      ssl: this.config.mysqlSsl ? {} : undefined,
      serverPublicKey
    });

    await this.pool.query('SELECT 1');
    this.lockConnection = await this.pool.getConnection();
    const acquired = [];
    for (const lockName of this.lockNames) {
      const [[lock]] = await this.lockConnection.query('SELECT GET_LOCK(?, 0) AS acquired', [lockName]);
      if (Number(lock.acquired) !== 1) {
        for (const acquiredName of acquired.reverse()) {
          await this.lockConnection.query('SELECT RELEASE_LOCK(?)', [acquiredName]).catch(() => {});
        }
        this.lockConnection.release();
        this.lockConnection = null;
        throw new Error('Another ImageDepot process already uses this database or data directory. Only one writable instance is allowed per library.');
      }
      acquired.push(lockName);
    }
    await this.createSchema();
    await this.migrateLegacyJson(indexPath, firstImageId);
    this.initialized = true;
  }

  async createSchema() {
    const statements = [
      "CREATE TABLE IF NOT EXISTS schema_migrations (version INT NOT NULL PRIMARY KEY, description VARCHAR(255) NOT NULL, applied_at DATETIME(3) NOT NULL)",
      "CREATE TABLE IF NOT EXISTS images (image_uid CHAR(36) NOT NULL, type ENUM('PC','PE') NOT NULL, image_id BIGINT UNSIGNED NOT NULL, file_path VARCHAR(512) NOT NULL, width INT UNSIGNED NOT NULL, height INT UNSIGNED NOT NULL, size_bytes BIGINT UNSIGNED NOT NULL DEFAULT 0, mtime_ms DOUBLE NULL, ctime_ms DOUBLE NULL, source_sha256 CHAR(64) NULL, output_sha256 CHAR(64) NULL, phash CHAR(16) NULL, added_at DATETIME(3) NOT NULL, PRIMARY KEY (type,image_id), UNIQUE KEY uq_images_uid (image_uid), UNIQUE KEY uq_images_file (file_path), KEY idx_images_source_sha (source_sha256), KEY idx_images_output_sha (output_sha256), KEY idx_images_phash (phash)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci",
      "CREATE TABLE IF NOT EXISTS pending (image_uid CHAR(36) NOT NULL, type ENUM('PC','PE') NOT NULL, image_id BIGINT UNSIGNED NOT NULL, source_name VARCHAR(512) NOT NULL, source_sha256 CHAR(64) NULL, phash CHAR(16) NULL, width INT UNSIGNED NOT NULL, height INT UNSIGNED NOT NULL, started_at DATETIME(3) NOT NULL, PRIMARY KEY (type,image_id), UNIQUE KEY uq_pending_uid (image_uid)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci",
      "CREATE TABLE IF NOT EXISTS repair_jobs (id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, type ENUM('PC','PE') NOT NULL, missing_id BIGINT UNSIGNED NOT NULL, source_id BIGINT UNSIGNED NOT NULL, image_uid CHAR(36) NOT NULL, source_path VARCHAR(512) NOT NULL, temporary_path VARCHAR(512) NOT NULL, target_path VARCHAR(512) NOT NULL, state ENUM('prepared','staged','moved','blocked','completed') NOT NULL DEFAULT 'prepared', last_error TEXT NULL, created_at DATETIME(3) NOT NULL, updated_at DATETIME(3) NOT NULL, KEY idx_repair_state (state,type,id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci"
    ];
    for (const statement of statements) await this.pool.query(statement);
  }

  async migrateLegacyJson(indexPath, firstImageId) {
    const [versions] = await this.pool.execute('SELECT version FROM schema_migrations WHERE version = 1');
    if (versions.length) return;

    const [[imageCount]] = await this.pool.query('SELECT COUNT(*) AS total FROM images');
    const [[pendingCount]] = await this.pool.query('SELECT COUNT(*) AS total FROM pending');
    if (Number(imageCount.total) || Number(pendingCount.total)) {
      throw new Error('MySQL contains records but the migration marker is missing. Refusing to overwrite or guess the database state.');
    }

    let legacy = { images: [], pending: [], firstImageId };
    try {
      const raw = await fs.readFile(indexPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (![1, 2].includes(parsed.version) || !Array.isArray(parsed.images) || !Array.isArray(parsed.pending)) {
        throw new Error('Unsupported or malformed legacy index.json structure.');
      }
      legacy = {
        images: parsed.images,
        pending: parsed.pending,
        firstImageId: Number.isSafeInteger(parsed.firstImageId) ? parsed.firstImageId : firstImageId
      };
    } catch (error) {
      if (error.code !== 'ENOENT') {
        throw new Error('Legacy index.json could not be safely migrated. The original file was not changed: ' + error.message);
      }
    }

    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      for (const record of legacy.images) {
        const values = imageRow({ ...record, imageUid: record.imageUid || record.uid || crypto.randomUUID() });
        await connection.execute(
          'INSERT INTO images (image_uid,type,image_id,file_path,width,height,size_bytes,mtime_ms,ctime_ms,source_sha256,output_sha256,phash,added_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
          values
        );
      }
      for (const record of legacy.pending) {
        const values = pendingRow({ ...record, imageUid: record.imageUid || record.uid || crypto.randomUUID() });
        await connection.execute(
          'INSERT INTO pending (image_uid,type,image_id,source_name,source_sha256,phash,width,height,started_at) VALUES (?,?,?,?,?,?,?,?,?)',
          values
        );
      }
      await connection.execute(
        'INSERT INTO schema_migrations (version,description,applied_at) VALUES (1,?,UTC_TIMESTAMP(3))',
        [legacy.images.length ? 'Imported legacy JSON index' : 'Initialized empty MySQL index']
      );
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  async loadManifest(firstImageId = 1001) {
    const [imageRows] = await this.pool.query('SELECT * FROM images ORDER BY type,image_id');
    const [pendingRows] = await this.pool.query('SELECT * FROM pending ORDER BY type,image_id');
    const images = imageRows.map(rowToImage);
    const pending = pendingRows.map(rowToPending);
    const records = [...images, ...pending];
    return {
      version: 3,
      firstImageId,
      nextIds: {
        PC: findFirstMissingId(records, 'PC', firstImageId),
        PE: findFirstMissingId(records, 'PE', firstImageId)
      },
      updatedAt: new Date().toISOString(),
      images,
      pending
    };
  }

  async syncManifest(manifest) {
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      const [imageRows] = await connection.query('SELECT * FROM images FOR UPDATE');
      const [pendingRows] = await connection.query('SELECT * FROM pending FOR UPDATE');
      const oldImages = new Map(imageRows.map(row => [key(row.type, row.image_id), rowToImage(row)]));
      const oldPending = new Map(pendingRows.map(row => [key(row.type, row.image_id), rowToPending(row)]));
      const newImages = new Map();
      const newPending = new Map();

      for (const record of manifest.images) {
        record.imageUid ||= record.uid || crypto.randomUUID();
        record.uid = record.imageUid;
        const k = key(record.type, record.id);
        newImages.set(k, record);
        const previous = oldImages.get(k);
        if (!sameImage(previous, record)) {
          await connection.execute(
            'INSERT INTO images (image_uid,type,image_id,file_path,width,height,size_bytes,mtime_ms,ctime_ms,source_sha256,output_sha256,phash,added_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE image_uid=VALUES(image_uid),file_path=VALUES(file_path),width=VALUES(width),height=VALUES(height),size_bytes=VALUES(size_bytes),mtime_ms=VALUES(mtime_ms),ctime_ms=VALUES(ctime_ms),source_sha256=VALUES(source_sha256),output_sha256=VALUES(output_sha256),phash=VALUES(phash),added_at=VALUES(added_at)',
            imageRow(record)
          );
        }
      }
      for (const [k, previous] of oldImages) {
        if (!newImages.has(k)) await connection.execute('DELETE FROM images WHERE type=? AND image_id=?', [previous.type, previous.id]);
      }

      for (const record of manifest.pending) {
        record.imageUid ||= record.uid || crypto.randomUUID();
        record.uid = record.imageUid;
        const k = key(record.type, record.id);
        newPending.set(k, record);
        if (!samePending(oldPending.get(k), record)) {
          await connection.execute(
            'INSERT INTO pending (image_uid,type,image_id,source_name,source_sha256,phash,width,height,started_at) VALUES (?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE image_uid=VALUES(image_uid),source_name=VALUES(source_name),source_sha256=VALUES(source_sha256),phash=VALUES(phash),width=VALUES(width),height=VALUES(height),started_at=VALUES(started_at)',
            pendingRow(record)
          );
        }
      }
      for (const [k, previous] of oldPending) {
        if (!newPending.has(k)) await connection.execute('DELETE FROM pending WHERE type=? AND image_id=?', [previous.type, previous.id]);
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  async insertPending(record) {
    await this.pool.execute(
      'INSERT INTO pending (image_uid,type,image_id,source_name,source_sha256,phash,width,height,started_at) VALUES (?,?,?,?,?,?,?,?,?)',
      pendingRow(record)
    );
  }

  async commitUpload(record, pending) {
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      await connection.execute(
        'INSERT INTO images (image_uid,type,image_id,file_path,width,height,size_bytes,mtime_ms,ctime_ms,source_sha256,output_sha256,phash,added_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
        imageRow(record)
      );
      await connection.execute('DELETE FROM pending WHERE type=? AND image_id=?', [pending.type, pending.id]);
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  async removePending(record) {
    await this.pool.execute('DELETE FROM pending WHERE type=? AND image_id=?', [record.type, record.id]);
  }

  async deleteImage(type, id) {
    await this.pool.execute('DELETE FROM images WHERE type=? AND image_id=?', [type, id]);
  }

  async createRepairJob(job) {
    const [result] = await this.pool.execute(
      'INSERT INTO repair_jobs (type,missing_id,source_id,image_uid,source_path,temporary_path,target_path,state,created_at,updated_at) VALUES (?,?,?,?,?,?,?,"prepared",UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))',
      [job.type, job.missingId, job.sourceId, job.imageUid, job.sourcePath, job.temporaryPath, job.targetPath]
    );
    return Number(result.insertId);
  }

  async updateRepairJobState(id, state, error = null) {
    await this.pool.execute(
      'UPDATE repair_jobs SET state=?,last_error=?,updated_at=UTC_TIMESTAMP(3) WHERE id=?',
      [state, error, id]
    );
  }

  async getOpenRepairJobs() {
    const [rows] = await this.pool.query("SELECT * FROM repair_jobs WHERE state <> 'completed' ORDER BY id");
    return rows.map(row => ({
      id: Number(row.id),
      type: row.type,
      missingId: Number(row.missing_id),
      sourceId: Number(row.source_id),
      imageUid: row.image_uid,
      sourcePath: row.source_path,
      temporaryPath: row.temporary_path,
      targetPath: row.target_path,
      state: row.state,
      lastError: row.last_error
    }));
  }

  async commitRepairJob(job, record) {
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      await connection.execute(
        'DELETE FROM images WHERE type=? AND image_id=?',
        [job.type, job.missingId]
      );
      const [updated] = await connection.execute(
        'UPDATE images SET image_id=?,file_path=? WHERE image_uid=? AND type=? AND image_id=?',
        [job.missingId, job.targetPath, job.imageUid, job.type, job.sourceId]
      );
      if (updated.affectedRows !== 1) throw new Error('Repair source record changed before commit.');
      await connection.execute(
        'UPDATE repair_jobs SET state="completed",last_error=NULL,updated_at=UTC_TIMESTAMP(3) WHERE id=?',
        [job.id]
      );
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  async exportManifest(firstImageId = 1001) {
    return this.loadManifest(firstImageId);
  }

  async close() {
    if (this.lockConnection) {
      for (const lockName of [...this.lockNames].reverse()) {
        try {
          await this.lockConnection.query('SELECT RELEASE_LOCK(?)', [lockName]);
        } catch {
          // Closing the MySQL connection also releases its advisory lock.
        }
      }
      this.lockConnection.release();
      this.lockConnection = null;
    }
    if (this.pool) await this.pool.end();
    this.pool = null;
    this.initialized = false;
  }
}
