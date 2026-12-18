# ImageDepot

ImageDepot 是一个轻量的图片资源管理与自动处理系统。它以文件目录和 `index.json` 为核心，支持图片自动导入、分类、独立编号、WebP 转换、重复识别、完整性检查、缺号修复和热加载，并通过 HTTP API 提供随机图片服务。

[English README](README_EN.md) · [API 文档](docs/API.md) · [部署与维护](docs/OPERATIONS.md) · [更新日志](CHANGELOG.md)

## 设计目标

- **不使用 MySQL/SQLite/Redis**：只用文件系统和一个原子更新的 JSON 索引。
- **不提供管理后台、不包含爬虫**：通过目录管理图片。
- **热加载**：持续监听 `UP/`，新图片稳定写入后自动处理。
- **启动修复**：每次启动扫描 `PC/`、`PE/` 并核对 `index.json`；索引缺失的磁盘图片会重新登记，索引中对应文件不存在的记录会移除。
- **分类独立编号**：PC、PE 分别从 `FIRST_IMAGE_ID` 开始编号，各自复用本分类最小缺号；两个分类允许出现相同数字。
- **精确去重**：使用 SHA-256 对比原始文件哈希及已入库 WebP 哈希，不依赖文件名。
- **视觉相似检测**：使用本地 pHash 感知哈希识别重新编码、轻微压缩等造成字节变化的相似图片；无需外部 AI 服务。
- **重复文件保留**：重复图片不会进入图库或获得编号，而是留在 `UP/` 并自动添加匹配分类和图片编号标记，不会自动删除。
- **WebP**：输入本身为 WebP 时不重新编码；其他受支持格式转换为 WebP。
- **分类**：默认横图/方图归入 `PC/`，竖图归入 `PE/`。阈值可通过环境变量调整。
- **不缓存**：API 响应使用 `no-store` 等响应头；请求 URL 可带 `t=时间戳`，便于绕过不按响应头执行缓存策略的中间层。
- **轻量 Docker**：最终镜像仅复制运行源码和生产依赖，不包含 Git 历史、测试、文档、图片数据或开发依赖。

## 目录结构

```text
data/
├── index.json
└── images/
    ├── UP/       # 新图片投放区；运行时持续监听
    ├── PC/       # PC WebP，例如 1001.webp、1002.webp
    └── PE/       # PE WebP，例如 1001.webp、1002.webp
```

PC 和 PE 使用独立编号。以下文件可以同时存在：

```text
PC/1001.webp
PE/1001.webp
```

图片的完整身份由 `type + id` 组成，例如 `PC:1001` 和 `PE:1001`，而不是单独的数字。

## 重复图片处理

新图片进入 `UP/` 后，系统依次执行：

1. SHA-256 精确比较：同时比较已登记图片的原始文件哈希和输出 WebP 哈希。
2. pHash 视觉相似比较：在精确哈希不匹配时，比较 64 位感知哈希的汉明距离。
3. 未重复图片正常分类、分配本分类编号并转换/保留 WebP。
4. 精确重复图片留在 UP，命名为 `原文件名__DUPLICATE_OF_PC_1001.ext`。
5. 视觉相似图片留在 UP，命名为 `原文件名__SIMILAR_TO_PE_1001.ext`。

重复文件不会被删除、转换、登记到索引或分配编号。带有重复标记的文件在启动扫描和热监听中都会被跳过。管理员可以查看后手动删除，或去掉标记后重新投放。

pHash 适合识别重新编码、格式转换、缩放等常见变化；明显裁剪、叠加文字/水印、复杂旋转或大幅色彩调整不保证识别。相似结果是待人工确认的候选，不等于像素级相同。

## 快速启动（Docker）

```bash
git clone https://github.com/3272780473/image-depot.git
cd image-depot
mkdir -p data/images/{UP,PC,PE}
docker compose up -d --build
```

查看日志：

```bash
docker compose logs -f image-depot
```

把 JPG、PNG、WebP、GIF、AVIF 或 TIFF 图片复制到 `data/images/UP/`，处理完成后会进入 PC 或 PE；重复图片会保留在 UP 并附加标记。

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
- 响应头包含 `X-Image-ID`、`X-Image-Type` 和组合身份 `X-Image-Key`；下载文件名为 `PC-1001.webp` 或 `PE-1001.webp`，避免相同数字混淆。
- 无对应类别图片时返回 `404` JSON。

浏览器调用示例：

```html
<img id="random-image" alt="random image">
<script>
  const image = document.getElementById('random-image');
  image.src = `/api/random?type=auto&t=${Date.now()}`;
</script>
```

### 状态与统计

```text
GET /healthz
GET /api/stats
```

统计接口使用 `nextIds.PC` 和 `nextIds.PE` 分别返回下一个编号。详细参数、响应头和错误码见 [docs/API.md](docs/API.md)。

## 图片处理规则

1. 启动时读取 `index.json`；旧版 v1 索引会自动迁移到 v2，不重命名、不移动现有图片。
2. 恢复索引中未完成的导入，再扫描 PC/PE 目录；磁盘文件存在但索引没有的图片会补登记。
3. 图片身份使用 `type + id`，因此 PC/PE 目录可以同时有 `1001.webp`。
4. PC、PE 各自优先使用本分类最小缺失编号；另一分类的同号图片不会占用本分类编号。
5. 启动扫描结束后处理 UP 中未标记的待处理图片，并继续热监听 UP。
6. 重复检测跨 PC/PE 分类执行，避免同一张图因方向分类或路径不同而重复入库。
7. WebP 直接保留；其他格式通过 Sharp 转换为 WebP。
8. 最终文件先写入临时文件，再改名为正式编号文件，随后原子更新 `index.json`。

非法图片或超过大小/像素限制的文件会留在 UP，并在日志中提示。

## 配置

复制 `.env.example` 并按需设置环境变量。Docker Compose 中也可以直接修改 `environment`。

| 变量 | 默认值 | 说明 |
|---|---:|---|
| `PORT` | `3000` | HTTP 端口 |
| `DATA_DIR` | `./data` | 数据根目录 |
| `FIRST_IMAGE_ID` | `1001` | PC、PE 各自的初始编号 |
| `WEBP_QUALITY` | `85` | WebP 转换质量 |
| `MAX_IMAGE_PIXELS` | `60000000` | 单张图片最大像素数 |
| `MAX_INPUT_BYTES` | `52428800` | 输入文件最大字节数（50 MiB） |
| `PC_MIN_ASPECT_RATIO` | `1` | 宽高比达到该值归 PC，否则归 PE |
| `DUPLICATE_PHASH_MAX_DISTANCE` | `5` | pHash 汉明距离阈值（0–64）；0 表示关闭视觉相似检测，仅保留 SHA-256 精确检测 |
| `WATCH_BACKEND` | `auto` | `auto` 或 `polling` |
| `WATCH_POLLING_INTERVAL` | `500` | polling 模式扫描间隔（毫秒） |
| `WATCH_STABILITY_MS` | `1500` | 文件大小稳定等待时间（毫秒） |
| `CORS_ORIGIN` | `*` | CORS 允许来源 |

pHash 阈值越大，检测越宽松，误报风险也越高。默认 5 位差异作为保守的相似候选阈值。NAS 挂载目录对原生文件事件支持不稳定时，可将 `WATCH_BACKEND=polling`。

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

升级前备份整个 `data/` 目录，包括 `index.json` 和 `images/`。v1 到 v2 的索引迁移在启动时自动完成：保留所有现有 PC/PE 文件名及 ID，只将全局 `nextId` 改为分类独立的 `nextIds`。建议先在测试副本上验收升级，然后再替换正式容器。

## 限制说明

- PC/PE 自动分类仅使用图片方向作为默认启发式规则，不等同于真正识别设备用途。
- pHash 不是图像语义 AI；明显裁剪、复杂旋转、拼接、文字/水印覆盖等情况可能漏检或误判。相似匹配只会标记为 `SIMILAR_TO` 并留在 UP，不会自动删除。
- 当前为单实例设计；不要同时启动多个容器读写同一个 `DATA_DIR`。
- 动画 GIF 会由 Sharp 按其输入处理设置生成 WebP；上线前应使用实际动画样本验收播放效果。
