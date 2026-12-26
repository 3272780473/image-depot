import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import mysql from 'mysql2/promise';
import { MySqlIndexStore, decodePinnedServerPublicKey } from './mysql-store.js';

test('decodes a pinned RSA public key from base64', () => {
  const { publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });
  const encoded = Buffer.from(publicKey, 'utf8').toString('base64');
  assert.equal(decodePinnedServerPublicKey(encoded), publicKey);
});

test('rejects malformed or non-RSA pinned server keys', () => {
  assert.throws(() => decodePinnedServerPublicKey('not-base64!'), /valid base64/);
  assert.throws(
    () => decodePinnedServerPublicKey(Buffer.from('not a PEM key').toString('base64')),
    /valid PEM RSA public key/
  );

  const { publicKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });
  assert.throws(
    () => decodePinnedServerPublicKey(Buffer.from(publicKey).toString('base64')),
    /must be an RSA public key/
  );
});

const enabled = Boolean(process.env.MYSQL_HOST && process.env.MYSQL_PASSWORD);

test('migrates JSON once, commits uploads transactionally, and repairs IDs without changing image UID', {
  skip: !enabled && 'Set MYSQL_HOST and MYSQL_PASSWORD to run MySQL integration tests.'
}, async () => {
  const database = 'image_depot_test_' + process.pid + '_' + crypto.randomBytes(4).toString('hex');
  const admin = await mysql.createConnection({
    host: process.env.MYSQL_HOST,
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER || 'root',
    password: process.env.MYSQL_PASSWORD,
    database: 'mysql',
    timezone: 'Z'
  });
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'image-depot-mysql-'));
  const indexPath = path.join(dataDir, 'index.json');
  const originalJson = {
    version: 2,
    firstImageId: 1001,
    images: [{
      id: 1001, type: 'PC', file: 'PC/1001.webp', width: 120, height: 60,
      size: 1234, mtimeMs: 10, ctimeMs: 11,
      sourceSha256: 'a'.repeat(64), outputSha256: 'a'.repeat(64),
      pHash: '0123456789abcdef', addedAt: '2026-12-19T00:00:00.000Z'
    }, {
      id: 1002, type: 'PC', file: 'PC/1002.webp', width: 120, height: 60,
      size: 2345, mtimeMs: 20, ctimeMs: 21,
      sourceSha256: 'b'.repeat(64), outputSha256: 'b'.repeat(64),
      pHash: '1123456789abcdef', addedAt: '2026-12-19T00:01:00.000Z'
    }],
    pending: [{
      id: 1001, type: 'PE', sourceName: 'pending.png',
      sourceSha256: 'c'.repeat(64), pHash: '2123456789abcdef',
      width: 60, height: 120, startedAt: '2026-12-19T00:02:00.000Z'
    }]
  };
  await fs.writeFile(indexPath, JSON.stringify(originalJson, null, 2));
  const config = {
    mysqlHost: process.env.MYSQL_HOST,
    mysqlPort: Number(process.env.MYSQL_PORT || 3306),
    mysqlDatabase: database,
    mysqlUser: process.env.MYSQL_USER || 'root',
    mysqlPassword: process.env.MYSQL_PASSWORD,
    mysqlConnectionLimit: 4,
    mysqlConnectTimeoutMs: 10000,
    mysqlSsl: false
  };
  const store = new MySqlIndexStore(config);

  try {
    await admin.query('CREATE DATABASE ' + database + ' CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci');
    await store.init(indexPath, 1001);

    const competingStore = new MySqlIndexStore(config);
    try {
      await assert.rejects(
        competingStore.init(indexPath, 1001),
        /Another ImageDepot process already uses this database or data directory/
      );
    } finally {
      await competingStore.close();
    }

    const loaded = await store.loadManifest(1001);
    assert.equal(loaded.images.length, 2);
    assert.equal(loaded.pending.length, 1);
    assert.equal(loaded.images[0].type, 'PC');
    assert.ok(loaded.images.every((image) => image.imageUid));
    assert.equal(await fs.readFile(indexPath, 'utf8'), JSON.stringify(originalJson, null, 2));

    const pending = loaded.pending[0];
    const completed = {
      ...pending,
      id: 1001,
      type: 'PE',
      file: 'PE/1001.webp',
      size: 456,
      mtimeMs: 30,
      ctimeMs: 31,
      sourceSha256: pending.sourceSha256,
      outputSha256: 'd'.repeat(64),
      pHash: pending.pHash,
      addedAt: pending.startedAt
    };
    await store.commitUpload(completed, pending);
    assert.equal((await store.loadManifest()).pending.length, 0);

    const tail = (await store.loadManifest()).images.find((image) => image.type === 'PC' && image.id === 1002);
    const jobData = {
      type: 'PC',
      missingId: 1001,
      sourceId: 1002,
      imageUid: tail.imageUid,
      sourcePath: 'PC/1002.webp',
      temporaryPath: 'PC/.repair-test.tmp',
      targetPath: 'PC/1001.webp'
    };
    const jobId = await store.createRepairJob(jobData);
    await store.updateRepairJobState(jobId, 'staged');
    await store.commitRepairJob({ id: jobId, ...jobData });

    const afterRepair = await store.loadManifest();
    const moved = afterRepair.images.find((image) => image.type === 'PC' && image.id === 1001);
    assert.equal(moved.imageUid, tail.imageUid);
    assert.equal(moved.file, 'PC/1001.webp');
    assert.equal(afterRepair.images.filter((image) => image.type === 'PC').length, 1);
    assert.equal((await store.getOpenRepairJobs()).length, 0);

    const [[migration]] = await store.pool.query('SELECT COUNT(*) AS total FROM schema_migrations WHERE version=1');
    assert.equal(Number(migration.total), 1);
  } finally {
    await store.close();
    await admin.query('DROP DATABASE IF EXISTS ' + database).catch(() => {});
    await admin.end();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
