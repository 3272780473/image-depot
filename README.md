# ImageDepot

ImageDepot 是一个轻量的图片资源管理与自动处理系统。它以文件目录和 `index.json` 为核心，支持图片自动导入、分类、独立编号、WebP 转换、重复识别、错误文件标记、定期完整性扫描、缺号修复和热加载，并通过 HTTP API 提供随机图片服务。

[English README](README_EN.md) · [API 文档](docs/API.md) · [部署与维护](docs/OPERATIONS.md) · [更新日志](CHANGELOG.md)

## 设计目标

- **不使用 MySQL/SQLite/Redis**：只用文件系统和一个原子更新的 JSON 索引。
- **不提供管理后台、不包含爬虫**：通过目录管理图片。
- **热加载**：递归监听 `UP/`，新图片稳定写入后自动处理；默认扫描根目录及最多 30 层子目录。
- **启动修复和定期扫描**：启动时以及默认每 30 分钟扫描 PC/PE，核对磁盘文件和 `index.json`；发现新增文件会补登记，发现文件缺失会移除对应索引并释放编号。
- **扫描不重叠**：定期扫描前等待当前上传任务完成并短暂停止新任务入队；扫描期间不会与文件转换、编号预留或索引更新并发。
- **大图库优化**：未变化的图片只进行目录枚举和文件 stat 检查，复用索引中的哈希、pHash 和尺寸信息，避免每轮重新解码 5 万张图片。
- **分类独立编号**：PC、PE 分别从 `FIRST_IMAGE_ID` 开始编号，各自复用本分类最小缺号；两个分类允许出现相同数字。
- **三级重复检测**：SHA-256 精确哈希、64 位 DCT pHash 候选筛选、同尺寸图片分块 RGB 像素比较；识别重新编码/压缩的近重复图。
- **错误文件隔离**：空文件、非图片、损坏/不支持格式、超限、转换失败、完全重复和视觉相似文件统一移入 `images/error/` 并保留原始字节；UP 只用于待处理上传。
- **递归目录整理**：支持配置 UP 最大递归层数；成功图片完成入库后从 UP 移除，异常和重复文件移至 `images/error/`；整批完成后统一自底向上检查并删除仍为空的目录。
- **WebP**：输入本身为有效 WebP 时按原始字节复制，不重新编码；其他受支持图片格式统一转换为 WebP。
- **不缓存**：API 响应使用 `no-store` 等响应头；请求 URL 可带 `t=时间戳`，便于绕过不按响应头执行缓存策略的中间层。
- **x86_64 便携运行包与 Docker**：提供 Linux x86_64 便携运行包（内含 Node.js ELF 运行时和 Sharp 原生依赖，宿主机无需安装 Node.js）；Docker 使用同一运行包构建。

## 目录结构

```text
data/
├── index.json
└── images/
    ├── UP/       # 仅存放新上传与等待处理的图片；运行时持续监听
    ├── error/    # 重复、无效、超限、转换失败等隔离文件
    ├── PC/       # PC WebP，例如 1001.webp、1002.webp
    └── PE/       # PE WebP，例如 1001.webp、1002.webp
logs/
└── YYYY-MM-DD.log # 按天分割的运行日志
```

PC 和 PE 使用独立编号。以下文件可以同时存在：

```text
PC/1001.webp
PE/1001.webp
```

图片完整身份由 `type + id` 组成，例如 `PC:1001` 和 `PE:1001`，而不是单独的数字。

## 重复图片处理

新图片进入 `UP/` 后，系统依次执行：

1. SHA-256 精确比较：同时比较已登记图片的原始文件哈希和输出 WebP 哈希。
2. pHash 视觉相似比较：在精确哈希不匹配时，比较 64 位感知哈希的汉明距离。
3. 未重复图片正常分类、分配本分类编号并转换/保留 WebP。
3. 对 pHash 命中的同尺寸图片执行分块 RGB 像素比较，计算解码像素 SHA-256、MAE、RMSE 和 PSNR。
4. 达到像素阈值的重新编码图片标记为 `DUPLICATE_OF`；未达到阈值但 pHash 相似的标记为 `SIMILAR_TO`。
5. 完全重复、重新编码重复、视觉相似文件统一移动到 `images/error/`，原始字节保留。

重复文件不会被删除、转换、登记到索引或分配编号。error 目录不被 UP watcher 监听。

## UP 文件验证与状态标记

ImageDepot 不再仅凭文件扩展名判断文件是不是图片，而是读取文件内容并尝试由 Sharp 解码。真实格式受支持的图片，即使文件扩展名写错，也可以正常处理；其他文件不会进入转换流程。

以下文件会移动到 `images/error/`，并自动改名以便区分：

| 文件状态 | 文件名标记 | 说明 |
|---|---|---|
| 不是图片/内容损坏 | `REJECTED_NOT_IMAGE` | 例如文本文件伪装成 JPG、损坏的图片 |
| 图片格式不支持 | `REJECTED_UNSUPPORTED_FORMAT` | 内容可识别，但不在支持格式范围 |
| 超过大小限制 | `REJECTED_TOO_LARGE` | 默认超过 50 MiB |
| 空文件 | `REJECTED_EMPTY` | 文件长度为 0 |
| 处理过程异常 | `REJECTED_PROCESSING_ERROR` | 例如写入输出文件失败 |

这些文件不会反复进入处理队列，也不会占用图片编号。修复后请从 error 目录手动取出，必要时去掉标记，再重新放入 UP。error 不会被 watcher 监听。

## 定期完整性扫描

- 默认启动时先扫描一次 PC/PE；运行期间每隔 30 分钟再扫描一次。
- 扫描比较目录中的编号 WebP 文件与索引，新增文件补入索引，缺失文件释放其所属分类的编号。
- 下一张上传图片会使用本分类当前最小缺号；扫描不会生成虚假的占位图片。
- 定期扫描前等待已运行上传任务结束，并暂停新上传处理，避免扫描和并发写入冲突。
- 对于未变化的文件，使用文件大小、修改时间、变更时间判断并复用已存哈希/pHash，不会每轮重复解码所有图片。

默认 30 分钟是针对长期运行图库的折中值。5 万张图片时，扫描仍然需要检查文件系统中的条目，耗时会随磁盘性能和文件数量增长；这里没有硬编码 5 万张的上限，但尚不能把某台 NAS 的 5 万文件扫描耗时视为已实测保证。可以把周期调大以减少磁盘检查频率，也可以设为 0 关闭定时扫描（启动扫描仍保留）。

## 快速启动（Docker）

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

把 JPG、PNG、WebP、GIF、AVIF 或 TIFF 图片复制到 `data/images/UP/`，处理成功后进入 PC 或 PE；所有重复、无效、超限和转换失败文件会进入 `data/images/error/`。

## API

### 随机图片

```text
GET /api/random?type=PC&t=1730000000000
GET /api/random?type=PE&t=1730000000000
GET /api/random?type=auto&t=1730000000000
```

- `type=PC`：只从 PC 图片中随机选择。
- `type=PE`：只从 PE 图片中随机选择。
- `type=auto` 或不传：根据 User-Agent 判断；移动设备选择 PE，其他设备选择 PC。
- `t`：可选时间变量。服务端不使用该值计算图片，只用于让调用方生成不同 URL。
- 成功时直接返回 `image/webp` 二进制内容。
- 响应头包含 `X-Image-ID`、`X-Image-Type` 和组合身份 `X-Image-Key`；下载文件名为 `PC-1001.webp` 或 `PE-1001.webp`。
- 无对应类别图片时返回 `404` JSON。

### 状态与统计

```text
GET /healthz
GET /api/stats
```

统计接口使用 `nextIds.PC` 和 `nextIds.PE` 分别返回下一个编号，并返回扫描周期、最近一次扫描时间和耗时，以及并发上限、活跃处理数和队列数。详细参数见 [docs/API.md](docs/API.md)。

## 图片处理规则

1. 启动时读取 `index.json`；旧版 v1 索引会自动迁移到 v2，不重命名、不移动现有图片。
2. 恢复索引中未完成的导入，再扫描 PC/PE 目录；磁盘文件存在但索引没有的图片会补登记。
3. 图片身份使用 `type + id`，因此 PC/PE 目录可以同时有 `1001.webp`。
4. PC、PE 各自优先使用本分类最小缺失编号。
5. 启动时递归扫描 `UP/`（默认最多 30 层），处理待处理图片；运行期间继续递归监听。
6. 上传文件根据真实内容验证，不只看扩展名；无法处理的文件统一移动到 `images/error/`。
7. 重复检测跨 PC/PE 分类执行；同尺寸 pHash 命中项进一步进行分块像素级复核。
8. UP 中成功导入的文件会在索引提交后移除；文件处理完成后统一检查并删除空子目录。
8. WebP 保留原始字节；其他受支持格式通过 Sharp 转换为 WebP。
9. 最终文件先写入临时文件，再改名为正式编号文件，随后原子更新 `index.json`。
10. 运行期间定期扫描 PC/PE 与索引；同一时刻只允许一轮扫描，且与上传处理串行。

## 配置

复制 `.env.example` 为 `.env`。Docker Compose 会读取当前目录的 `.env` 并将下列变量传入容器。

| 变量 | 默认值 | 说明 |
|---|---:|---|
| `PORT` | `3000` | HTTP 端口 |
| `DATA_DIR` | `./data` | 数据根目录 |
| `FIRST_IMAGE_ID` | `1001` | PC、PE 各自的初始编号 |
| `WEBP_QUALITY` | `85` | 非 WebP 输入转换质量 |
| `MAX_INPUT_BYTES` | `52428800` | 单个上传文件最大大小，默认 50 MiB |
| `MAX_IMAGE_PIXELS` | `60000000` | 单张图片最大像素数；设为 `0` 可关闭 Sharp 像素数量检查 |
| `UP_RECURSION_DEPTH` | `30` | UP 根目录以下最多递归的目录层数；`0` 表示只处理根目录文件 |
| `UP_DIRECTORY_CLEANUP_DELAY_MS` | `10000` | 运行期间最后一个子目录文件处理后，等待多少毫秒再执行一次统一空目录清理 |
| `PC_MIN_ASPECT_RATIO` | `1` | 宽高比达到该值归 PC，否则归 PE |
| `DUPLICATE_PHASH_MAX_DISTANCE` | `5` | pHash 汉明距离阈值；0 表示关闭视觉相似检测 |
| `RECONCILIATION_INTERVAL_MS` | `1800000` | PC/PE 定期扫描周期（毫秒）；默认 30 分钟，0 关闭定时扫描 |
| `WATCH_BACKEND` | `auto` | `auto` 或 `polling` |
| `WATCH_POLLING_INTERVAL` | `500` | polling 模式扫描间隔（毫秒） |
| `WATCH_STABILITY_MS` | `1500` | 文件大小稳定等待时间（毫秒） |
| `CORS_ORIGIN` | `*` | CORS 允许来源 |

UP 目录规则：根目录文件始终处理；`UP_RECURSION_DEPTH=30` 时，最多处理 30 层子目录中的文件。深度以 `UP/` 为 0 计算，第一层子目录为 1。超出深度的内容保留不动。所有无效、重复、超限或转换失败文件移入 `images/error/`，原始字节不变。每批启动导入结束，或运行期间一批嵌套文件处理完成后，程序会统一扫描目录树，再从最深层开始删除仍为空的目录；含有文件、隐藏文件或符号链接的目录不会删除。

注意：将 `MAX_IMAGE_PIXELS=0` 设为 0 时，只关闭 Sharp 的像素数量上限，不会关闭其他图片校验或 50 MiB 文件大小限制，也不会启用 Sharp 的 `unlimited` 内存安全选项。无像素上限不代表物理资源无限：超大图仍可能因 NAS 内存不足或处理时间过长而失败。并发数会显著影响瞬时内存占用，应根据 NAS 内存调整 `PROCESS_CONCURRENCY`。

例如调整为每 2 小时扫描一次，并将单图限制调整为 100 MiB；如果需要接收超高分辨率图片，也可以关闭像素数量检查：

```dotenv
MAX_INPUT_BYTES=104857600
MAX_IMAGE_PIXELS=0
RECONCILIATION_INTERVAL_MS=7200000
```

修改 `.env` 后需要重新创建容器以应用环境变量。NAS 挂载目录对原生文件事件支持不稳定时，可将 `WATCH_BACKEND=polling`。

## 从源码运行

需要 Node.js `20.19+`。

```bash
npm install
npm test
npm run check
npm start
```

## GitHub 与 Docker 发布

推送到 `main` 后，GitHub Actions 执行测试、语法检查、构建并发布 GHCR 镜像：

```text
ghcr.io/3272780473/image-depot:latest
```

NAS 正式环境只需拉取并部署 GHCR 镜像。

## 数据备份与升级

升级前备份整个 `data/` 目录，包括 `index.json` 和 `images/`。索引 v1 到 v2 迁移会在启动时自动完成：保留所有现有 PC/PE 文件名及 ID，只将全局 `nextId` 改为分类独立的 `nextIds`。建议先在测试副本上验收升级，然后再替换正式容器。

## 限制说明

- PC/PE 自动分类仅使用图片方向作为默认启发式规则，不等同于真正识别设备用途。
- pHash 不是图像语义 AI；明显裁剪、复杂旋转、拼接、文字/水印覆盖等情况可能漏检或误判。pHash 相似但未达到像素级重复阈值的文件会标记为 `SIMILAR_TO` 并移动到 error，不会自动删除。
- 应用没有固定图片总数上限；约 5 万张是计划运行规模。定期目录扫描耗时仍取决于文件系统、磁盘随机读取性能和实际目录规模。
- 当前为单实例设计；不要同时启动多个容器读写同一个 `DATA_DIR`。
- 动画 GIF 会由 Sharp 按其输入处理设置生成 WebP；上线前应使用实际动画样本验收播放效果。
