# Changelog

## 1.1.0 - Duplicate detection and category-specific IDs

- Added independent PC and PE image ID sequences; the same numeric ID may exist in both folders.
- Added automatic v1-to-v2 index migration without renaming existing image files or IDs.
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
