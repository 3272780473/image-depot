# ImageDepot

ImageDepot is a lightweight image resource management and processing system built around filesystem storage and an atomic JSON index. It supports automatic imports, independent PC/PE numbering, WebP conversion, duplicate detection, rejected-file markers, periodic integrity reconciliation, missing-ID recovery, and hot loading.

- [中文文档](README.md)
- [API reference](docs/API.md)
- [Operations](docs/OPERATIONS.md)
- [Changelog](CHANGELOG.md)

## Storage layout

```text
data/
├── index.json
└── images/
    ├── UP/       # incoming files, duplicates, and rejected files
    ├── PC/       # PC WebP files, e.g. 1001.webp
    └── PE/       # PE WebP files, e.g. 1001.webp
```

PC and PE have independent ID sequences. Both `PC/1001.webp` and `PE/1001.webp` may exist. An image's identity is the pair `type + id`.

## Upload validation and rejected-file markers

The service identifies uploads by file content, not only by filename extension. A supported image with a wrong extension can still be processed. Files that cannot be accepted remain in UP and are renamed with an explicit marker:

| Condition | Marker |
|---|---|
| Not an image or corrupt content | `REJECTED_NOT_IMAGE` |
| Recognized but unsupported image format | `REJECTED_UNSUPPORTED_FORMAT` |
| Larger than `MAX_INPUT_BYTES` | `REJECTED_TOO_LARGE` |
| Empty file | `REJECTED_EMPTY` |
| Output processing error | `REJECTED_PROCESSING_ERROR` |

Marked files are skipped by the startup importer and live watcher, so one bad file cannot repeatedly fail the queue or reserve an image ID. After fixing a file, remove its `__REJECTED_...` filename marker and re-upload it to retry.

The default maximum input size is 50 MiB. Configure it with `MAX_INPUT_BYTES` in the `.env` file.

`UP_RECURSION_DEPTH` defaults to `30` and controls how many nested directory levels below `UP/` are scanned and watched (`0` means root files only). Valid images are imported normally. Invalid/rejected and duplicate files are moved to the `UP/` root with status markers while preserving their bytes. After a startup batch or a debounced live batch, ImageDepot performs one global bottom-up pass and removes only directories that are confirmed empty. Non-empty and over-depth folders are preserved.

`MAX_IMAGE_PIXELS` defaults to `60000000`. Set it to `0` to disable Sharp's pixel-count guard for very high-resolution images. This does not remove the `MAX_INPUT_BYTES` limit or enable Sharp's separate `unlimited` memory-safety option; actual processing remains constrained by available RAM and CPU.

## Duplicate detection

Every valid new image is checked across PC and PE:

1. SHA-256 exact matching compares both original-source and stored WebP hashes.
2. If no exact match exists, a local 64-bit DCT perceptual hash (pHash) is compared using Hamming distance.
3. Exact duplicates remain in UP with a name such as `original__DUPLICATE_OF_PC_1001.jpg`.
4. Visually similar candidates remain in UP with a name such as `original__SIMILAR_TO_PE_1001.png`.

Duplicate files are not deleted, indexed, converted, or assigned IDs. Marked files are ignored by startup processing and the UP watcher.

## Independent category IDs

PC and PE each start at `FIRST_IMAGE_ID`, and each category reuses its own smallest missing number. The same numeric value can be present in both folders.

## WebP output

A valid WebP input is copied byte-for-byte without re-encoding. Other supported formats (`jpeg`, `png`, `gif`, `avif`, `tiff`) are converted to WebP by Sharp. All indexed image files therefore use the `.webp` extension and format.

## Periodic reconciliation and large libraries

The service scans PC and PE once at startup, then every 30 minutes by default:

- New numbered WebP files are adopted into the index.
- Missing files are removed from the index, releasing their category-specific ID.
- The next upload in that category can reuse the smallest gap.
- The scan is serialized with uploads. The next interval starts only after the previous scan finishes, so scans never overlap.
- Unchanged records are retained using file size, modification time, and change time. Previously computed hashes and dimensions are reused instead of decoding every image on each pass.

There is no hard-coded total-image limit. Around 50,000 images is the planned operating scale, but actual full-scan time depends on the filesystem and storage IOPS; it has not been benchmarked on every NAS model. Set `RECONCILIATION_INTERVAL_MS=0` to disable periodic scans while retaining the startup scan.

## Docker quick start

```bash
mkdir -p data/images/{UP,PC,PE}
cp .env.example .env
docker compose up -d --build
```

## Random image delivery API

```text
GET /api/random?type=PC&t=1730000000000
GET /api/random?type=PE&t=1730000000000
GET /api/random?type=auto&t=1730000000000
```

- `PC` and `PE` explicitly select a category.
- `auto` (also the default) selects PE for mobile User-Agent strings and PC otherwise.
- `t` is an optional cache-busting timestamp.
- Responses include `X-Image-ID`, `X-Image-Type`, and `X-Image-Key`.
- The endpoint returns raw `image/webp` bytes and sends `no-store` cache headers.

Other endpoints: `GET /healthz` and `GET /api/stats`. Stats include the reconciliation interval and most recent scan duration.

## Runtime dependencies

- `sharp` for image inspection, pixel decoding, pHash extraction, and WebP conversion.
- `chokidar` for cross-platform UP directory watching and write-stability detection.

See [README.md](README.md) for the complete Chinese configuration and deployment guide.
