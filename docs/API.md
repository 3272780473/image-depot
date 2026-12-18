# API Reference

Base URL example: `http://localhost:3000`

## `GET /api/random`

Returns one random WebP image from the selected category.

### Query parameters

| Name | Required | Values | Description |
|---|---|---|---|
| `type` | No | `PC`, `PE`, `auto` | Category selector. Defaults to `auto`. |
| `t` | No | timestamp/string | Cache-busting URL variable. It does not affect random selection. |

`auto` chooses PE for mobile User-Agent strings (`Android`, `iPhone`, `iPad`, `Mobile`, etc.) and PC otherwise. Explicit `type` takes precedence. PC and PE are selected from separate directories and independent ID sequences.

### Success response

- Status: `200 OK`
- Content-Type: `image/webp`
- Headers: `Cache-Control: no-store, no-cache, max-age=0, must-revalidate`, `Pragma: no-cache`, `Expires: 0`, `Surrogate-Control: no-store`, `CDN-Cache-Control: no-store`
- Identity headers: `X-Image-ID`, `X-Image-Type`, `X-Image-Key`
- Download filename: category-qualified, for example `PC-1001.webp` or `PE-1001.webp`

The composite identity is `type:id`; numeric IDs may overlap between categories.

### Errors

| Status | Meaning |
|---|---|
| `400` | Invalid `type` value |
| `404` | No image is available in the requested category |
| `405` | HTTP method is not supported |

### Examples

```bash
curl -o random.webp 'http://localhost:3000/api/random?type=PC&t=1730000000000'
curl -o random.webp 'http://localhost:3000/api/random?type=auto&t='$(date +%s%3N)
```

## `GET /api/stats`

Returns the image counts and the next available ID for each category:

```json
{
  "total": 120,
  "PC": 80,
  "PE": 40,
  "pending": 0,
  "nextIds": {
    "PC": 1081,
    "PE": 1041
  },
  "reconciliation": {
    "intervalMs": 1800000,
    "lastCompletedAt": "2026-12-18T00:30:00.000Z",
    "lastDurationMs": 842,
    "completedRuns": 2
  },
  "updatedAt": "2026-12-18T00:30:00.000Z"
}
```

The PC and PE sequences are independent. There is no longer a single global `nextId`. The `reconciliation` object reports the configured interval, last completion time, last duration, and number of completed startup/periodic scans. Set `RECONCILIATION_INTERVAL_MS=0` to disable periodic scans; startup reconciliation still runs.

## `GET /healthz`

Returns HTTP 200 with `{"status":"ok"}` after startup reconciliation has completed; returns 503 while the library is initializing.
