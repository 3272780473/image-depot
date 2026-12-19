# Operations Guide

## Storage layout

```text
data/
├── index.json
├── logs/
│   └── YYYY-MM-DD.log
└── images/
    ├── UP/       # New uploads and files waiting for processing
    ├── PC/       # Indexed PC WebP files
    ├── PE/       # Indexed PE WebP files
    └── error/    # Rejected, duplicate, similar and failed inputs
```

Only put new files in `images/UP/` or its subdirectories. Do not manually place files in `PC/` or `PE/` unless you understand the reconciliation rules. The `error/` directory is quarantine storage and is not watched by the importer.

## Upload processing

Copy files into `images/UP/`. The service waits for the file to become stable, verifies its actual content, checks duplicates, classifies it as PC or PE, assigns the smallest available ID in that category, and stores a WebP. A source file is removed from UP only after the output image and index record have both been committed.

Supported input formats are JPEG, PNG, WebP, GIF, AVIF, and TIFF. Valid WebP inputs are preserved byte-for-byte. Other supported formats are converted to WebP.

## Error quarantine

All files that cannot or should not be imported are moved into `images/error/`, preserving the original bytes. This includes:

- Exact SHA-256 duplicates.
- Re-encoded duplicates confirmed by pixel comparison.
- pHash-similar images that do not meet the pixel duplicate threshold.
- Non-image, corrupt, unsupported, empty, and oversized files.
- Conversion, output-write, or commit failures.
- Previously managed files with invalid names or duplicate IDs.

Filenames retain a reason marker such as `DUPLICATE_OF`, `SIMILAR_TO`, or `REJECTED_NOT_IMAGE`. Name collisions receive a numeric suffix. Files in error are not indexed, do not reserve IDs, are not watched, and are never automatically deleted. After review and repair, manually move an input back to UP and remove its status suffix before retrying.

During the first startup after upgrading from 1.3.0, files already in UP with a recognized duplicate/similar/rejected marker are migrated into `images/error/`. This is a move, not a content rewrite; their original bytes are retained.

The default `MAX_INPUT_BYTES=52428800` (50 MiB) is a per-file limit, not a total upload-batch limit. `MAX_IMAGE_PIXELS` defaults to `60000000`; set it to `0` to disable Sharp's pixel-count guard. This does not remove the per-file size limit or provide unlimited memory. Very large images and high concurrency can exhaust available RAM.

## Duplicate detection

Each upload is checked in this order:

1. SHA-256 compares original-source and indexed output hashes for byte-identical files.
2. A 64-bit DCT pHash screens visual candidates using Hamming distance. Default `DUPLICATE_PHASH_MAX_DISTANCE=5`; value `0` disables pHash matching.
3. When enabled, same-dimension pHash candidates are decoded into oriented sRGB RGB streams and compared in bounded row chunks. The comparison calculates decoded-pixel SHA-256, MAE, RMSE, maximum channel difference, different-pixel percentage, and PSNR.

A candidate is classified as a re-encoded duplicate when decoded pixels are identical, or when both configured thresholds are satisfied: `MAE <= DUPLICATE_PIXEL_MAE_MAX` and `PSNR >= DUPLICATE_PIXEL_PSNR_MIN_DB`. Defaults are MAE 3 and PSNR 35 dB. Candidates that do not meet the pixel threshold remain visual-similarity cases. Different dimensions are not resized to force a pixel match; they remain pHash similarity candidates only.

Pixel comparison reads bounded chunks of rows to avoid keeping both fully decoded source images in memory. `DUPLICATE_PIXEL_COMPARE_CHUNK_ROWS` controls chunk height; larger chunks consume more memory. This algorithm is not semantic AI and does not reliably detect heavily cropped, rotated, watermarked, or edited copies.

## UP recursion and cleanup

- `UP_RECURSION_DEPTH=30` scans and watches up to 30 nested directory levels; root files are always included. A value of `0` means root-level files only. Files deeper than the configured limit are left untouched.
- Empty UP subdirectories are removed in a bottom-up pass after a startup batch or after the configured live cleanup delay.
- Only directories verified empty at the time of `rmdir` are removed. Hidden files and symlinks are not followed or deleted.

`UP_DIRECTORY_CLEANUP_DELAY_MS` defaults to `10000` ms. Recreate the container or restart the portable process after changing environment variables.

## Concurrent processing

`PROCESS_CONCURRENCY` controls simultaneous image-processing workers. It accepts 1–32 and defaults to 2. File verification, hashing, pixel comparison, and conversion can run concurrently. ID reservation, pending records, manifest updates, and final commits are synchronized to prevent duplicate ID allocation and index corruption.

Higher concurrency may increase CPU and memory usage, especially when pixel comparison is enabled. Start at 2 on smaller NAS devices and increase only after measuring real workloads.

Periodic PC/PE reconciliation waits for active uploads to finish and temporarily pauses new work. It does not overlap an upload manifest mutation. The next fixed-delay timer is scheduled after reconciliation completes.

## Daily logs

Logs are written to `data/logs/YYYY-MM-DD.log`, one file per local calendar day. Entries contain an ISO timestamp, a level, an action message, and structured context.

`LOG_LEVEL` supports:

| Value | Recorded levels |
|---|---|
| `trace` | Trace, debug, info, warn, error |
| `debug` | Debug, info, warn, error |
| `info` | Info, warn, error (default) |
| `warn` | Warn and error |
| `off` | Disable file logging |

`LOG_RETENTION_DAYS=30` keeps the current day plus the previous 29 calendar days. Set it to `0` to disable automatic log deletion. Retention cleanup only removes daily `YYYY-MM-DD.log` files and does not touch other content under the logs directory.

## Reconciliation and statistics

At startup and every `RECONCILIATION_INTERVAL_MS` milliseconds (default 30 minutes), ImageDepot checks numbered WebP files in PC/PE against `index.json`. New valid files are adopted, missing images release their ID, and unchanged files reuse previously stored metadata and hashes.

Set `RECONCILIATION_INTERVAL_MS=0` to disable the periodic timer while retaining startup reconciliation. The API stats response includes image counts, next IDs, reconciliation status, and processing concurrency/active worker/queue counters.

## Docker

```bash
cp .env.example .env
mkdir -p data/images/{UP,PC,PE,error} data/logs
docker compose up -d --build
docker compose logs -f image-depot
```

The GHCR image is `ghcr.io/3272780473/image-depot`. Pin a release tag or SHA digest for a stable production deployment.

## Linux x86_64 portable runtime

The portable tarball includes a Linux x86_64 Node.js ELF runtime, JavaScript application files, Sharp native dependencies, and a launcher. It does not require a separately installed host Node.js runtime. It is a self-contained runtime directory rather than one statically linked ImageDepot ELF file, because Sharp includes native platform dependencies.

Build on Linux x86_64 with Node.js 24, npm, and tar:

```bash
npm ci
npm run build:linux:x64
```

Extract the generated `dist/image-depot-linux-x86_64-v*.tar.gz`, copy `.env.example` to `.env`, edit the settings, then run `./image-depot`. The bundle targets Linux x86_64 with glibc.

The Docker image is assembled from the same runtime and production dependencies used by the portable bundle.

## Backups and single-instance rule

Keep `index.json`, PC, PE, UP, error, and logs on persistent storage. Error files are retained until manually reviewed. Run only one ImageDepot process per `DATA_DIR`; shared writable volumes across multiple instances are not supported.
