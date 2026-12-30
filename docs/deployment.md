# 部署、打包与运维

## 方式一：Mac / Windows 独立发行版（推荐，用户无需安装 Node.js）

通过 Node.js 原生单文件可执行程序（SEA）把全部代码、依赖与管理后台网页封装进单个二进制：

- **macOS**：`开渠 KaiQu.app`（`kaiqu-v*-macos-arm64.zip` / `macos-x64.zip`），双击启动后自动打开浏览器，数据保存在 `~/Library/Application Support/KaiQu`。
- **Windows**：`kaiqu.exe`（`kaiqu-v*-windows-x64.zip`），解压后双击启动并自动打开浏览器，数据保存在 `%LOCALAPPDATA%\KaiQu`。
- **零命令行、零 `.env`**：首次在浏览器设密码、后台一键对接本机 Claude Code / Codex 与默认项目、后台实时切换「本地模拟 / 真实微信」与局域网/公网地址；重复双击自动唤起已有实例；侧栏底部可一键关闭服务。

### 本地构建发行包

```bash
npm install
npm run build:mac          # 构建 macOS arm64 + x64 独立版
npm run build:win          # 构建 Windows x64 独立版（kaiqu.exe）
npm run build:release      # 一次构建全部 3 个发行包（输出到 dist/release/）

# 国内构建如需加速下载官方 Node 运行时，可指定镜像：
NODE_DIST_URL=https://npmmirror.com/mirrors/node npm run build:release
```

仓库同时自带 [`.github/workflows/release.yml`](../.github/workflows/release.yml)，推送 `v*` 标签会自动在 macOS 与 Windows runner 上跑测试并发布三端独立压缩包到 GitHub Releases。

## 方式二：从源码直接运行（开发者）

- 环境要求：Node.js ≥ 22.13（使用内置 `node:sqlite`，无原生编译依赖）
- 生产环境建议放在 HTTPS 反向代理之后（Nginx / Caddy / 云负载均衡）

```bash
npm install
cp .env.example .env      # 可选；不配置时也可在浏览器里首次设密码与配置通道
npm start                 # 或 pm2 / systemd 守护
```

- `ChannelManager` 的多用户长轮询、扫码会话与上下文缓存位于进程内，**不要对同一份 `data/` 目录同时启动多个实例**（避免重复轮询与状态竞争）。
- 使用 systemd 时设置 `EnvironmentFile=/path/to/.env`，`WorkingDirectory` 指向项目根目录。

## 方式三：Docker Compose

仓库自带 `Dockerfile`、`docker-compose.yml`、`deploy/production.env.example`。

```bash
cp deploy/production.env.example .env.production
# 填 PUBLIC_URL（https 域名）、ADMIN_PASSWORD、SECRET_KEY，按需打开其余配置

docker compose up -d --build
docker compose ps
curl -s http://127.0.0.1:18320/healthz    # → {"ok":true,"app":"kaiqu","instanceId":"...","bootNonce":"..."}
```

- 镜像基于 `node:22-slim`，带 `HEALTHCHECK`（调用 `/healthz` 并校验 `app === "kaiqu"`）；容器内 `HOST=0.0.0.0`、`DATA_DIR=/data`，只映射到宿主机 `127.0.0.1:18320`。
- 数据在命名卷 `kaiqu-data`（容器内 `/data`），包含 `platform.db` 与 `.master.key`。
- 反向代理把 `PUBLIC_URL` 域名转发到 `127.0.0.1:18320` 并终止 TLS；`PUBLIC_URL` 设为对外 https 域名（邀请二维码 / 落地页使用）。
- 默认 compose **不挂载 `docker.sock`**。如需容器内再起沙箱容器（`AGENT_SANDBOX_IMAGE`），请自行评估后挂载，或把服务直接跑在宿主机。

## 反向代理示例（Caddy）

```
kaiqu.example.com {
    encode zstd gzip
    reverse_proxy 127.0.0.1:18320
}
```

## 备份与恢复

- 备份 `data/platform.db`（WAL 模式下同时包含 `-wal`、`-shm`；建议停服或 `sqlite3 .backup`）。
- **不要**把 `data/.master.key`（或 `SECRET_KEY`）与数据库备份放在同一处——放一起等于未加密；推荐 `SECRET_KEY` 放环境变量 / 密钥管理，数据库单独备份。
- 换主密钥后需用户重新扫码连接并重填 Agent 令牌；迁移已有 `data/` 时务必同时带上原 `SECRET_KEY` 或 `.master.key`。
- 定期在后台「操作日志」右上角校验哈希链并导出归档。

## 重置管理员密码

调用 `POST /api/auth/password`（需登录），或停服后删除 `data/platform.db` 中 `admins`、`admin_sessions` 表记录，重新用 `ADMIN_PASSWORD` 启动。

## 升级

拉取代码 → `npm install` → 重启（Docker：`docker compose up -d --build`）。凭证与用户数据保留在 `data/` / 数据卷；审计哈希链旧记录原样保留。

## 常见问题与排查

**Q：手机扫邀请二维码打不开页面？**
`PUBLIC_URL` 还是本地地址。改成手机可访问的局域网 IP（如 `http://192.168.1.10:18320`）或公网 HTTPS 域名（在后台「机器人通道 → 通道运行设置」里可直接一键点选保存）；已生成的二维码需重新打开 / 下载。

**Q：本地同时跑着 Open WebUI / Dify / Ollama 会不会冲突？**
开渠内置多层防碰撞机制：默认使用独立高位端口 `18320`（避开 `3000`/`8080` 等常见端口）；启动前同时探测 IPv4 (`127.0.0.1`) 与 IPv6 (`::1`) 占用，启动后用随机 `bootNonce` 自检 `/healthz` 身份，遇冲突自动顺延空闲端口；默认通过 `http://127.0.0.1:<port>/admin` 打开，彻底避开 `localhost` 上的残留 PWA Service Worker；登录 Cookie 也按实例 ID 独立命名（`kaiqu_sid_<instanceId>`）。若你在 `.env` 里手动写死了被占用的 `PORT`，删掉该行即可恢复自动避让。

**Q：模拟器里发消息没反应 / 回复很少？**
查看返回的 `outcome`：`rate_limited` 表示触发每分钟频率限制；`limit_reached` / `quota_exceeded` 表示达到 `MAX_USERS` / `DAILY_MESSAGE_LIMIT`；`noop` 表示 AI 服务没有返回内容；`handler_error` 表示 AI 服务抛错（日志有堆栈）。

**Q：真实通道某用户已连接，但发消息没回复？**
见 [channel-ilink.md 的排查](channel-ilink.md#3-通道相关排查)。

**Q：审计导出失败？**
检查登录是否过期；在后台「操作日志」右上角可直接校验并导出 CSV / JSONL，接口只接受 `format=jsonl` 或 `format=csv`（缺省 jsonl）。

**Q：Webhook 收不到？**
检查 `WEBHOOK_URL`、出网与 TLS、`X-Claw-Signature` 是否用原始请求体计算 HMAC；事件是异步投递且失败不重试。

**Q：Docker 沙箱不生效？**
确认已配置 `AGENT_SANDBOX_IMAGE`、助手类型为 `cli` 且 `runtime=custom`、运行环境有可用 `docker`。
