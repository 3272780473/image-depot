# Migration: ImageDepot 1.4.0 → 2.0.0 LTS

This guide migrates the runtime index from data/index.json to MySQL. Image files remain in their existing PC, PE, UP and error directories.

## Important behavior

- Stop 1.4.0 before starting 2.0.0. Never run both versions against the same writable library.
- 2.0.0 requires MySQL 8.0+; MySQL 8.4 is recommended.
- On the first start, if the target DB is empty and has no migration marker, the service imports the legacy JSON in one transaction.
- The original data/index.json is preserved byte-for-byte. 2.0.0 does not keep rewriting it.
- If the DB is non-empty but lacks the migration marker, startup fails safely rather than guessing or overwriting existing DB data.
- After migration, MySQL is authoritative. New uploads, deletion compaction and ID changes are not written back into the old index.json.

## Before upgrading

1. Wait until 1.4.0 reports pending=0, activeWorkers=0 and queuedFiles=0.
2. Confirm UP has no files being uploaded or processed.
3. Record the current PC/PE counts and next IDs from /api/stats.
4. Preserve the existing data/index.json, data/images/PC, data/images/PE, data/images/UP, data/images/error and data/logs.
5. Keep the 1.4.0 image and Compose/.env configuration for rollback. Do not delete any existing image backups or audit reports.

## Create the MySQL database

Example for MySQL 8.4. Adjust host restrictions and credentials to your own network policy:

~~~sql
CREATE DATABASE image_depot
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_0900_ai_ci;

CREATE USER 'image_depot'@'%' IDENTIFIED BY 'REPLACE_WITH_A_LONG_RANDOM_PASSWORD';

GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX
  ON image_depot.* TO 'image_depot'@'%';

FLUSH PRIVILEGES;
~~~

The account must be able to create the application tables and read/write them. It does not need global privileges. A MySQL advisory lock prevents two ImageDepot instances from concurrently using the same database.

## Configure 2.0.0

Copy the 2.0.0 .env.example into the deployment folder or merge the new variables into your existing .env. Preserve current image-processing settings and provide:

~~~dotenv
MYSQL_HOST=192.0.2.10
MYSQL_PORT=3306
MYSQL_DATABASE=image_depot
MYSQL_USER=image_depot
MYSQL_PASSWORD=REPLACE_WITH_A_LONG_RANDOM_PASSWORD
MYSQL_CONNECTION_LIMIT=10
MYSQL_CONNECT_TIMEOUT_MS=10000
MYSQL_SSL=false
IMAGE_DELETE_CONFIRM_MS=1500
RECONCILIATION_INTERVAL_MS=600000
~~~

Replace the example IP/password. In Docker, MYSQL_HOST must be the NAS/database address reachable from the container; 127.0.0.1 is the container itself unless MySQL shares that network namespace.

Keep the existing data bind mount. Do not create a new empty data directory for 2.0.0.

## First start and verification

1. Start the 2.0.0 container once.
2. Watch data/logs/YYYY-MM-DD.log for MySQL connection, schema initialization, legacy-index import, startup reconciliation and Image library ready.
3. Query /healthz and /api/stats.
4. Confirm the PC/PE counts match the pre-upgrade values, pending is zero (unless you deliberately retained a pending job), and PC/PE actual file counts match DB/index counts.
5. Confirm data/index.json still exists and its checksum has not changed.
6. Confirm the DB contains images, pending, repair_jobs and schema_migrations.

The first startup reconciliation adopts valid output files not present in the legacy index, preserves existing valid entries, and updates the MySQL rows. Inspect any quarantine/reconciliation warnings before allowing new bulk imports.

## Rollback

A simple switch back to 1.4.0 is safe only before 2.0.0 has accepted new uploads or performed any number compaction. Once 2.0.0 writes or renumbers images, the old index.json is stale.

For a data-consistent rollback after 2.0.0 has written data:

1. Stop 2.0.0 and wait for all upload/repair jobs to finish.
2. Export the MySQL index to a separate JSON file:

   ~~~bash
   npm run export:index
   ~~~

3. Verify the export counts and that its image paths match the actual PC/PE directories.
4. Preserve the original index.json separately.
5. Copy index-export.json to index.json only as the deliberate rollback handoff.
6. Restore 1.4.0 image and Compose configuration, then start 1.4.0.

The export command does not overwrite the original legacy JSON. Do not perform rollback while repair_jobs has blocked or unfinished tasks; resolve/recover them first.

## No destructive cleanup

Do not delete the original JSON, PC/PE images, UP, error, logs, repair journal rows or the previous image until migration verification and your normal backup policy confirm the 2.0.0 deployment is stable.
