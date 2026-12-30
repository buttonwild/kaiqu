# 配置说明

所有配置都通过环境变量或根目录 `.env` 提供（启动时自动加载，不覆盖已存在的环境变量）。模板见 [`.env.example`](../.env.example)。

## 环境变量一览

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `18320` | 监听端口（避开 Open WebUI `3000`/`8080` 等常用本地服务端口）；未显式指定时自动双栈探测并顺延避让，且按实例隔离 Cookie |
| `HOST` | `0.0.0.0` | 监听地址；仅本机访问可设 `127.0.0.1` |
| `PUBLIC_URL` | `http://127.0.0.1:<PORT>` | 可选，仅在调用兼容的 `/join` 落地页接口时使用；后台「扫码接入」直接向微信申请官方二维码，**无需配置对外地址** |
| `CHANNEL_MODE` | `ilink` | `ilink`（默认）真实微信 ClawBot 直连通道，无需公网地址；`mock` 本地离线模拟 |
| `ILINK_BASE_URL` | `https://ilinkai.weixin.qq.com` | iLink 接口地址 |
| `ADMIN_PASSWORD` | `admin123` | 管理员初始密码（仅首次启动写入数据库，之后以数据库哈希为准；启动日志会告警默认密码） |
| `LOGIN_POLL_MS` | `700` | 扫码状态轮询间隔（毫秒，主要给测试用） |
| `CONNECT_TTL_MS` | `300000`（5 分钟） | 单次扫码开启会话有效期：60 秒 ~ 30 分钟 |
| `DATA_DIR` | `./data` | 数据目录（SQLite 文件、主密钥、CLI 工作目录位于其中） |
| `DB_PATH` | `<DATA_DIR>/platform.db` | 可选，直接指定数据库文件 |
| `RATE_LIMIT_PER_MINUTE` | `20` | 单个微信用户每分钟最多处理的入站消息数 |
| `MAX_USERS` | `0` | 最多允许多少用户；`0` 不限 |
| `DAILY_MESSAGE_LIMIT` | `0` | 每用户每日业务消息上限；`0` 不限 |
| `BOT_PLUGIN` | 空 | 可选自定义 JS 插件路径；留空时默认自动路由后台「业务智能体」中配置的 AI 服务（未配时回退内置示例） |
| `SECRET_KEY` | 空 | 静态凭证加密主密钥（任意字符串，经 SHA-256 派生 256 位密钥）。留空时使用 `data/.master.key` |
| `WATERMARK` | `off` | 外发消息隐形水印；设 `on` 开启 |
| `DISTRIBUTION_LABEL` | 空 | 实例 / 渠道标签（≤40 字），摘要后进入水印、响应头与事件 |
| `AGENT_DAILY_LIMIT` | `200` | 每用户每日最多调用业务助手次数，`0` 不限（切换 / 菜单 / 新对话不计） |
| `AGENT_HISTORY_MESSAGES` | `12` | 发给 HTTP Agent / 自定义 CLI 的历史消息条数上限 |
| `AGENT_MAX_REPLY_CHARS` | `3500` | 单条回复最大字符数（超出截断） |
| `AGENT_WORKSPACE_DIR` | `./data/agent-workspaces` | 本地 CLI 助手的每用户工作目录根路径（`<助手ID>/<用户ID>/`） |
| `AGENT_SANDBOX_IMAGE` | 空 | 设置后，自定义 CLI 业务 Agent 放进一次性 Docker 容器执行 |
| `WEBHOOK_URL` / `WEBHOOK_SECRET` | 空 | 出站事件 Webhook 地址与 HMAC 签名密钥；未配 URL 则为空操作 |

## 限额

- `MAX_USERS`：新用户扫码开启或首次发消息时检查；达到上限则**不建档**、不接入 AI 服务，写 `limit.reached` 审计与 `user.limit_reached` 事件（已授权用户重连不受影响）。
- `DAILY_MESSAGE_LIMIT`：只统计当天已通过鉴权的业务消息；超过后拒绝并回复 `msg_quota`，写 `quota.exceeded` 审计与事件。
- `AGENT_DAILY_LIMIT`：按 `usage_counters` 中当天 `agent.call` 次数统计，达到后不请求 Agent。
- 限额都在网关 / 助手层实时判断，修改环境变量后重启生效；不限制时保持默认 `0`。

## 审计与操作日志

- 始终开启，无需开关。每条记录进入 SHA-256 哈希链：`hash = sha256(JSON[prevHash, actor, action, target, detail, createdAt])`，首条 `prevHash = genesis`。
- 后台 **操作日志** 查看，右上角可一键校验并导出 CSV / JSONL；对应接口 `GET /api/logs`、`GET /api/audit/verify`、`GET /api/audit/export?format=jsonl|csv`；导出动作本身也写入链中（`audit.export`）。
- 脱敏：手机号、证件号、邮箱、链接、长数字、`sk-…` / `Bearer …` / `password=…` 等在入库前替换为 `<手机号>` 等占位符；错误信息经 `sanitizeError` 处理。详见 [security.md](security.md#审计与脱敏)。

## 水印与实例标识

- 每个部署首次启动生成 8 位 `instance_id`（`settings` 表）；`DISTRIBUTION_LABEL` 可选。
- 水印**默认关闭**：外发消息按原文发送；需要溯源时设 `WATERMARK=on`，每段外发消息末尾会以零宽字符附 `<instance_id>.<label 摘要>`（分段时已预留长度）。
- 响应头 `X-Claw-Instance`、概览 `instance`、后台侧栏与 Webhook 事件始终携带实例身份（无论水印开关）。

## 事件 Webhook

- 配置 `WEBHOOK_URL`（可选 `WEBHOOK_SECRET`）。事件：`user.bound`、`user.approved`、`user.revoked`、`user.restored`、`user.limit_reached`、`access.denied`、`quota.exceeded`。
- 请求头：`X-Claw-Event`、`X-Claw-Instance`、`X-Claw-Signature: sha256=<hmac-sha256(secret, rawBody)>`。
- 事件体：`{ "event": "...", "at": 1710000000000, "instance": "<实例标识>", "data": { ... } }`。
- 异步投递、不阻塞消息链路；失败只告警不重试，请以接口 / 日志对账。

## Docker 沙箱

- 仅作用于后台类型 `cli`、`runtime=custom` 的自定义命令，需要配置 `AGENT_SANDBOX_IMAGE` 且运行环境可用 `docker`。
- 每个用户每次调用启动一次性容器：`run --rm --cap-drop ALL --security-opt no-new-privileges --network none --read-only`，带内存 / CPU / PID 上限，只挂载该用户工作目录到 `/work`，不继承宿主机环境变量（只通过 `-e` 传 `CLAW_*`）。
- 镜像需自带 Agent 运行时与脚本；`bin` / `args` 按容器内路径填写。
- **Docker Compose 默认未挂载 `docker.sock`**（挂载等于把宿主机控制权交给容器）。若要在容器内再起沙箱容器，请自行评估后挂载；否则把服务直接跑在宿主机上。预设型 CLI（Claude Code / Codex / WorkBuddy）不接管。

## 启动日志

启动时会打印：管理后台地址、通道模式与已连接用户数、对外地址、数据目录、实例标识、外发水印状态；并在以下情况告警：未设置 `ADMIN_PASSWORD`（默认密码）、未设置 `SECRET_KEY`（使用 `data/.master.key`）、审计哈希链校验失败、用户数已达 `MAX_USERS` 上限。
