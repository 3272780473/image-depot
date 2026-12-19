# API Reference

Base URL example: http://localhost:3000

## GET /api/random

Returns one random WebP image from the selected category.

| Query parameter | Required | Values | Description |
|---|---|---|---|
| type | No | PC, PE, auto | Category selector; defaults to auto |
| t | No | timestamp/string | Optional cache-busting variable |

auto chooses PE for mobile User-Agent strings and PC otherwise. Explicit type takes precedence. The response returns image/webp bytes and no-store cache headers.

Identity headers:

| Header | Meaning |
|---|---|
| X-Image-ID | Current compactable numeric ID |
| X-Image-Type | PC or PE |
| X-Image-Key | Current category-qualified ID, such as PC:1200 |
| X-Image-UID | Permanent UUID; remains stable when compaction changes the numeric ID |

Clients that must keep a durable reference to an image should store X-Image-UID, not only X-Image-ID or X-Image-Key.

If a selected file is confirmed missing (ENOENT), the service schedules the category integrity repair and retries selection. Permission and generic I/O errors do not cause the index row to be removed.

## GET /api/stats

Returns image counts, next category IDs, reconciliation status and processing concurrency.

Example:

~~~json
{
  "total": 3097,
  "PC": 1331,
  "PE": 1766,
  "pending": 0,
  "processing": {
    "concurrency": 2,
    "activeWorkers": 0,
    "queuedFiles": 0
  },
  "nextIds": {
    "PC": 2332,
    "PE": 2767
  },
  "reconciliation": {
    "intervalMs": 600000,
    "lastCompletedAt": "2026-12-19T00:00:00.000Z",
    "lastDurationMs": 401,
    "completedRuns": 2
  },
  "updatedAt": "2026-12-19T00:00:00.000Z"
}
~~~

The processing object exposes configured PROCESS_CONCURRENCY, active workers and queued files.

## GET /healthz

Returns HTTP 200 with {"status":"ok"} after MySQL is connected and startup recovery/reconciliation completes. Returns HTTP 503 while the service is initializing.

## HTTP methods

Only GET, HEAD and OPTIONS are supported. Other methods return 405.
