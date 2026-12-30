# API 一览

所有接口返回 JSON；`/api/*` 响应带 `Cache-Control: no-store`；所有响应带 `X-KaiQu-App: kaiqu` 与 `X-Claw-Instance: <实例标识>` 响应头。

## 公开接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/admin`、`/join` | 管理后台、移动端邀请开启页 |
| `GET` | `/healthz` | 健康与身份检查：`{ "ok": true, "app": "kaiqu", "instanceId": "...", "bootNonce": "..." }` |
| `GET` | `/api/join/invites/:code` | 落地页读取邀请信息（可用性、原因、通道模式、助手名称）；每 IP 10 分钟 120 次 |
| `POST` | `/api/join/:code/connect` | 为当前扫码用户发起微信 ClawBot 连接会话：`{ sessionId, mode, status, qrDataUrl, qrUrl, expiresAt, ... }`；每 IP 10 分钟 30 次 |
| `GET` | `/api/join/sessions/:sessionId` | 轮询连接与审核状态：`{ status, needVerifyCode, userStatus, outcome, reason, error, ... }`；每 IP 10 分钟 1200 次 |
| `POST` | `/api/join/sessions/:sessionId/verify` | 提交手机数字验证码 `{ code }`（`need_verifycode` 时使用） |
| `POST` | `/api/join/sessions/:sessionId/cancel` | 取消连接会话 |
| `POST` | `/api/join/sessions/:sessionId/mock-confirm` | 模拟通道下确认开启 `{ wechatUserId? }`（仅 mock 模式） |

公开接口先按 `code` / `sessionId` 格式校验（不合法直接 404，不消耗限流额度）。

## 管理端接口

需登录 Cookie；写操作需请求头 `X-Requested-With: claw-admin`。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/auth/status` | 检查是否已初始化管理员密码：`{ initialized, packaged }` |
| `POST` | `/api/auth/setup` | 首次设置管理员密码 `{ password }`（仅未初始化时可用，设置后自动登录） |
| `POST` | `/api/auth/login` | 登录 `{ password }`，写入 HttpOnly Cookie |
| `POST` | `/api/auth/logout` | 登出 |
| `GET` | `/api/auth/me` | 会话检查 |
| `POST` | `/api/auth/password` | 修改密码 `{ oldPassword, newPassword }`（≥ 8 位） |
| `GET` | `/api/overview` | 概览：`stats`、`bot`（多用户连接统计）、`instance`、`daily`、`recentUsers`、`recentLogs` |
| `GET` | `/api/users?status=&q=` | 用户列表（含每用户 `bot` 通道状态）与各状态计数 |
| `GET` | `/api/users/:id` | 用户详情 + `bot` 通道信息 + 最近 100 条会话 |
| `PATCH` | `/api/users/:id` | 修改 `displayName / role / note` |
| `POST` | `/api/users/:id/approve` | 通过申请 |
| `POST` | `/api/users/:id/revoke` | 移除权限 `{ reason? }`（即时生效） |
| `POST` | `/api/users/:id/restore` | 恢复权限 |
| `POST` | `/api/users/:id/disconnect` | 断开该用户的微信 ClawBot 连接并清除其凭证 |
| `DELETE` | `/api/users/:id` | 删除记录（仅非 active 用户；同时停止轮询并删除会话与通道记录） |
| `GET` | `/api/connect/sessions` | 近期直连扫码会话列表 `{ mode, items }`（实时状态、倒计时、超时报错） |
| `POST` | `/api/connect/qr` | 直接向微信申请一次性官方 ClawBot 二维码 `{ label?, autoApprove? }` → `{ session }`（无需公网地址） |
| `GET` | `/api/connect/sessions/:id` | 查询单个直连扫码会话状态 |
| `POST` | `/api/connect/sessions/:id/verify` | 提交手机数字验证码 `{ code }` |
| `POST` | `/api/connect/sessions/:id/cancel` | 取消等待中的扫码会话 |
| `POST` | `/api/connect/sessions/:id/mock-confirm` | 模拟模式下在后台一键模拟微信确认开启 |
| `GET` / `POST` | `/api/invites` | 邀请列表 / 创建邀请 `{ title, note, maxUses, expiresInHours, autoApprove }` |
| `GET` | `/api/invites/:id/qr` | 邀请二维码 PNG DataURL 与链接 |
| `POST` | `/api/invites/:id/revoke` | 作废邀请 |
| `DELETE` | `/api/invites/:id` | 删除邀请 |
| `GET` | `/api/agents/discover` | 探测本机已安装的 Claude Code / Codex / WorkBuddy 及全局 Agent / Profile |
| `GET` | `/api/agents/inspect-project?dir=` | 检查项目目录是否存在、`CLAUDE.md` / `AGENTS.md` 与项目内 Agent / Profile |
| `GET` | `/api/fs/dirs?dir=` | 列出子目录（供后台可视化选择项目文件夹） |
| `GET` / `POST` | `/api/agents` | 业务助手列表（Token 不回显，含 `hasToken`、`runtimeLabel`、`target`、`ready`）/ 接入 `{ name, description, type, config, enabled?, isDefault? }` |
| `PATCH` / `DELETE` | `/api/agents/:id` | 编辑（HTTP `config.token` 不传 = 保留旧值，空串 = 清除）/ 删除 |
| `POST` | `/api/agents/:id/default` | 设为默认业务助手 |
| `POST` | `/api/agents/:id/test` | 用模拟用户消息测试 `{ text? }` → `{ ok, replies?, error?, latencyMs }`（不计入用户额度） |
| `GET` | `/api/bot` | 通道汇总状态 `bot` + 所有用户通道列表 `channels` + 当前通道配置 `channelConfig` |
| `PATCH` | `/api/channel/config` | 后台实时切换通道模式（`mock` / `ilink`）与对外访问地址 `publicUrl`（免改 `.env`、免重启） |
| `POST` | `/api/system/shutdown` | 桌面独立发行版从后台优雅关闭服务 |
| `GET` / `PATCH` | `/api/settings` | 读取 / 修改助手名称与回复话术 |
| `GET` | `/api/logs?limit=&offset=` | 操作日志（含 `total`） |
| `GET` | `/api/audit/verify` | 重算并校验审计哈希链 → `{ ok, total, verified, brokenAt, head }` |
| `GET` | `/api/audit/export?format=jsonl\|csv` | 导出全量审计（含 `prevHash / hash`）；导出动作写入 `audit.export` |
| `POST` | `/api/mock/inbound` | 模拟用户发消息（仅 mock 模式）`{ wechatUserId, text }` → `{ outcome, replies, ... }` |

## 事件 Webhook（出站）

配置 `WEBHOOK_URL` / `WEBHOOK_SECRET` 后，平台会 `POST` 到该地址：

- 事件：`user.bound`、`user.approved`、`user.revoked`、`user.restored`、`user.limit_reached`、`access.denied`、`quota.exceeded`
- 请求头：`X-Claw-Event`、`X-Claw-Instance`、`X-Claw-Signature: sha256=<hmac-sha256(secret, rawBody)>`
- 请求体：

```json
{
  "event": "user.bound",
  "at": 1710000000000,
  "instance": "3f8a91c2",
  "data": { "userId": "u_xxx", "wechatUserId": "wx_xxx", "inviteId": "inv_xxx", "inviteTitle": "...", "autoApprove": true, "status": "active" }
}
```

验签请使用**原始请求体**计算 HMAC-SHA256；事件异步投递，失败仅记日志不重试。
