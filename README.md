# ImageDepot

ImageDepot 是一个轻量的图片资源管理与自动处理系统。它以文件目录和 `index.json` 为核心，支持图片自动导入、分类、编号、WebP 转换、重复识别、完整性检查、缺号修复和热加载，并通过 HTTP API 提供随机图片服务。

[English README](README_EN.md) · [API 文档](docs/API.md) · [部署与维护](docs/OPERATIONS.md) · [更新日志](CHANGELOG.md)

## 设计目标

- **不使用 MySQL/SQLite/Redis**：只用文件系统和一个原子更新的 JSON 索引。
- **不提供管理后台、不包含爬虫**：通过目录管理图片。
- **热加载**：持续监听 `UP/`，新图片稳定写入后自动处理。
- **启动修复**：每次启动扫描 `PC/`、`PE/` 并核对 `index.json`；索引缺失的磁盘图片会重新登记，索引中对应文件不存在的记录会移除。
- **补缺编号**：优先使用最小缺失编号；没有缺号时使用当前最大编号加一。
- **WebP**：输入本身为 WebP 时不重新编码；其他受支持格式转换为 WebP。
- **分类**：默认横图/方图归入 `PC/`，竖图归入 `PE/`。阈值可通过环境变量调整。
- **不缓存**：API 响应使用 `no-store` 等响应头；请求 URL 可带 `t=时间戳`，便于绕过不按响应头执行缓存策略的中间层。
- **轻量 Docker**：最终镜像仅复制运行源码和生产依赖，不包含 Git 历史、测试、文档、图片数据或开发依赖。

## 目录结构

```text
data/
├── index.json          # 图片索引、当前编号、待完成导入记录
└── images/
    ├── UP/              # 新图片投放区；运行时持续监听
    ├── PC/              # 已分类的 PC WebP 图片，例如 1001.webp
    └── PE/              # 已分类的 PE WebP 图片，例如 1002.webp
```

所有图片编号在 PC/PE 之间**全局唯一**，编号从 `1001` 开始。文件名统一为 `{编号}.webp`。

## 快速启动（Docker）

```bash
git clone https://github.com/3272780473/image-depot.git
cd image-depot
mkdir -p data/images/UP data/images/PC data/images/PE
docker compose up -d --build
```

查看日志：

```bash
docker compose logs -f image-depot
```

把 JPG、PNG、WebP、GIF、AVIF 或 TIFF 图片复制到 `data/images/UP/`，处理完成后会从 UP 移入 PC 或 PE。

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
- 无对应类别图片时返回 `404` JSON。

浏览器调用示例：

```html
<img id="random-image" alt="random image">
<script>
  const image = document.getElementById('random-image');
  image.src = `/api/random?type=auto&t=${Date.now()}`;
</script>
```

每次刷新：

```js
image.src = `/api/random?type=PC&t=${Date.now()}`;
```

### 状态与统计

```text
GET /healthz
GET /api/stats
```

详细参数、响应头和错误码见 [docs/API.md](docs/API.md)。

## 图片处理规则

1. 启动时读取 `index.json`，先恢复其中未完成的单张导入，再扫描 PC/PE 目录。
2. PC/PE 中符合 `{数字}.webp` 且内容有效的图片会登记到索引；磁盘文件存在但索引没有的图片会被补登记。
3. 索引记录对应文件不存在时，会从索引删除该图片记录，释放编号。
4. 启动扫描结束后处理 UP 中所有待处理图片，并启动 UP 热监听。
5. 新图片等待文件大小稳定后再读取，避免复制未完成时提前转换。
6. 按图片方向分类：默认 `宽 / 高 >= 1` 为 PC，否则为 PE。
7. WebP 直接保留，不重新压缩；其他格式通过 Sharp 转换为 WebP。
8. 最终文件先写入临时文件，再改名为正式编号文件，随后原子更新 `index.json`。

非法图片或超过大小/像素限制的文件会留在 UP，并在日志中提示，不会静默删除。

## 配置

复制 `.env.example` 并按需设置环境变量。Docker Compose 中也可以直接修改 `environment`。

| 变量 | 默认值 | 说明 |
|---|---:|---|
| `PORT` | `3000` | HTTP 端口 |
| `DATA_DIR` | `./data` | 数据根目录 |
| `FIRST_IMAGE_ID` | `1001` | 初始图片编号 |
| `WEBP_QUALITY` | `85` | WebP 转换质量 |
| `MAX_IMAGE_PIXELS` | `60000000` | 单张图片最大像素数 |
| `MAX_INPUT_BYTES` | `52428800` | 输入文件最大字节数（50 MiB） |
| `PC_MIN_ASPECT_RATIO` | `1` | 宽高比达到该值归 PC，否则归 PE |
| `WATCH_BACKEND` | `auto` | `auto` 或 `polling` |
| `WATCH_POLLING_INTERVAL` | `500` | polling 模式扫描间隔（毫秒） |
| `WATCH_STABILITY_MS` | `1500` | 文件大小稳定等待时间（毫秒） |
| `CORS_ORIGIN` | `*` | CORS 允许来源 |

NAS 挂载目录对原生文件事件支持不稳定时，可将 `WATCH_BACKEND=polling`。polling 会增加少量磁盘检查开销。

## 从源码运行

需要 Node.js `20.19+`。

```bash
npm install
npm test
npm run check
npm start
```

## GitHub 与 Docker 发布

推送到 `main` 后：

1. GitHub Actions 执行测试和语法检查。
2. 构建 Docker 镜像。
3. 发布工作流将镜像推送到 GitHub Container Registry（GHCR）。

镜像地址：

```text
ghcr.io/3272780473/image-depot:latest
```

首次发布后，可在 NAS 上使用：

```bash
docker pull ghcr.io/3272780473/image-depot:latest
```

> 若仓库所有者或仓库名改变，GHCR 地址会随 `github.repository` 自动变化。

## 数据备份

请备份整个 `data/` 目录，尤其是 `index.json` 和 `images/`。不需要备份 Docker 容器内部数据层，因为容器通过卷挂载持久化数据。

## 限制说明

- PC/PE 自动分类仅使用图片方向作为默认启发式规则，不等同于真正识别设备用途。可通过 `PC_MIN_ASPECT_RATIO` 调整分界线。
- 图片 ID 在 PC/PE 之间共享全局编号；删除/缺失的编号会被后续新图片优先填补。
- 当前为单实例设计；不要同时启动多个容器读写同一个 `DATA_DIR`。
- 动画 GIF 会由 Sharp 按其输入处理设置生成 WebP；上线前应使用实际动画样本验收播放效果。
