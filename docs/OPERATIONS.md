# Operations Guide

## Requirements and single-writer rule

- MySQL 8.0+ is required; MySQL 8.4 LTS is recommended.
- Configure MYSQL_HOST, MYSQL_PORT, MYSQL_DATABASE, MYSQL_USER and MYSQL_PASSWORD.
- Use a dedicated database and least-privilege account.
- Prefer TLS with a trusted CA and a server certificate containing the correct SAN for MYSQL_HOST.
- If TLS identity validation is unavailable for a MySQL auto-generated certificate, ImageDepot can pin the MySQL caching_sha2_password RSA public key with MYSQL_SERVER_PUBLIC_KEY_BASE64. Encode the server's public_key.pem as a single-line base64 value. This pins password exchange only; it does not encrypt SQL traffic. Use it only over an encrypted private network, and never enable arbitrary public-key retrieval.
- Run one writable ImageDepot instance per library/database. Multiple writers sharing a data directory are not supported.
- Keep the image directories on persistent storage. MySQL stores metadata, hashes, IDs and task state; it does not store image BLOBs.

## Storage layout

~~~text
data/
├── index.json             # legacy 1.4.0 import input, preserved after migration
├── index-export.json      # optional export
├── logs/YYYY-MM-DD.log
└── images/
    ├── UP/                # incoming and pending files
    ├── PC/                # indexed PC WebP images
    ├── PE/                # indexed PE WebP images
    └── error/             # quarantined original inputs
~~~

Only put new inputs into UP. The importer does not watch error. Error files retain their original bytes and are never automatically deleted.

## Database schema

| Table | Purpose |
|---|---|
| images | committed image rows, UID, category/ID, relative path, dimensions, size, timestamps and SHA/pHash |
| pending | reserved ID and input metadata for in-flight work |
| repair_jobs | write-ahead journal for a file rename and number-compaction task |
| schema_migrations | applied schema and legacy-index migration markers |

The images primary key is (type, image_id). image_uid is a stable UUID unique across images. Numeric IDs and file_path may change during compaction; image_uid and image content hashes do not.

## 1.4.0 to 2.0.0 migration

Read docs/MIGRATION-2.0.0.md before upgrading. On first initialization, if MySQL is empty and has no schema migration marker, the service imports index.json in a MySQL transaction. The JSON source is not renamed, rewritten or deleted. A non-empty database without its migration marker is rejected rather than overwritten.

Do not run 1.4.0 and 2.0.0 against the same writable data directory at the same time. 1.4.0 does not understand MySQL and cannot see writes or compactions performed by 2.0.0.

## Upload processing

Copy new files to images/UP/. The service waits for stable writes, validates real content, hashes the source, performs duplicate checks, reserves a category-specific ID in MySQL, writes/preserves WebP, commits the image row and pending removal in a transaction, then removes the source from UP.

Supported formats: JPEG, PNG, WebP, GIF, AVIF and TIFF. Valid WebP input is copied byte-for-byte. Other supported formats are converted to WebP.

## Duplicate detection

1. SHA-256 checks byte-identical files.
2. 64-bit DCT pHash screens visual candidates by Hamming distance (default 5).
3. Same-dimension candidates may receive streamed RGB pixel comparison using bounded row chunks.

A re-encoded duplicate must have identical decoded pixel hashes, or satisfy both MAE <= DUPLICATE_PIXEL_MAE_MAX and PSNR >= DUPLICATE_PIXEL_PSNR_MIN_DB. Defaults are 3 and 35 dB. Other pHash candidates are marked as similar, not exact duplicates. Different dimensions are not resized. No original error/quarantine file is automatically removed.

Pixel comparison metrics include decoded-pixel SHA-256, MAE, RMSE, maximum channel difference, different-pixel percentage and PSNR. The percentage alone is not a duplicate decision.

## Delete detection and number compaction

### Fast path

Chokidar watches PC and PE independently. On a numbered WebP unlink event, the service waits IMAGE_DELETE_CONFIRM_MS (default 1500 ms) before reconciling the category. Repeated events are debounced by category. Random API ENOENT responses schedule the same repair path.

Permission errors and transient I/O errors are not treated as deletions. The random API does not remove a row for a generic stream error.

### Fallback path

RECONCILIATION_INTERVAL_MS defaults to 600000 ms (10 minutes). Startup also performs a full directory/index reconciliation. Set to 0 to disable only the periodic timer; event watching and startup reconciliation remain enabled.

Unchanged files reuse saved stat metadata to avoid recalculating SHA-256 and pHash. The fallback checks directory entries and file stat information; it does not decode every unchanged image on each pass.

### Tail-to-gap compaction

PC and PE are independent. For each category, find the smallest missing number and the highest valid existing numbered image. Move the tail file to the gap, update the MySQL row and repeat. If the highest number itself was deleted, no move is needed; the last ID naturally contracts.

Example: deleting PC/1200.webp when PC/10000.webp is the tail moves the file bytes from 10000 to 1200 and contracts the tail to 9999. The image is not re-encoded, re-hashed or reclassified. image_uid remains the same; the numeric ID and path change.

### Crash recovery

Filesystem rename and MySQL commit are not one atomic operation. Before moving a file, ImageDepot inserts a repair_jobs row with source, temporary and target paths. It then moves source → temporary → target and commits the new ID/path and job completion in one MySQL transaction.

On startup:
- target exists and source/temp do not: complete the MySQL commit;
- temporary exists and source/target do not: finish the move, then commit;
- source exists and temporary/target do not: resume the move;
- any ambiguous path combination: mark the job blocked, log it and preserve files without overwrite/delete.

Review blocked jobs in MySQL and their matching log entries before manual intervention. Do not remove .repair-*.tmp files until the job state and actual paths are reconciled. If recovery is unresolved, the service stays unready and rejects random-image requests with HTTP 503; restart only after correcting the repair state. A MySQL advisory lock is held for the lifetime of the service to prevent a second writer from opening the same database.

## Stable API identity

Existing endpoints and headers remain. X-Image-UID is added alongside X-Image-ID, X-Image-Type and X-Image-Key. Numeric IDs can change after compaction. Store X-Image-UID when a caller needs a permanent image identity.

## Concurrency and performance

PROCESS_CONCURRENCY controls image-processing workers, 1–32 (default 2). Image verification, hashing, pixel comparison and conversion run concurrently. ID reservations and DB mutations are serialized by the in-process reservation queue and protected by MySQL primary keys/transactions.

Higher concurrency increases CPU and memory usage, especially with high-resolution pixel comparisons. Choose a value from real NAS measurements. A high worker limit does not mean all workers will saturate CPU at all times.

Duplicate candidate indexes are built at startup and incrementally maintained for new/pending images rather than rebuilt in the per-upload reservation critical section. Per-category random image lists are cached and updated with the index.

## Daily logs

Logs are written to data/logs/YYYY-MM-DD.log, one file per local calendar day. Entries contain an ISO timestamp, level, action and structured context.

- LOG_LEVEL=trace: trace, debug, info, warn and error.
- LOG_LEVEL=debug: debug, info, warn and error.
- LOG_LEVEL=info: info, warn and error.
- LOG_LEVEL=warn: warn and error.
- LOG_LEVEL=off: disable file logging.
- LOG_RETENTION_DAYS=30: retain the current day and previous 29 calendar days; 0 disables automatic deletion.

Retention cleanup only removes files named YYYY-MM-DD.log inside the logs folder.

## Exporting the index

Export the current MySQL state without overwriting the legacy import file:

~~~bash
# Source checkout
npm run export:index
node scripts/export-index.js /path/to/index-export.json

# Docker container
docker exec image-depot node /opt/image-depot/app/scripts/export-index.js /data/index-export.json

# Linux x86_64 portable bundle, from its root directory
set -a; . ./.env; set +a
./bin/node ./app/scripts/export-index.js ./data/index-export.json
~~~

The export is a JSON v2-compatible manifest containing images, pending records and their stable UID fields. It is for audit, migration and recovery; MySQL remains authoritative during normal 2.0 operation.

## Docker

~~~bash
umask 077
cp .env.example .env
chmod 600 .env
# Configure MySQL connectivity and credentials.
mkdir -p data/images/{UP,PC,PE,error} data/logs
docker compose -f docker-compose.ghcr.yml config
docker compose -f docker-compose.ghcr.yml up -d
docker compose -f docker-compose.ghcr.yml logs -f image-depot
~~~

The Compose files publish the API on `127.0.0.1` by default using `BIND_ADDRESS`. This is the recommended setting when OpenResty runs on the same host. For a reverse proxy on another machine, bind only to a private LAN/EasyTier address and restrict the source address with the host firewall. Do not set `BIND_ADDRESS=0.0.0.0` unless an independent firewall policy blocks all unintended sources.

The container also runs with a read-only root filesystem, a size-limited `/tmp` tmpfs, all Linux capabilities dropped, `no-new-privileges`, an init process and a PID limit. Persistent writes are limited to the mounted `/data` directory. Ensure the host data directory is writable by the image's unprivileged `node` user before starting the service.

After startup, verify locally:

~~~bash
curl -fsS http://127.0.0.1:3000/healthz
docker compose -f docker-compose.ghcr.yml ps
ss -lnt
~~~

The listening socket should be bound to the configured private host address (127.0.0.1 by default), not a public interface. See [Security hardening guide](SECURITY-HARDENING.md) for reverse-proxy, MySQL, firewall and backup guidance.

In Docker, DATA_DIR=/data. MYSQL_HOST must be reachable from the container. 127.0.0.1 points to the container itself unless MySQL shares that network namespace.

## Linux x86_64 portable runtime

The portable archive contains a bundled Node.js x86_64 ELF, application source, Sharp native modules and launcher. It targets glibc and requires a reachable MySQL 8+ server. It is not a single statically linked application ELF.

~~~bash
npm ci
npm run build:linux:x64
~~~

## LTS

ImageDepot 2.0.0 is the first LTS release. Its stated maintenance window ends 2027-12-19. Critical/security/data-integrity fixes are prioritized during this period. See docs/LTS.md.
