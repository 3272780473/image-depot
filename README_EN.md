# ImageDepot

ImageDepot is a lightweight filesystem-backed image processing and delivery service. It uses an atomic JSON index and supports automatic ingestion, PC/PE classification, independent IDs, WebP conversion, three-stage duplicate detection, error quarantine, daily logs, configurable processing concurrency, and a random-image HTTP API.

- [中文文档](README.md)
- [API reference](docs/API.md)
- [Operations](docs/OPERATIONS.md)
- [Changelog](CHANGELOG.md)

## Storage layout

~~~text
data/
├── index.json
├── logs/
│   └── YYYY-MM-DD.log
└── images/
    ├── UP/       # New uploads and pending files only
    ├── PC/       # Indexed PC WebP files
    ├── PE/       # Indexed PE WebP files
    └── error/    # Duplicate, invalid, unsupported, oversized and failed files
~~~

PC and PE have independent ID sequences. Both PC/1001.webp and PE/1001.webp may exist. Files in error retain their original bytes, are not indexed, and are never automatically deleted.

## Image processing

Files copied into UP are watched recursively (default maximum depth 30), checked for stability, validated by actual content, hashed, deduplicated, classified, and converted to WebP. WebP input is preserved byte-for-byte. Other supported formats (JPEG, PNG, GIF, AVIF, TIFF) are converted.

A source file is removed from UP only after its WebP output and index record have been committed.

## Three-stage duplicate detection

1. SHA-256 detects byte-identical files.
2. A 64-bit DCT pHash screens visual candidates using Hamming distance (DUPLICATE_PHASH_MAX_DISTANCE, default 5; 0 disables pHash matching).
3. Same-dimension pHash candidates can undergo streamed RGB pixel comparison. It computes decoded-pixel SHA-256, MAE, RMSE, maximum channel difference, different-pixel percentage, and PSNR.

Decoded pixels are considered identical when their pixel hashes match. A re-encoded duplicate is also classified when both configured criteria are met: MAE at or below DUPLICATE_PIXEL_MAE_MAX (default 3) and PSNR at or above DUPLICATE_PIXEL_PSNR_MIN_DB (default 35 dB). Different-dimension images are not resized to force a pixel match. Candidates not meeting the pixel threshold remain similar-image cases.

Pixel data is streamed in bounded row chunks to reduce peak memory. The feature is not semantic AI and may miss heavily cropped, rotated, watermarked, or edited copies.

Both duplicates and similar candidates are moved into images/error/ and receive filename markers such as DUPLICATE_OF or SIMILAR_TO. Invalid, corrupt, unsupported, empty, oversized, or failed files are moved there with REJECTED_ markers. No file in error is automatically deleted.

## Concurrency and index safety

PROCESS_CONCURRENCY controls simultaneous image-processing workers, defaults to 2, and accepts values from 1 to 32. Verification, hashing and conversion can run in parallel. ID reservations, pending records, final index commits and reconciliation are synchronized to prevent ID collisions or index corruption. Higher concurrency increases CPU and memory use.

## Daily logs

Logs are written to one file per local calendar day: data/logs/YYYY-MM-DD.log. Each line contains an ISO timestamp, level, action, and structured context.

- LOG_LEVEL: info, debug, warn, trace, or off.
- LOG_RETENTION_DAYS: defaults to 30 calendar days; 0 disables automatic cleanup.

## Configuration

Use the grouped `.env.example` file as a starting point. In addition to the image and duplicate thresholds, the key settings are HOST, PORT, PROCESS_CONCURRENCY, LOG_LEVEL, and LOG_RETENTION_DAYS. DATA_DIR defaults to `./data` for portable mode; Docker mounts the host data directory at `/data` inside the container.

## Docker quick start

~~~bash
mkdir -p data/images/{UP,PC,PE,error} data/logs
cp .env.example .env
docker compose up -d --build
~~~

The GHCR image is ghcr.io/3272780473/image-depot. Pin a release tag or SHA digest for production use.

## Linux x86_64 portable runtime

The portable tarball contains a Linux x86_64 Node.js ELF runtime, ImageDepot JavaScript, Sharp native dependencies and a launcher. It does not require Node.js to be installed on the host. It is a portable runtime directory, not a single statically linked ImageDepot ELF binary, because Sharp includes native platform modules.

Build on Linux x86_64 with Node.js 24, npm and tar:

~~~bash
npm ci
npm run build:linux:x64
~~~

Extract the generated archive, copy .env.example to .env, configure it, then run ./image-depot. The bundle targets Linux x86_64 with glibc. Docker is built from the same runtime layout and production dependencies.

## API

~~~text
GET /api/random?type=PC
GET /api/random?type=PE
GET /api/random?type=auto
GET /api/stats
GET /healthz
~~~

The random endpoint returns WebP bytes with no-store cache headers. Responses include X-Image-ID, X-Image-Type, and X-Image-Key. Stats include image counts, next IDs, reconciliation state, and current processing worker/queue counters.

See docs/OPERATIONS.md for all environment variables, recursive UP behavior, log retention, and runtime operations.
