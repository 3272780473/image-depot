# Changelog

## 1.4.0 - Error quarantine, pixel duplicate checks, logs and concurrency

- Move all duplicate, similar, invalid, unsupported, empty, oversized, unmanaged, and processing-failed files into images/error; keep UP exclusively for incoming and pending files.
- Migrate legacy marked 1.3.0 files from UP into the new error folder on startup without rewriting their original bytes.
- Add same-dimension streamed RGB pixel comparison after pHash candidate detection, including decoded-pixel SHA-256, MAE, RMSE, maximum channel difference, different-pixel percentage, and PSNR.
- Distinguish byte-identical duplicates, re-encoded pixel-level duplicates, and visual-similarity candidates; never automatically delete source files.
- Add per-day timestamped log files, LOG_LEVEL (info/debug/warn/trace/off), and LOG_RETENTION_DAYS cleanup.
- Add PROCESS_CONCURRENCY (1-32, default 2) with synchronized image ID reservations, pending manifest entries, and commits.
- Expose configured concurrency, active workers, and queued files in /api/stats.
- Add a Linux x86_64 portable runtime archive containing Node.js ELF, application files, and Sharp native dependencies; build the Docker image from the same runtime layout.
- Organize .env.example into commented configuration groups and update operations and API documentation.

## 1.3.0 - Recursive UP imports and safe directory cleanup

- Recursively scan and watch `UP/` up to configurable `UP_RECURSION_DEPTH` (default 30 nested levels; 0 means root only).
- Persist relative upload paths so interrupted nested imports can be recovered after a restart.
- Move rejected and duplicate files to the UP root with collision-safe names while preserving their original bytes.
- After each complete startup batch or debounced live batch, perform one global bottom-up directory scan and remove only directories confirmed empty.
- Preserve over-depth folders, hidden files, symlinks, and any directories that are not empty.
- Add `UP_DIRECTORY_CLEANUP_DELAY_MS` (default 10 seconds) to debounce live cleanup after nested file events.

## 1.2.1 - Configurable pixel-count guard

- Allow `MAX_IMAGE_PIXELS=0` (or `false` / `unlimited`) to disable Sharp's pixel-count check for high-resolution images.
- Pass `MAX_IMAGE_PIXELS` through both Docker Compose files; retain the 60-million-pixel default and the independent 50 MiB input-size limit.
- Keep automatic PC/PE orientation classification unchanged when the pixel-count guard is disabled.
- Document that actual image processing remains bounded by available memory and CPU; Sharp's separate memory-safety options remain enabled.

## 1.2.0 - Upload validation and periodic reconciliation

- Detect image types from file content instead of trusting the extension; preserve unsupported, invalid, empty, oversized, and failed inputs in UP with explicit status markers.
- Make `MAX_INPUT_BYTES` configurable in the Compose `.env` file; default to 50 MiB.
- Add periodic PC/PE reconciliation every 30 minutes by default, configurable with `RECONCILIATION_INTERVAL_MS`.
- Serialize reconciliation with uploads and schedule the next pass only after the previous pass completes, preventing overlapping scans.
- Optimize large-library scans by reusing indexed metadata and hashes for files whose size, modification time, and change time are unchanged.
- Add an eight-band pHash candidate index to reduce duplicate-comparison work for large libraries.
- Keep valid WebP inputs byte-for-byte; convert all other supported input formats to WebP.
- Add tests for content validation, size limits, error retention, WebP preservation, periodic reconciliation, non-overlap, and missing-ID reuse.

## 1.1.0 - Duplicate detection and category-specific IDs

- Added independent PC and PE image ID sequences; the same numeric ID may exist in both folders.
- Added automatic v1-to-v2 index migration without renaming existing image files or changing current IDs.
- Added SHA-256 matching against original and processed image hashes.
- Added local 64-bit DCT perceptual hashing for visually similar upload detection.
- Kept duplicate and similar uploads in UP with `DUPLICATE_OF` or `SIMILAR_TO` category-qualified filename markers.
- Ignored marked duplicate files during startup scans and live watching.
- Added category-qualified API identity headers and download filenames.
- Updated statistics, configuration examples, tests, and operations documentation.

## 1.0.0 - Initial clean implementation

- Replaced the database-backed design with a filesystem library and atomic JSON index.
- Added PC/PE folders and an UP hot-loading folder.
- Added startup reconciliation and missing-number reuse.
- Added WebP preservation and conversion for other supported formats.
- Added uncached random image API and User-Agent based automatic category selection.
- Added Docker packaging, GitHub Actions CI, and GHCR publishing workflow.
