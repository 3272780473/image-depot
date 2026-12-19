# API Reference

Base URL example: http://localhost:3000

## GET /api/random

Returns one random WebP image from the selected category.

| Query parameter | Required | Values | Description |
|---|---|---|---|
| type | No | PC, PE, auto | Category selector; defaults to auto |
| t | No | timestamp/string | Optional cache-busting variable |

auto chooses PE for mobile User-Agent strings and PC otherwise. Explicit type takes precedence. The response returns image/webp bytes and no-store cache headers. Identity headers are X-Image-ID, X-Image-Type, and X-Image-Key.

## GET /api/stats

Returns image counts, next category IDs, reconciliation status, and processing concurrency.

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
    "intervalMs": 1800000,
    "lastCompletedAt": "2026-12-19T00:00:00.000Z",
    "lastDurationMs": 401,
    "completedRuns": 2
  },
  "updatedAt": "2026-12-19T00:00:00.000Z"
}
~~~

The processing object exposes the configured PROCESS_CONCURRENCY value, the number of active workers, and the number of queued files.

## GET /healthz

Returns HTTP 200 with {"status":"ok"} after startup reconciliation completes, and HTTP 503 while the library is initializing.

## HTTP methods

Only GET, HEAD, and OPTIONS are supported. Other methods return 405.
