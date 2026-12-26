# ImageDepot

**ImageDepot 2.0.1 LTS** 是面向长期运行的图片接收、去重、WebP 处理和随机图片 API 服务。图片文件保存在普通目录中，MySQL 8 负责正式索引、上传事务、永久图片身份、编号维护和修复任务。

- [English documentation](README_EN.md)
- [API reference](docs/API.md)
- [Operations guide](docs/OPERATIONS.md)
- [Security hardening guide](docs/SECURITY-HARDENING.md)
- [1.4.0 → 2.0.0 migration guide](docs/MIGRATION-2.0.0.md)
- [LTS policy](docs/LTS.md)
- [Changelog](CHANGELOG.md)

## 2.0.x LTS

第一个长期支持版本，支持期至 **2027-12-19**。LTS 期间优先提供关键缺陷修复、安全修复、数据完整性修复和兼容性维护；新功能可能进入后续功能版本。

2.0.0 将 MySQL 作为唯一运行时权威索引。JSON 不再参与每次图片入库更新，保留为 1.4.0 迁移输入和可选导出格式。

## 功能

- PC、PE 独立编号；编号从 FIRST_IMAGE_ID 起始。
- UP 递归扫描与文件监控；只把新上传和待处理文件放在 UP。
- JPEG、PNG、WebP、GIF、AVIF、TIFF 内容校验；有效 WebP 原字节保留，其他支持的输入转换为 WebP。
- SHA-256、64-bit DCT pHash、同尺寸分块 RGB 像素级重复检测。
- 无效、重复、相似、超限和处理失败的原始输入隔离至 images/error/，不会自动删除。
- MySQL 事务管理正式图片、pending 上传、稳定 image_uid 和修复任务。
- 监听 PC/PE 删除事件，确认后以本类别末尾图片补齐缺号；定期扫描作为文件监控兜底。
- 逐步编号压缩和崩溃恢复；图片只重命名，不重新编码。
- 每日独立日志、日志等级和保留天数。
- 可配置 1–32 图片处理并发。
- Docker 与 Linux x86_64/glibc 便携运行包使用同一应用代码和生产依赖。

## 数据目录

~~~text
data/
├── index.json             # 1.4.0 迁移来源；迁移后不再作为运行时权威索引
├── index-export.json      # 可选 JSON 导出，由 export:index 生成
├── logs/
│   └── YYYY-MM-DD.log
└── images/
    ├── UP/                # 新上传及等待处理的文件
    ├── PC/                # 已登记的 PC WebP 图片
    ├── PE/                # 已登记的 PE WebP 图片
    └── error/             # 重复、相似、无效、超限及失败文件
~~~

图片本体始终保存在文件系统。MySQL 不存储图片二进制内容，只存储元数据、哈希、编号和处理/修复状态。error/ 中的文件不会进入图库索引，也不会自动清理。

## MySQL

需要 MySQL 8.0 或更高版本；建议使用 MySQL 8.4 LTS。为 ImageDepot 创建独立数据库和独立账号，不要复用其他应用的业务账号。

示例（按实际安全策略设置密码和主机限制）：

~~~sql
CREATE DATABASE image_depot
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_0900_ai_ci;

CREATE USER 'image_depot'@'%' IDENTIFIED BY 'REPLACE_WITH_A_LONG_RANDOM_PASSWORD';

GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX
  ON image_depot.* TO 'image_depot'@'%';

FLUSH PRIVILEGES;
~~~

ImageDepot 自动建立以下表：

| 表 | 用途 |
|---|---|
| images | 正式图片记录、稳定 UID、编号、文件路径、尺寸和哈希 |
| pending | 已预留编号、尚未完成提交的上传任务 |
| repair_jobs | 删除补位/文件重命名的持久化恢复日志 |
| schema_migrations | 数据库结构与 JSON 导入版本 |

**每个可写数据目录/数据库只能运行一个 ImageDepot 实例。** 不要让多个容器或便携进程同时写同一图库。

## 上传与重复检测

把新文件放入 data/images/UP/。服务等待文件写入稳定，读取实际文件内容识别格式，不信任扩展名。处理顺序：

1. 检查空文件、大小、支持格式和实际解码。
2. SHA-256 判断字节级完全重复。
3. 64-bit DCT pHash（默认汉明距离阈值 5）筛选视觉候选。
4. pHash 候选尺寸一致时，按有界行块比较 sRGB RGB 像素，计算像素 SHA-256、MAE、RMSE、最大通道差异、不同像素比例和 PSNR。
5. 像素完全一致，或同时满足 MAE 与 PSNR 阈值，归类为重复；未达到阈值但 pHash 命中则归类为相似。
6. 重复/相似原始输入移入 error/。其余图片分类为 PC/PE、预留编号、转换/保存、提交 MySQL 事务。只有输出和数据库提交成功后才从 UP 移除源文件。

默认重新编码重复阈值为 MAE <= 3 且 PSNR >= 35 dB。阈值可在 .env 调整。尺寸不同的候选不会强制缩放后比较。像素比较不是语义 AI，可能漏掉裁剪、旋转、加水印或编辑过的图片。

## 删除发现与末尾补位

PC 和 PE 目录均由文件监控器监听。检测到编号 WebP 删除后，服务等待 IMAGE_DELETE_CONFIRM_MS 再确认，随后：

1. 重新核对该类别磁盘文件与 MySQL 记录。
2. 找到从 FIRST_IMAGE_ID 开始的最小缺号。
3. 从同类别的最大有效编号取图片，移至最小缺号。
4. MySQL 事务更新该图片编号和文件路径，并完成修复任务。
5. 重复执行，直到编号连续或没有可用于补位的尾部图片。

例如删除 PC/1200.webp，当前末尾为 PC/10000.webp，服务将 PC/10000.webp 移到 PC/1200.webp，末尾缩短为 9999。图片字节、SHA-256、pHash 和永久 image_uid 不变。PE 不会使用 PC 图片补位，反之亦然。

文件重命名和 MySQL 事务并非同一个原子操作，因此每次补位都会先写入 repair_jobs。服务被重启或断电时，启动恢复器会检查原路径、临时路径和目标路径，继续可判定的任务；路径状态存在歧义时会将任务标记为 blocked 并保留文件，不会覆盖或删除文件。若修复任务无法安全恢复，服务会保持未就绪状态（/healthz 和随机图片接口返回 503），需要检查日志和 repair_jobs 后再恢复。程序还会持有 MySQL 数据库级命名锁，阻止第二个 ImageDepot 写进程同时运行。

文件事件是快速检测渠道；RECONCILIATION_INTERVAL_MS 的周期完整性扫描是兜底。默认 10 分钟。短暂权限或 I/O 错误不会被当作删除；随机 API 仅在确认 ENOENT 时触发修复。编号是可压缩的图库位置，不是永久身份。

## 稳定身份和 API

原有接口保持兼容：

~~~text
GET /api/random?type=PC
GET /api/random?type=PE
GET /api/random?type=auto
GET /api/stats
GET /healthz
~~~

图片响应继续包含 X-Image-ID、X-Image-Type 和 X-Image-Key，并新增 X-Image-UID。编号补位可能改变 X-Image-ID 和 X-Image-Key；需要长期识别同一张图片的调用方应保存 X-Image-UID。

## 配置

复制 .env.example 为 .env，填入 MySQL 连接信息。至少需要配置：

- MYSQL_HOST、MYSQL_DATABASE、MYSQL_USER、MYSQL_PASSWORD
- PROCESS_CONCURRENCY（范围 1–32；默认 2）
- IMAGE_DELETE_CONFIRM_MS（删除事件确认延迟）
- RECONCILIATION_INTERVAL_MS（默认 600000 ms，0 关闭周期扫描）
- LOG_LEVEL（info、debug、warn、trace、off）
- LOG_RETENTION_DAYS（默认 30；0 关闭自动清理）

Docker 内的 DATA_DIR 固定为 /data。MySQL 地址应填写容器实际能访问的 NAS/数据库主机地址；不要在容器环境中把 NAS 数据库误填为 127.0.0.1。

## Docker

~~~bash
mkdir -p data/images/{UP,PC,PE,error} data/logs
cp .env.example .env
# 编辑 .env，填入 MySQL 地址、数据库、专用账号和强密码
docker compose -f docker-compose.ghcr.yml up -d
docker compose -f docker-compose.ghcr.yml logs -f image-depot
~~~

Docker 默认只在宿主机 `127.0.0.1:3000` 发布端口，适合同机 OpenResty 反向代理。若反向代理位于另一台设备，应将 `BIND_ADDRESS` 改为仅私有网络可达的宿主机地址，并用防火墙限制来源；不要直接将无认证 API 暴露到公网。容器启用只读根文件系统、临时 `/tmp`、删除 Linux capabilities 和 `no-new-privileges`。完整说明见 [安全加固部署指南](docs/SECURITY-HARDENING.md)。

GHCR：ghcr.io/3272780473/image-depot。生产环境请固定发布标签或 Digest，不要依赖可变的 latest。

## Linux x86_64 便携运行包

运行包包含 Linux x86_64 Node.js ELF 运行时、应用文件、Sharp 原生依赖和启动脚本，不要求宿主机另装 Node.js。它是便携运行目录，不是将 Sharp 原生依赖静态链接进单一 ELF 文件。运行环境目标为 Linux x86_64 / glibc。

~~~bash
npm ci
npm run build:linux:x64
~~~

解压生成的 dist/image-depot-linux-x86_64-v2.0.1.tar.gz，编辑包内 .env.example 的副本为 .env，配置 MySQL 后运行 ./image-depot。

## 从 1.4.0 升级

2.0.0 首次启动时，如果目标 MySQL 数据库为空且尚无迁移标记，会在一个事务内导入 data/index.json 中的图片和 pending 记录。原始 index.json 不会被覆盖或删除。导入完成后，服务会检查 PC/PE 实际文件并校准数据库。

请遵循迁移指南 docs/MIGRATION-2.0.0.md，不要在 1.4.0 与 2.0.0 两个版本同时运行或共享可写数据目录。

## 维护

导出当前数据库索引为 JSON（不覆盖原始 index.json）：

~~~bash
# 在源码目录
npm run export:index
node scripts/export-index.js /path/to/index-export.json

# Docker 容器
 docker exec image-depot node /opt/image-depot/app/scripts/export-index.js /data/index-export.json

# Linux x86_64 便携包（在解压目录执行）
set -a; . ./.env; set +a
./bin/node ./app/scripts/export-index.js ./data/index-export.json
~~~

每日日志位于 data/logs/YYYY-MM-DD.log。错误隔离文件需要人工审核后才可清理。数据库应定期备份，图片目录应继续使用你的文件系统备份策略。
