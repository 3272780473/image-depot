# ImageDepot

ImageDepot 是一个轻量的图片资源管理与自动处理系统。它以文件系统和原子更新的 JSON 索引为核心，支持图片自动导入、PC/PE 分类、独立编号、WebP 转换、三级重复检测、错误隔离、分级日志、并发处理和随机图片 HTTP API。

[English README](README_EN.md) · [API 文档](docs/API.md) · [部署与维护](docs/OPERATIONS.md) · [更新日志](CHANGELOG.md)

## 主要特性

- 不依赖 MySQL、SQLite 或 Redis；图片文件由目录管理，索引存储在 `index.json`。
- UP 支持递归扫描和热监听，默认最大 30 层目录。
- 图片按方向分为 PC 和 PE，两类编号独立，使用各自最小缺号。
- SHA-256、64 位 DCT pHash、像素级 RGB 三层去重。
- 无效、损坏、不支持、超限、重复、相似和转换失败文件统一隔离到 `images/error/`；UP 只保留新上传和待处理文件。
- 按天生成独立日志文件，支持日志级别与保留天数。
- 可配置并发处理数量，默认同时处理 2 张图片。
- 支持 Linux x86_64 便携运行包，也提供基于同一运行程序构建的 Docker 镜像。

## 数据目录

```text
data/
├── index.json
├── logs/
│   └── YYYY-MM-DD.log
└── images/
    ├── UP/       # 新上传及等待处理的文件
    ├── PC/       # 已入库的横图/方图 WebP
    ├── PE/       # 已入库的竖图 WebP
    └── error/    # 重复、相似、无效、超限、转换失败等文件
```

PC 和 PE 使用独立编号，因此 `PC/1001.webp` 和 `PE/1001.webp` 可以同时存在。错误文件会保留原始字节并追加状态标记，不会自动删除，也不会进入图库索引。

## 图片处理流程

1. 文件进入 `images/UP/` 后，等待文件大小稳定。
2. 验证实际图片内容、格式、文件大小和可解码性；不信任文件扩展名。
3. 计算输入文件 SHA-256 和 64 位 DCT pHash。
4. 先按 SHA-256 检查完全相同的文件。
5. 未命中时按 pHash 汉明距离筛选候选；候选同尺寸时，进一步使用分块 RGB 解码像素比较，计算像素 SHA-256、MAE、RMSE、最大通道差异、不同像素比例和 PSNR。
6. 精确重复或达到重新编码重复阈值的文件移入 `images/error/` 并标记 `DUPLICATE_OF`；未达到像素重复阈值但 pHash 相似的文件标记 `SIMILAR_TO`。原图均保留，不会自动删除。
7. 其余有效图片按方向分类，分配本分类最小缺号，并统一转成 WebP。有效 WebP 输入按原始字节保存。
8. 输出文件和索引成功提交后，才从 UP 删除源文件。

### 重复检测

| 层级 | 方法 | 说明 |
|---|---|---|
| 1 | SHA-256 | 文件字节完全相同时直接识别 |
| 2 | pHash | 64 位 DCT 感知哈希，按汉明距离筛选视觉近似候选 |
| 3 | RGB 像素比较 | 同尺寸候选按分块方式解码比较，识别不同 WebP 编码/压缩版本 |

像素级比较默认阈值为 MAE ≤ 3 且 PSNR ≥ 35 dB；像素完全一致时直接视为重复。尺寸不同或未达到阈值的候选不会被判定为重新编码重复，而是保留为相似候选。阈值可通过 `.env` 调整。它不是 AI 语义识别；明显裁剪、复杂旋转或内容编辑可能漏检。任何重复候选都只移动到 error，不会自动删除。

像素比较使用有界行块读取，不同时把两张完整解码图像载入内存。较高的处理并发仍会提高总内存占用，请按 NAS 资源调整。

## 错误隔离

以下文件移入 `data/images/error/`，原始文件内容保留：

| 标记 | 原因 |
|---|---|
| `DUPLICATE_OF` | SHA-256 或像素级判定为重复 |
| `SIMILAR_TO` | pHash 命中但未达到像素重复阈值 |
| `REJECTED_NOT_IMAGE` | 非图片、图片损坏或无法解码 |
| `REJECTED_UNSUPPORTED_FORMAT` | 格式可识别但不支持 |
| `REJECTED_TOO_LARGE` | 超过单文件大小限制 |
| `REJECTED_EMPTY` | 空文件 |
| `REJECTED_PROCESSING_ERROR` | 转换、写出或提交过程失败 |

升级到 1.4.0 时，启动扫描会把 1.3.0 留在 UP 根目录中、带有旧状态标记的文件迁移到 error。error 不会被 UP watcher 监听；修复后请手动取出文件、移除标记，再重新放入 UP。

## 并发与索引安全

`PROCESS_CONCURRENCY` 控制同时处理的图片数量，范围 1–32，默认 2。文件读取、哈希和图像转换可以并行执行；编号预留、pending 记录、索引提交和定期目录校验由互斥队列保护，避免并发任务分配相同编号或覆盖索引。定期校验会等待当前上传任务完成后再执行。

## 日志

日志存放在 `data/logs/YYYY-MM-DD.log`，每个自然日单独一个文件。每行包括 ISO 时间戳、级别、动作和结构化详情。

- `LOG_LEVEL=trace`：记录最详细的请求和处理活动。
- `LOG_LEVEL=debug`：记录调试、普通信息、警告和错误。
- `LOG_LEVEL=info`：默认级别。
- `LOG_LEVEL=warn`：只记录警告和错误。
- `LOG_LEVEL=off`：关闭文件日志。
- `LOG_RETENTION_DAYS=30`：保留最近 30 天的日志；设为 0 表示关闭自动清理。

日志不会按天合并，清理只针对符合 `YYYY-MM-DD.log` 格式的日志文件，不会删除其他文件。

## 配置

复制 `.env.example` 为 `.env`。每个主配置项目前都有分组注释，子项使用行尾注释。常用配置：

| 变量 | 默认值 | 说明 |
|---|---:|---|
| `HOST` | `0.0.0.0` | HTTP 监听地址 |
| `PORT` | `3000` | HTTP 监听端口 |
| `DATA_DIR` | `./data` | 数据根目录 |
| `FIRST_IMAGE_ID` | `1001` | PC、PE 各自的起始编号 |
| `WEBP_QUALITY` | `85` | 非 WebP 输入转换质量 |
| `MAX_INPUT_BYTES` | `52428800` | 单张输入最大 50 MiB |
| `MAX_IMAGE_PIXELS` | `60000000` | Sharp 像素数限制，0 关闭该项限制 |
| `PROCESS_CONCURRENCY` | `2` | 同时处理图片数，范围 1–32 |
| `UP_RECURSION_DEPTH` | `30` | UP 最大子目录层数；0 仅根目录 |
| `UP_DIRECTORY_CLEANUP_DELAY_MS` | `10000` | 嵌套文件处理完成后清理空目录的等待时间 |
| `DUPLICATE_PHASH_MAX_DISTANCE` | `5` | pHash 汉明距离阈值；0 关闭 pHash |
| `DUPLICATE_PIXEL_COMPARE` | `true` | 是否对 pHash 候选进行像素比较 |
| `DUPLICATE_PIXEL_MAE_MAX` | `3` | 重新编码重复图最大 MAE |
| `DUPLICATE_PIXEL_PSNR_MIN_DB` | `35` | 重新编码重复图最低 PSNR |
| `DUPLICATE_PIXEL_COMPARE_CHUNK_ROWS` | `128` | 每次像素比较读取的行数 |
| `LOG_LEVEL` | `info` | `info/debug/warn/trace/off` |
| `LOG_RETENTION_DAYS` | `30` | 日志保留天数；0 不自动删除 |
| `RECONCILIATION_INTERVAL_MS` | `1800000` | PC/PE 完整性校验间隔；0 关闭定时校验 |
| `WATCH_BACKEND` | `auto` | 文件监控后端；可设为 `polling` |
| `WATCH_POLLING_INTERVAL` | `500` | polling 扫描间隔 |
| `WATCH_STABILITY_MS` | `1500` | 文件写入稳定等待时间 |
| `CORS_ORIGIN` | `*` | CORS 允许来源 |

设置 `MAX_IMAGE_PIXELS=0` 只关闭 Sharp 的像素数量限制，并不代表内存和 CPU 无限；保留 `MAX_INPUT_BYTES` 文件大小限制，并根据图片尺寸调整并发数。

## Docker 部署

```bash
git clone https://github.com/3272780473/image-depot.git
cd image-depot
mkdir -p data/images/{UP,PC,PE,error} data/logs
cp .env.example .env
docker compose up -d --build
```

查看日志：

```bash
docker compose logs -f image-depot
```

GHCR 镜像：`ghcr.io/3272780473/image-depot`。正式环境建议固定使用发布版本或 SHA tag，而不是依赖可变的 `latest`。

## Linux x86_64 便携运行包

该发行包包含 x86_64 Linux Node.js ELF 运行时、ImageDepot JavaScript、Sharp 原生依赖和启动脚本。宿主机无需单独安装 Node.js。它是可直接运行的便携运行目录，不是将 Sharp 原生依赖静态链接进单一 ImageDepot ELF 文件。

从源码构建（需要 Linux x86_64、Node.js 24、npm、tar）：

```bash
npm ci
npm run build:linux:x64
```

生成文件：

```text
dist/image-depot-linux-x86_64-v1.4.0.tar.gz
```

解压后复制 `.env.example` 为 `.env`，调整 `DATA_DIR`，然后运行：

```bash
tar -xzf image-depot-linux-x86_64-v1.4.0.tar.gz
cd image-depot-linux-x86_64
cp .env.example .env
./image-depot
```

运行包目标为 Linux x86_64 / glibc。Docker 镜像与便携运行包使用相同 Node.js 和生产依赖布局。

## HTTP API

- `GET /api/random?type=PC`
- `GET /api/random?type=PE`
- `GET /api/random?type=auto`
- `GET /api/stats`
- `GET /healthz`

随机图片 API 返回 WebP 原始字节，并使用 no-store 响应头。响应包含 `X-Image-ID`、`X-Image-Type` 和 `X-Image-Key`。详情见 [API 文档](docs/API.md)。

## 注意事项

- `index.json` 和图片目录必须位于持久化存储。
- 同一个 `DATA_DIR` 只允许一个 ImageDepot 实例写入；不支持多个副本共享同一数据目录。
- 无效和重复文件会长期保留在 error，用户确认后再手动清理。
- 高像素图片与较高并发会增加内存峰值，建议先从默认并发 2 开始，根据 NAS 实测调整。
