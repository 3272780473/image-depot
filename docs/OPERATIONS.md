# Operations Guide

## Add images

Copy an image into the host-mounted `data/images/UP/` directory. The service waits until the file size is stable, validates it, classifies it, and processes it. No restart is required.

## Classification

Default rule: `width / height >= PC_MIN_ASPECT_RATIO` means PC; otherwise PE. The default threshold is `1.0`, so landscape/square images go to PC and portrait images go to PE. This is a simple orientation heuristic, not semantic device recognition.

## WebP handling

- A valid WebP input is not re-encoded.
- Supported non-WebP inputs are decoded and converted to WebP.
- EXIF orientation is applied during conversion.
- The source in UP is removed only after the final file and index record have been committed.
- Invalid files remain in UP for inspection.

## Startup reconciliation

At each start:

1. Load `index.json`.
2. Recover any pending single-file import described in the index.
3. Scan `PC/` and `PE/` for numbered WebP files.
4. Adopt valid files found on disk but missing from the index.
5. Remove index records whose files no longer exist.
6. Process all current files in UP, preferring the smallest missing image ID.
7. Continue watching UP for new files.

When no replacement input exists for a missing ID, the gap remains. The next upload will use the smallest missing ID.

## Large file copies

The watcher uses a file-size stability check (`WATCH_STABILITY_MS`) to avoid processing a file while it is still being copied. Increase it for slow network shares. If native filesystem notifications are unreliable on the mounted NAS folder, set `WATCH_BACKEND=polling` and adjust `WATCH_POLLING_INTERVAL`.

## Backup and restore

Stop the container before making a consistent backup. Copy the complete `data/` directory, including `index.json` and `images/`. Restore the directory, then start the container; startup reconciliation will validate and rebuild the index from the actual image folders.

## Logs and invalid files

```bash
docker compose logs -f image-depot
```

Invalid, unsupported, empty, or oversized files remain in UP. Correct the source file or remove it manually after inspection.

## Single-instance requirement

Run one container per `DATA_DIR`. This first version does not implement a distributed lock for multiple service replicas sharing the same volume.
