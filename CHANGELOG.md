# Changelog

All notable changes to ImageDepot are documented here.

## [2.0.3] - 2026-12-26

### Security

- Ignore client-controlled Host headers when parsing request URLs, preventing malformed Host values from crashing the async HTTP handler.
- Derive managed image paths only from validated PC/PE categories and numeric IDs; reject symlinked managed paths and UP symlink inputs.
- Add regression tests for malformed Host headers, path traversal metadata and symlinked image paths.


## [2.0.2] - 2026-12-26

### Security

- Support pinning the MySQL `caching_sha2_password` RSA public key through `MYSQL_SERVER_PUBLIC_KEY_BASE64`, avoiding unauthenticated public-key retrieval on non-TLS connections.
- Validate the configured key as a PEM RSA public key before creating the connection pool.

### Documentation and tests

- Document the distinction between pinned RSA password exchange and full-connection TLS encryption.
- Add unit tests for valid, malformed and non-RSA key input.

## [2.0.1] - 2026-12-26

### Security

- Bind Docker-published API ports to the host loopback address by default; document safe private-interface overrides for remote reverse proxies.
- Harden both Compose variants with a read-only container root filesystem, a bounded temporary filesystem, dropped Linux capabilities, no-new-privileges, an init process and a PID limit.
- Reduce CI permissions to read-only, replace lockfile-mutating `npm install` with deterministic `npm ci`, and remove automatic commits/pushes from pull-request workflows.
- Scope GHCR and release write permissions to the publishing job; refresh GitHub Actions to supported Node.js 24-compatible major versions.
- Add CodeQL analysis and weekly Dependabot updates for npm, Docker and GitHub Actions.

### Documentation

- Add a security hardening guide covering the unauthenticated read-only API, reverse-proxy access control, MySQL TLS/network restrictions, environment-file permissions and coordinated backups.
- Update README, operations guidance and the security policy with the safer deployment defaults.

## [2.0.0] - 2026-12-19

### First LTS release

- Make MySQL 8 the authoritative runtime index; keep JSON as one-time 1.4.0 migration input and optional export.
- Add schema migrations and transactional migration from the legacy v1/v2 JSON manifest. Preserve the original JSON file.
- Add stable image_uid UUIDs and the X-Image-UID response header so callers can retain identity across numeric ID compaction.
- Store image metadata, source/output SHA-256, pHash, pending upload reservations and repair journals in InnoDB.
- Replace per-upload full JSON rewrites with incremental MySQL transactions.
- Cache category image lists and duplicate indexes in memory; update caches incrementally during uploads.
- Watch PC and PE file deletion events, confirm missing files and repair category IDs by moving the highest valid file into the smallest missing ID.
- Add write-ahead repair_jobs and startup recovery for interrupted source → temporary → target renames.
- Add periodic integrity reconciliation as a fallback to filesystem event watching; default interval is 10 minutes.
- Only treat confirmed ENOENT as a missing image; preserve metadata on permission and generic I/O errors.
- Add JSON export command, migration guide, database operations documentation and initial LTS policy.
- Expand CI to run MySQL 8.4 integration, Docker and portable Linux x86_64 smoke tests.
- Release MySQL-backed Docker image and Linux x86_64/glibc portable runtime.

### Compatibility notes

- Numeric image IDs and paths may change during tail-to-gap compaction. X-Image-UID is the permanent image identity.
- MySQL is required at runtime. 1.4.0's JSON runtime index is not a 2.0.0 writable source of truth.
- Do not run 1.4.0 and 2.0.0 simultaneously against one writable image library.
- LTS maintenance window ends 2027-12-19.

## [1.4.0] - 2026-12-19

- Add error quarantine, daily logs, configurable processing concurrency and bounded pixel-level duplicate comparison.
- Add portable Linux x86_64 runtime bundle and Docker packaging from the same runtime layout.
- Add recursive UP processing and periodic reconciliation.

