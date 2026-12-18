# Operations Guide

## Add images

Copy an image into the host-mounted `data/images/UP/` directory. The service waits until the file size is stable, validates it, checks duplicates across both PC and PE, classifies it, and processes it. No restart is required.

## Duplicate detection and handling

Every accepted image is checked in this order:

1. SHA-256 exact matching compares the upload with every indexed image's `sourceSha256` and `outputSha256`. This is independent of filename.
2. If no exact match exists, a 64-bit DCT pHash is computed from normalized grayscale pixels and compared with stored image hashes using Hamming distance.
3. The default `DUPLICATE_PHASH_MAX_DISTANCE=5` marks matches at or below five differing bits as visually similar. Set it to `0` to disable pHash matching and keep exact SHA-256 detection.

Exact duplicates are renamed to `original__DUPLICATE_OF_PC_1001.ext`. Visual matches are renamed to `original__SIMILAR_TO_PE_1001.ext`. If the destination already exists, a numeric suffix is added. The original extension and file bytes are preserved.

Marked files stay in UP. They are not indexed, assigned an ID, converted, or deleted. Startup scans and the live watcher ignore marked names, preventing the renamed file from being processed again. Remove the marker from a filename to retry it manually.

pHash is a similarity heuristic, not semantic image recognition. Re-encoding and resizing are common matches; substantial crops, overlays, watermarks, complex rotation, and edits may not match. Similar matches should be reviewed before manual deletion.

## Category-specific numbering

PC and PE use independent sequences beginning at `FIRST_IMAGE_ID`. The smallest missing number is reused within the same category. For example, both `PC/1001.webp` and `PE/1001.webp` are valid.

The index identifies an image by the pair `type + id`. API responses expose `X-Image-Type` and `X-Image-Key`, and attachment names include the category.

## Classification

Default rule: `width / height >= PC_MIN_ASPECT_RATIO` means PC; otherwise PE. The default threshold is `1.0`, so landscape/square images go to PC and portrait images go to PE. This is a simple orientation heuristic, not semantic device recognition.

## WebP handling

- A valid WebP input is not re-encoded.
- Supported non-WebP inputs are decoded and converted to WebP.
- EXIF orientation is applied during conversion.
- A source in UP is removed only after the final file and index record have been committed.
- Invalid files remain in UP for inspection.

## Startup reconciliation and index migration

At each start:

1. Load `index.json`; legacy version 1 indexes are migrated in memory to version 2 and atomically rewritten during reconciliation.
2. Recover pending imports using category-qualified keys.
3. Scan `PC/` and `PE/` independently for numbered WebP files.
4. Adopt valid files found on disk but missing from the index, computing a pHash if needed.
5. Remove only the missing record matching the same category and ID.
6. Process unmarked files in UP, preferring the smallest missing ID in the classified category.
7. Continue watching UP.

Migration does not rename or move existing image files, and does not change their current numeric IDs. The next IDs are recalculated separately from files in each category.

## Large file copies

The watcher uses a file-size stability check (`WATCH_STABILITY_MS`) to avoid processing a file while it is still being copied. Increase it for slow network shares. If native filesystem notifications are unreliable on the mounted NAS folder, set `WATCH_BACKEND=polling` and adjust `WATCH_POLLING_INTERVAL`.

## Backup and restore

Stop the container before making a consistent backup. Copy the complete `data/` directory, including `index.json` and `images/`. Restore the directory, then start the container; startup reconciliation validates the files and migrates a v1 index if needed.

## Logs and invalid files

```bash
docker compose logs -f image-depot
```

Invalid, unsupported, empty, or oversized files remain in UP. Correct the source file or remove it manually after inspection.

## Single-instance requirement

Run one container per `DATA_DIR`. This version does not implement a distributed lock for multiple service replicas sharing the same volume.
