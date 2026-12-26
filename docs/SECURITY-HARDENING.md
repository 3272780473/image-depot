# ImageDepot 安全加固部署指南

本文适用于 ImageDepot 2.0.x。项目 HTTP API 当前**没有身份认证**，因此部署安全主要依赖网络边界、反向代理和宿主机权限。请先阅读本指南，再将服务接入公网或跨设备网络。

## 1. 安全边界与 API 行为

服务只接受 `GET`、`HEAD` 和 `OPTIONS`，提供随机图片、统计和健康检查接口；图片导入通过宿主机持久化目录 `data/images/UP` 完成，不提供 HTTP 上传接口。

当前接口没有用户身份认证：

- 能连接服务端口的客户端可以请求随机图片。
- `/api/stats` 会返回图库数量、处理队列和完整性检查等聚合信息。
- `/healthz` 会暴露服务就绪状态。
- `CORS_ORIGIN` 只影响浏览器跨域读取，不会阻止 curl、脚本或其他非浏览器客户端访问。

因此，内网管理用途应通过 EasyTier/VPN、来源 IP 白名单或反向代理认证限制访问。若公开图片 API，应明确接受图片和统计数据对所有访客可见。是否设置限流由服务运营方决定，不是 API 身份认证要求。

## 2. Docker 端口默认仅绑定本机

两个 Compose 文件均使用：

~~~yaml
ports:
  - "${BIND_ADDRESS:-127.0.0.1}:${PORT:-3000}:${PORT:-3000}"
~~~

`BIND_ADDRESS` 控制的是**宿主机端口绑定地址**；容器内部的 `HOST=0.0.0.0` 应保持不变，否则 Docker 端口转发可能无法访问容器进程。

同机 OpenResty 推荐保持：

~~~dotenv
HOST=0.0.0.0
PORT=3000
BIND_ADDRESS=127.0.0.1
~~~

如果 OpenResty 位于另一台设备，只能将 `BIND_ADDRESS` 改成宿主机在 LAN/EasyTier 中的私有 IPv4 地址，并在宿主机防火墙中仅允许反向代理设备访问该端口。不要为了方便直接改成 `0.0.0.0` 并开放公网入站。

另一种更严格的部署方式是让 OpenResty 和 ImageDepot 加入同一个专用 Docker 网络，只向代理容器开放服务端口，不发布宿主机端口。

## 3. Docker 运行时限制

Compose 已启用以下限制：

- `read_only: true`：容器根文件系统只读。
- `tmpfs /tmp`：提供有大小上限的临时目录。
- `cap_drop: ALL`：删除 Linux capabilities。
- `no-new-privileges:true`：禁止进程通过 exec 获得额外权限。
- `init: true`：使用轻量 init 管理子进程和信号。
- `pids_limit: 128`：限制容器进程/线程数量。

图片和日志仍写入宿主机持久化目录 `./data`，不要将整个宿主机根目录或其他应用数据目录挂载到容器。容器以 Dockerfile 中的非 root `node` 用户运行；请确保该用户对数据目录有必要的读写权限。

启动前检查实际 Compose 渲染结果：

~~~bash
umask 077
cp .env.example .env
chmod 600 .env
# 编辑 .env，填写数据库与网络参数
docker compose -f docker-compose.ghcr.yml config
docker compose -f docker-compose.ghcr.yml up -d
docker compose -f docker-compose.ghcr.yml ps
curl -fsS http://127.0.0.1:3000/healthz
ss -lnt
~~~

检查监听地址应为 `127.0.0.1:3000`，或你明确指定的私有接口地址，而不是意外暴露在所有公网接口上。

## 4. OpenResty 反向代理

建议由 OpenResty 负责 HTTPS、来源访问控制和请求限流。以下为配置结构示例；请将域名、证书路径和允许访问的网络替换为真实值，并放入正确的 `http` / `server` 配置上下文。

~~~nginx
# 放在 http {} 中
limit_req_zone $binary_remote_addr zone=image_depot_api:10m rate=10r/s;

server {
    listen 443 ssl;
    server_name images.example.com;

    # 在此配置真实证书路径
    # ssl_certificate     /path/to/fullchain.pem;
    # ssl_certificate_key /path/to/privkey.pem;

    client_max_body_size 1m;

    location / {
        # 私有服务可启用 allow/deny，仅放行 VPN 或内网网段
        # allow 100.64.0.0/10;
        # deny all;

        limit_req zone=image_depot_api burst=30 nodelay;

        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_connect_timeout 5s;
        proxy_read_timeout 30s;
        proxy_send_timeout 30s;
    }
}
~~~

本服务没有 HTTP 图片上传入口，因此不应为其配置大请求体限制。若通过代理公开访问，限流参数应根据访客量和服务器能力调整。

## 5. MySQL 网络与账号

- 为 ImageDepot 建立专用数据库和专用账号，不要复用 root 或其他应用账号。
- 仅允许 ImageDepot 主机连接 MySQL 3306；不要将数据库端口暴露到公网。
- 优先使用 `MYSQL_SSL=true`，并确保服务端证书包含匹配 `MYSQL_HOST` 的 SAN，客户端信任其 CA。
- 某些 MySQL 8.4 自动生成的服务端证书没有可验证的主机 SAN。此时不要关闭 TLS 证书校验，也不要使用任意公钥在线获取。ImageDepot 2.0.2 支持通过 `MYSQL_SERVER_PUBLIC_KEY_BASE64` 固定 MySQL 的 `caching_sha2_password` RSA 公钥（将服务器 `public_key.pem` 内容做单行 base64 编码）。这只固定认证阶段的密码加密公钥，不会加密后续 SQL 流量；仅在确认 EasyTier/VPN 对等链路加密已启用时使用。具备正确 SAN 的 TLS 仍是首选。
- 数据库账号只授予应用数据库范围内的 `SELECT`、`INSERT`、`UPDATE`、`DELETE`、`CREATE`、`ALTER` 和 `INDEX` 权限，不授予全局权限。

示例中的来源主机必须替换成 ImageDepot 实际源地址；远程 TLS 部署可进一步要求 SSL：

~~~sql
CREATE DATABASE image_depot
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_0900_ai_ci;

CREATE USER 'image_depot'@'192.168.1.20'
  IDENTIFIED BY 'REPLACE_WITH_A_LONG_RANDOM_PASSWORD'
  REQUIRE SSL;

GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX
  ON image_depot.* TO 'image_depot'@'192.168.1.20';

FLUSH PRIVILEGES;
~~~

`192.168.1.20` 只是示例地址，不能原样用于生产环境。若数据库和应用位于同一台主机，可根据实际连接方式使用更严格的本地来源限制。

## 6. 环境变量与密钥

- 真实 `.env` 不得提交 Git；仓库已通过 `.gitignore` 排除该文件。
- 在 Linux 上创建配置时使用 `umask 077`，并设置 `chmod 600 .env`。
- 不要把数据库密码写入 README、命令行历史、截图、Issue 或日志。
- Docker 环境变量可被有宿主机管理权限的用户通过容器检查接口读取；限制 Docker socket 和宿主机 root 权限。高安全要求环境应使用受控的 secrets 管理方案。
- 如果曾经把真实密码提交到 Git，单纯删除文件不够；应立即轮换密码，并清理 Git 历史中的敏感内容。

## 7. 备份与恢复

图片文件和 MySQL 元数据必须作为一套业务数据备份。推荐使用应用停机窗口完成一致性备份：

~~~bash
docker compose -f docker-compose.ghcr.yml stop image-depot

# 备份数据目录；请将路径替换成实际部署位置
tar --numeric-owner -czf image-depot-data-backup.tar.gz data/

# 由受信任的 MySQL 管理端执行；-p 会交互提示密码
mysqldump --single-transaction --routines --triggers -u backup_user -p image_depot \
  > image-depot-mysql-backup.sql

docker compose -f docker-compose.ghcr.yml start image-depot
~~~

将备份复制到独立设备或离线存储，并定期进行恢复演练。不要只备份图片目录而遗漏 MySQL，也不要只备份数据库而遗漏图片文件。迁移或恢复时先停止 ImageDepot，再恢复匹配时间点的数据目录和数据库。

## 8. 上线验收清单

- [ ] `/healthz` 返回 `200` 且 `/api/stats` 数据正常。
- [ ] Docker 发布端口仅绑定预期的本机或私有网络地址。
- [ ] 公网防火墙没有开放 ImageDepot 直连端口和 MySQL 3306。
- [ ] 私有服务已通过 VPN、来源 IP 白名单或代理认证限制访问。
- [ ] 反向代理启用 HTTPS、限流并正确传递请求头。
- [ ] `.env` 权限受限，没有提交真实密钥。
- [ ] 容器以非 root 用户运行，根文件系统只读。
- [ ] 图片目录和 MySQL 均有备份，恢复演练成功。
- [ ] 仅有一个 ImageDepot 实例对同一图库/数据库进行写入。

