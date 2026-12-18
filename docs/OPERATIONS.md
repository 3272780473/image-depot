# Operations Guide

## Add images

Copy files into the host-mounted `data/images/UP/` directory or any subdirectory below it. The service recursively watches up to `UP_RECURSION_DEPTH` nested levels (default `30`), waits until each file is stable, identifies its actual content, checks duplicates across PC and PE, classifies valid images, and processes them. No restart is required.

## Upload validation and rejected files

The service validates content using Sharp rather than trusting the filename extension. Supported input formats are JPEG, PNG, WebP, GIF, AVIF, and TIFF. A valid supported image can be processed even when its extension is incorrect.

Non-image, corrupt, unsupported, empty, oversized, or failed inputs remain in UP and receive one of these filename markers:

| Marker | Meaning |
|---|---|
| `REJECTED_NOT_IMAGE` | Not an image or the image data cannot be decoded |
| `REJECTED_UNSUPPORTED_FORMAT` | Recognized image format is not supported |
| `REJECTED_TOO_LARGE` | Input exceeds `MAX_INPUT_BYTES` |
| `REJECTED_EMPTY` | Zero-byte file |
| `REJECTED_PROCESSING_ERROR` | Output processing failed after validation |

Marked files are ignored during startup processing and live watching. This prevents a single bad file from repeatedly failing the queue or reserving an ID. After correcting the file, remove the `__REJECTED_...` portion of its name and re-upload it to retry. Rejected files found in nested folders are moved to the `UP/` root with their original bytes preserved; files are never automatically deleted.

Default `MAX_INPUT_BYTES=52428800` (50 MiB). Change the variable in `.env`; the Compose files pass it into the container. Recreate the container for a changed environment value to take effect. This is an input file size limit, separate from `MAX_IMAGE_PIXELS`.

`MAX_IMAGE_PIXELS` defaults to `60000000`. Set `MAX_IMAGE_PIXELS=0` in `.env` to disable Sharp's pixel-count check when importing very high-resolution images. The Compose files pass this variable through. This does not disable file-size validation, corrupt-image checks, or Sharp's separate memory-safety features. Disabling the pixel-count check does not create unlimited RAM: very large images can still fail or exhaust the container's available memory. Keep `MAX_INPUT_BYTES` as a separate upload-size guard.

## Recursive UP folders and cleanup

- `UP_RECURSION_DEPTH=30` scans and watches up to 30 nested directory levels below `UP/`; root-level files are always included. A value of `0` means root-level files only. Files deeper than the configured limit are left untouched.
- Valid images are imported and their source files are removed only after the output and index record have been committed.
- Invalid/rejected files and exact or visually similar duplicates are moved to the `UP/` root and receive status markers. Their original bytes are preserved. Name collisions receive a `__2`, `__3`, ... suffix.
- After the complete startup import batch, ImageDepot collects the UP directory tree and then performs one bottom-up emptiness check. During live operation, it waits `UP_DIRECTORY_CLEANUP_DELAY_MS` (default `10000` ms) after the last nested-file event before running the same global cleanup pass.
- Only directories that are still empty at the time of `rmdir` are removed. Directories containing any file (including hidden files), symlinks, or uploads that arrive during cleanup are retained. No recursive force-delete operation is used.

`UP_RECURSION_DEPTH` and `UP_DIRECTORY_CLEANUP_DELAY_MS` are passed through both Compose files. Recreate the container after changing either value.

## Duplicate detection and handling

Every valid image is checked in this order:

1. SHA-256 exact matching compares the upload with every indexed image's `sourceSha256` and `outputSha256`.
2. If no exact match exists, a 64-bit DCT pHash is compared with stored hashes using Hamming distance.
3. The default `DUPLICATE_PHASH_MAX_DISTANCE=5` marks matches at or below five differing bits as visually similar. Set it to `0` to disable pHash matching while keeping exact SHA-256 detection.

Exact duplicates are renamed to `original__DUPLICATE_OF_PC_1001.ext`. Visual matches are renamed to `original__SIMILAR_TO_PE_1001.ext`. If the destination already exists, a numeric suffix is added. The original extension and file bytes are preserved.

Marked files stay in UP. They are not indexed, assigned an ID, converted, or deleted. Startup scans and the live watcher ignore marked names.

## Category-specific numbering

PC and PE use independent sequences beginning at `FIRST_IMAGE_ID`. The smallest missing number is reused within the same category. For example, both `PC/1001.webp` and `PE/1001.webp` are valid.

The index identifies an image by the pair `type + id`. API responses expose `X-Image-Type` and `X-Image-Key`, and attachment names include the category.

## Classification and WebP handling

Default rule: `width / height >= PC_MIN_ASPECT_RATIO` means PC; otherwise PE. The default threshold is `1.0`, so landscape/square images go to PC and portrait images go to PE.

- A valid WebP input is copied byte-for-byte without re-encoding.
- Other supported image formats are decoded and converted to WebP.
- EXIF orientation is applied during conversion.
- A source in UP is removed only after the final file and index record have been committed.
- Invalid/unsupported files remain in UP with an explicit rejected marker.

## Startup reconciliation and periodic scans

At startup, the service loads the index, recovers pending imports, scans PC and PE, adopts valid numbered WebP files missing from the index, removes records whose files are missing, and then processes UP.

While running, it repeats the PC/PE scan every `RECONCILIATION_INTERVAL_MS` milliseconds. The default is 30 minutes (`1800000`). Set it to `0` to disable periodic scans while keeping startup reconciliation.

The timer is fixed-delay: the next 30-minute countdown begins only after the previous reconciliation finishes. The scan is appended to the same serialized queue used by UP imports, so two scans cannot overlap and file imports cannot mutate the manifest halfway through a scan. If a scan takes longer than the configured interval, the next scan waits until that scan completes and then waits one full interval.

For large libraries, the scan still enumerates and stats each numbered file, so its duration grows with file count and storage IOPS. When file size, modification time, and change time are unchanged, the previous width, height, SHA-256, and pHash are reused; Sharp does not decode the unchanged image again. The first scan after upgrading from 1.1.0 also reuses existing hashes and pHashes, then records file change time for subsequent incremental checks.

There is no fixed total-image cap in the application. Around 50,000 files is the planned scale, but scan time must be measured on the actual NAS/filesystem; no universal duration is guaranteed. The stats endpoint reports the reconciliation interval, last completion time, duration, and completed-run count.

## Large file copies

The watcher uses a file-size stability check (`WATCH_STABILITY_MS`) to avoid processing a file while it is still being copied. Increase it for slow network shares. If native filesystem notifications are unreliable on the mounted NAS folder, set `WATCH_BACKEND=polling` and adjust `WATCH_POLLING_INTERVAL`.

## Backup and restore

Stop the container before making a consistent backup. Copy the complete `data/` directory, including `index.json` and `images/`. Restore the directory, then start the container; startup reconciliation validates files and migrates a v1 index if needed.

## Logs and monitoring

```bash
docker compose logs -f image-depot
curl -fsS http://127.0.0.1:3000/api/stats
```

Invalid, unsupported, empty, oversized, and processing-error files remain in UP with a marker for manual review.

## Single-instance requirement

Run one container per `DATA_DIR`. This version does not implement a distributed lock for multiple service replicas sharing the same volume.
