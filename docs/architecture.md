# 架构与数据

## 整体架构

```
                     ┌──────────────────────── 管理后台（Web） ────────────────────────┐
                     │  概览 / 用户管理 / 邀请与二维码 / 业务智能体 / 机器人通道 / 操作日志 │
                     └───────────────────────────────┬────────────────────────────────┘
                                                     │ /api/*
用户 A（自己的 ClawBot）──┐                 ┌────────▼─────────┐
用户 B（自己的 ClawBot）──┼─► 多用户 iLink ──►│  Express Web+API │
用户 C（自己的 ClawBot）──┘   独立 token 轮询 │  邀请扫码 / 鉴权  │
                     ▲                      └────────┬─────────┘
                     │ 走各自 token sendmessage      │
      ┌──────────────┴──────────────────┐            │
      │  ChannelManager（多用户通道池）  │            │
      │  每用户扫码接入 / 独立长轮询      │            │
      │  独立回复发送 / typing / 通知    │            │
      │  Mock 模拟通道                  │            │
      └──────────────┬──────────────────┘            │
                     │ 入站消息 (userId, text)       │
                     ▼                               ▼
      ┌──────────────────────────────────────────────────────────┐
      │                 Gateway（鉴权网关，逐用户串行）            │
      │  扫码准入校验 / 用户状态判定 / 限流 / 限额 / AI 调度        │
      └──────────────┬───────────────────────┬───────────────────┘
                     │ active                │ pending / revoked / 超限
                     ▼                       ▼
          ┌──────────────────┐     ┌──────────────────────────┐
          │   你的 AI 服务    │     │ 平台自动回复（话术可配）  │
          │ Agent Hub / 插件 │     │ 等待审核 / 已移除 / 限额  │
          └──────────────────┘     └──────────────────────────┘
                     │
                     ▼
          ┌──────────────────┐
          │ SQLite（单文件）  │ users / bot_accounts / invites / messages / audit_logs
          │                  │ usage_counters / settings / admins / agents …
          └──────────────────┘
```

## 目录结构

```
kaiqu/
├── src/
│   ├── server.js              # 启动入口：装配 Store / Gateway / Channel / Web
│   ├── config.js              # 环境变量与 .env 解析
│   ├── store.js               # SQLite 数据访问（node:sqlite，无原生依赖）
│   ├── gateway.js             # 鉴权网关：扫码准入、审核、放行、拒绝、限流、限额、会话记录
│   ├── auth.js                # 管理员密码哈希、会话 Cookie
│   ├── secrets.js             # 凭证加密（AES-256-GCM，主密钥来自 SECRET_KEY / data/.master.key）
│   ├── redact.js              # 审计日志脱敏、错误信息清洗
│   ├── watermark.js           # 外发消息隐形水印（实例标识 → 零宽字符）与提取
│   ├── templates.js           # 默认回复话术与占位符渲染
│   ├── util.js                # ID / 时间 / 随机码等工具
│   ├── webhook.js             # 出站事件 Webhook（HMAC-SHA256 签名）
│   ├── channel/
│   │   ├── ilink.js           # iLink HTTP 协议客户端
│   │   └── manager.js         # 多用户 ClawBot 连接池：每用户扫码接入、独立轮询、发送、模拟通道
│   ├── bot/
│   │   ├── index.js           # 业务机器人加载器（默认自动路由已配置的 AI 助手，未配时回退示例）
│   │   ├── agent-hub-bot.js   # 业务智能体路由：/助手 菜单、切换、新对话、额度、审计
│   │   └── demo-bot.js        # 示例规则机器人（尚未接入 AI 服务时的默认演示）
│   ├── agents/                # AI 服务接入层（不持有任何模型厂商 Key）
│   │   ├── index.js           # 运行时构建、就绪检测、沙箱判定、管理端序列化
│   │   ├── http.js            # HTTP 业务 Agent：按协议 POST JSON 并解析回复
│   │   ├── cli.js             # 本地 CLI：Claude Code / Codex / WorkBuddy 预设 + 自定义命令
│   │   ├── protocol.js        # 平台 ↔ 业务 Agent 协议 v1
│   │   ├── validate.js        # 后台配置校验（token 保留/清除、参数、沙箱等）
│   │   ├── sandbox.js         # 一次性 Docker 容器参数构造
│   │   └── errors.js          # 错误分类、Markdown→微信纯文本、截断
│   └── web/
│       ├── app.js             # Express 路由与 API
│       └── public/
│           ├── admin.html     # 管理后台
│           ├── console.css / console.js
│           └── join.html      # 移动端邀请开启页（自动拉起 / 识别微信 ClawBot）
├── scripts/
│   ├── seed-demo.mjs          # 一键生成演示数据（mock 模式）
│   └── agents/
│       ├── demo-http-agent.mjs  # 示例业务 Agent（HTTP 协议 v1）
│       └── demo-cli-agent.mjs   # 示例业务 Agent（自定义 CLI 命令）
├── deploy/production.env.example
├── docs/                      # 文档与界面截图（ui/）
├── Dockerfile / docker-compose.yml
└── test/                      # node:test 自动化测试
```

## 数据表

| 表 | 用途 |
| --- | --- |
| `users` | 用户档案：`wechat_user_id`（唯一）、状态 `pending/active/revoked`、角色、来源、备注、时间与消息计数 |
| `bot_accounts` | 每用户独立的微信 ClawBot 连接：`user_id`、`wechat_user_id`、`token`（AES-256-GCM 密文）、`base_url`、`ilink_bot_id`、`status`、`poll_cursor`、`last_poll_at`、`last_error` |
| `invites` | 邀请：`code`、名称/备注、使用上限、已用次数、`auto_approve`、`status`、过期时间 |
| `messages` | 按用户归档的会话记录（`in / out / system`），`kind` 区分聊天 / 平台话术；用于后台查看与 AI 上下文 |
| `audit_logs` | 管理员、系统、用户的关键动作审计，带 `prev_hash / hash` 哈希链 |
| `usage_counters` | 用量计数（业务助手每日调用次数，与审计解耦） |
| `settings` | 助手名称与各场景回复话术；`instance_id`（实例标识，首次启动生成）、`instance_label`（实例标签） |
| `admins` / `admin_sessions` | 管理员密码哈希（scrypt）与登录会话 |
| `agents` | 后台接入的 AI 服务：`name`、`description`、`type`（`http`/`cli`）、`config`（JSON：URL / 密文令牌或运行时/命令/参数/超时）、`enabled`、`is_default` |
| `agent_sessions` | 每用户 + 每业务助手的会话 ID（HTTP / 自定义 CLI 由平台生成；预设 CLI 使用工具返回的 session/thread id） |
| `user_prefs` | 用户偏好：`agent_current`（当前选中的助手）、`agent_reset_<助手ID>`（新对话时间点，用于截断历史） |

## 用户状态机

```
               邀请扫码开启（自动通过） / 管理员通过
   [新用户] ───────────────────────────────────► active ──管理员移除权限──► revoked
      │                                            ▲                          │
      │ 邀请扫码（人工审核） / 主动来信             │      管理员恢复权限       │
      ▼                                            │                          │
   pending ────────管理员通过──────────────────────┘◄─────────────────────────┘
      │
      └─ 管理员拒绝 → revoked（之后可恢复或删除）
```

- `revoked` 的微信再次扫描邀请二维码会被直接拒绝，不能通过新邀请重新激活。
- `active` 的用户如果微信凭证失效（`-14`）或被断开后重新扫描有效邀请码，会直接刷新凭证重连，不会重复消耗邀请名额。

## 每种消息的判定（`src/gateway.js`）

| 来消息的人 | 行为 |
| --- | --- |
| 未知微信 | 自动建档 `pending`；回复引导语（发「申请」则回复受理回执） |
| `pending` | 回复「等待管理员审核」；`申请` 回复已提交 |
| `revoked` | 直接拒绝并回复「访问权限已被移除」，写 `access.denied` 审计；**不会进入 AI 服务** |
| `active` | 先查每日额度 `DAILY_MESSAGE_LIMIT`，再交给 AI 服务；发送回复前再次确认仍为 `active` |

## 移除权限为什么「立即生效」

1. 没有内存白名单缓存：每条消息都实时查询 `users.status`。
2. AI 服务处理完成后、真正发消息前，`send()` 会再次查库确认 `active`；若处理期间被移除，回复被丢弃（`outcome = revoked_midflight`）。
3. 已 `revoked` 的微信再次扫邀请码会被直接拒绝，不能重新激活。
4. 移除时尝试用该用户最近 24 小时内的 `context_token` 立即通知对方；管理员也可随时点击「断开微信通道」彻底停掉该用户的轮询并清除其 `bot_token`。

## 角色与话术

- **角色**（用户管理 → 用户详情可修改）：`member` 普通用户、`vip` VIP 用户、`staff` 工作人员。角色传入 AI 上下文（`ctx.user.role / roleLabel`），可用于差异化服务。
- **回复话术**（机器人通道页可修改）：`bot_name`、`msg_welcome`、`msg_pending`、`msg_revoked`、`msg_unknown`、`msg_applied`、`msg_approved`、`msg_restored`、`msg_limit`、`msg_quota`，支持占位符 `{bot}`（助手名称）、`{name}`（用户昵称）、`{limit}`（限额）。

## 测试

```bash
npm test
```

使用 Node.js 内置 `node:test`（无外部依赖），覆盖：多用户扫码接入与独立轮询、权限实时拦截、HTTP API 全流程、业务 Agent 协议与 CLI 预设、凭证加密与审计脱敏、水印、限流、限额、审计哈希链校验与导出、Webhook、Docker 沙箱。分别位于 `test/gateway.test.js`、`api.test.js`、`ilink.test.js`、`agents.test.js`、`agents-api.test.js`、`security.test.js`、`ops.test.js`。
