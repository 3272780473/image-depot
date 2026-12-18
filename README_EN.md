# ImageDepot

ImageDepot is a lightweight image resource management and processing system built around filesystem storage and an atomic JSON index. It supports automatic imports, classification, independent category numbering, WebP conversion, duplicate detection, integrity checks, missing-ID recovery, and hot loading.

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
    ├── PC/       # PC WebP files, e.g. 1001.webp
    └── PE/       # PE WebP files, e.g. 1001.webp
```

PC and PE have independent ID sequences. Both `PC/1001.webp` and `PE/1001.webp` may exist. An image's identity is the pair `type + id`, not the numeric ID alone.

## Duplicate detection

Every new upload is checked across both categories:

1. SHA-256 exact matching compares both the original-source hash and the stored WebP output hash.
2. If no exact match exists, a local 64-bit DCT perceptual hash (pHash) is compared using Hamming distance.
3. Non-duplicates are classified, assigned the next available ID in their own category, and converted/preserved as WebP.
4. Exact duplicates remain in UP with a name such as `original__DUPLICATE_OF_PC_1001.jpg`.
5. Visually similar candidates remain in UP with a name such as `original__SIMILAR_TO_PE_1001.png`.

Duplicate files are not deleted, indexed, converted, or assigned IDs. Marked files are ignored by startup processing and the UP watcher. Review them manually; remove the marker from the filename to retry an upload.

pHash is useful for common re-encoding, format-conversion, and resizing changes. It does not guarantee recognition after substantial cropping, overlays, watermarks, complex rotation, or other major edits. Similar matches are review candidates, not proof of pixel identity.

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
- Responses include `X-Image-ID`, `X-Image-Type`, `X-Image-Key`; download names are category-qualified, e.g. `PC-1001.webp`.

Other endpoints: `GET /healthz` and `GET /api/stats`. Stats expose `nextIds.PC` and `nextIds.PE`.

## Classification and processing

By default, landscape and square images are classified as PC; portrait images are classified as PE. Change `PC_MIN_ASPECT_RATIO` to customize the threshold. Existing WebP files are copied without re-encoding; other supported image formats are converted by Sharp.

On startup, v1 indexes are automatically migrated to v2 without renumbering or moving existing files. The service recovers pending imports, scans PC and PE using category-qualified keys, rebuilds pHash values for existing WebP files, removes records whose files are missing, processes unmarked UP files, and keeps watching UP.

Each category reuses its own smallest missing ID. The same numeric value can be used once in PC and once in PE.

Invalid or oversized files remain in UP and are reported in container logs.

## Configuration

`DUPLICATE_PHASH_MAX_DISTANCE` defaults to `5`. Set it to `0` to disable perceptual matching while retaining SHA-256 exact matching. Larger thresholds are more permissive and increase false-positive risk.

## Runtime dependencies

Third-party runtime dependencies:

- `sharp` for image inspection, pHash pixel extraction, and WebP conversion.
- `chokidar` for cross-platform UP directory watching and write-stability detection.

The pHash DCT and Hamming-distance calculation are implemented locally with Node.js built-ins. No external AI service is required.

See [README.md](README.md) for the complete Chinese configuration and deployment guide.
