# ImageDepot

ImageDepot is a lightweight image resource management and processing system built around filesystem storage and a JSON index. It supports automatic imports, classification, numbering, WebP conversion, duplicate detection, integrity checks, missing-ID recovery, and hot loading. An HTTP API provides random image delivery.

- [中文文档](README.md)
- [API reference](docs/API.md)
- [Operations](docs/OPERATIONS.md)
- [Changelog](CHANGELOG.md)

## Storage layout

```text
data/
├── index.json
└── images/
    ├── UP/       # incoming files; watched continuously
    ├── PC/       # normalized numbered WebP files
    └── PE/       # normalized numbered WebP files
```

IDs are globally unique across PC and PE and start at `1001`. Final files are named `{id}.webp`.

## Docker quick start

```bash
mkdir -p data/images/{UP,PC,PE}
docker compose up -d --build
```

Copy supported images into `data/images/UP/`. The service watches this folder and processes stable files automatically.

## Random image delivery API

```text
GET /api/random?type=PC&t=1730000000000
GET /api/random?type=PE&t=1730000000000
GET /api/random?type=auto&t=1730000000000
```

- `PC` and `PE` explicitly select a category.
- `auto` (also the default) selects PE for mobile User-Agent strings and PC otherwise.
- `t` is an optional cache-busting timestamp. It is ignored by the image selector.
- The endpoint returns raw `image/webp` bytes and sends `no-store` cache headers.

Other endpoints: `GET /healthz` and `GET /api/stats`.

## Classification and processing

By default, landscape and square images are classified as PC; portrait images are classified as PE. Change `PC_MIN_ASPECT_RATIO` to customize the threshold. Existing WebP files are copied without re-encoding; other supported image formats are converted by Sharp.

On startup, the service recovers pending import metadata, scans PC and PE, rebuilds the index from valid numbered WebP files, removes records whose files are missing, processes UP, and then keeps watching UP. The smallest missing ID is reused before allocating a new ID.

Invalid or oversized files remain in UP and are reported in container logs.

## Runtime dependencies

Only two third-party runtime dependencies are used:

- `sharp` for image inspection and WebP conversion.
- `chokidar` for cross-platform UP directory watching and write-stability detection.

The HTTP server uses Node.js built-in modules. The Docker runtime stage copies only app source and production dependencies; docs, tests, Git metadata, and image data are not included in the image.

See [README.md](README.md) for the complete Chinese configuration and deployment guide.
