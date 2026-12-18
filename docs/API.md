# API Reference

Base URL example: `http://localhost:3000`

## `GET /api/random`

Returns one random WebP image as the response body.

### Query parameters

| Name | Required | Values | Description |
|---|---|---|---|
| `type` | No | `PC`, `PE`, `auto` | Category selector. Defaults to `auto`. |
| `t` | No | timestamp/string | Cache-busting URL variable. It does not affect random selection. |

`auto` chooses PE for mobile User-Agent strings (`Android`, `iPhone`, `iPad`, `Mobile`, etc.) and PC otherwise. Explicit `type` takes precedence.

### Success response

- Status: `200 OK`
- Content-Type: `image/webp`
- Headers: `Cache-Control: no-store, no-cache, max-age=0, must-revalidate`, `Pragma: no-cache`, `Expires: 0`, `Surrogate-Control: no-store`, `CDN-Cache-Control: no-store`
- Additional headers: `X-Image-ID`, `X-Image-Type`

### Errors

| Status | Meaning |
|---|---|
| `400` | Invalid `type` value |
| `404` | No image is available in the requested category |
| `405` | HTTP method is not supported |

### Examples

```bash
curl -o random.webp 'http://localhost:3000/api/random?type=PC&t=1730000000000'
curl -o random.webp 'http://localhost:3000/api/random?type=auto&t='"$(date +%s%3N)"
```

## `GET /api/stats`

Returns counts and the next number as JSON:

```json
{
  "total": 120,
  "PC": 80,
  "PE": 40,
  "pending": 0,
  "nextId": 1121,
  "updatedAt": "2026-12-18T00:00:00.000Z"
}
```

## `GET /healthz`

Returns HTTP 200 with `{"status":"ok"}` after startup reconciliation has completed; returns 503 while the library is initializing.
