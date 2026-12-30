# 安全设计

## 凭证与密钥

- **明文不落盘**：每个用户的微信 ClawBot 凭证（`bot_accounts.token`）与业务 Agent 访问令牌（`agents.config.token`）均使用 AES-256-GCM 加密入库（`enc:v1:<iv>.<tag>.<ciphertext>`），读出时解密；旧库中的明文凭证启动时自动原地迁移为密文。
- **主密钥**：优先取 `SECRET_KEY`（放环境变量或密钥管理，推荐）；未设置时在 `data/.master.key` 自动生成随机密钥（`0600`）。数据库文件被单独拿走时，凭证只是密文；主密钥丢失 / 变更只会导致凭证无法解密，不会泄漏明文。
- **密钥不匹配不崩**：`SECRET_KEY` 与库中密文不匹配时，读出的 `token` 为 `null` 并在 `lastError` 给出「凭证无法解密」提示，不影响进程运行。
- **令牌不回显**：管理接口只返回 `hasToken`；页面与接口都不输出明文令牌；任何 `bot_accounts.token` 都不出现在 API 响应中。

## 审计与脱敏

- **操作日志始终开启**：管理员登录 / 改密、邀请创建 / 作废 / 删除、用户扫码接入 / 通过 / 拒绝 / 移除 / 恢复 / 修改 / 删除、通道连接 / 断开 / 凭证失效 / 轮询异常、`access.denied`、`quota.exceeded`、`limit.reached`、业务助手接入 / 编辑 / 测试 / 设默认 / 删除、`agent.call`、`agent.error`、`audit.export` 等。
- **哈希链**：每条记录 `hash = sha256(JSON[prevHash, actor, action, target, detail, createdAt])`，`prevHash` 为上一条的 `hash`，首条为 `genesis`。删改任意一条（或插入、重排）都会让从该条起的所有校验失败。
- **校验与导出**：后台「操作日志」右上角可一键校验和导出 CSV / JSONL；对应 `GET /api/audit/verify` 与 `GET /api/audit/export?format=jsonl|csv`。启动时也会校验一次，链断会在启动日志告警。已有哈希的记录不会自动回写。
- **日志最小化**：新用户的 `user.request` 只记「脱敏后的短预览（≤24 字）」；手机号 → `<手机号>`、证件号 → `<证件号>`、邮箱 → `<邮箱>`、链接 → `<链接>`、长数字 → `<长数字>`、`sk-…` / `Bearer …` / `password=…` / `api_key=…` → `<凭证>`。
- **错误信息脱敏**：`bot.error`、`agent.error`、`agent.test` 的失败详情，通道 `lastError` 与轮询错误日志统一经 `sanitizeError`（去换行、去 URL 查询串、抹掉令牌）后再落库 / 展示。
- **发送失败不落原文**：回复发送失败时，消息表只写 `[发送失败] 回复未送达（N 字，内容不记录）`，不把回复原文二次写进系统消息。
- **会话原文仍在 `messages` 表**：仅管理员在后台「用户详情」可见，受登录态保护。

## 外发水印与实例标识

- 每个部署首次启动生成 8 位 `instance_id`（`settings` 表），可另设 `DISTRIBUTION_LABEL`（渠道标签，≤40 字）。二者构成实例身份：`X-Claw-Instance` 响应头、`/api/overview` 的 `instance`、后台侧栏底部、启动日志、Webhook 事件体。
- **隐形水印（默认关闭）**：设 `WATERMARK=on` 后，`ChannelManager.sendText` 在每段外发消息末尾追加零宽字符编码（`<instance_id>.<label 摘要>`）；编码表刻意避开 ZWJ，不破坏 👨‍👩‍👧 等 emoji 组合；分段时为水印预留长度，单条仍不超过 1800 字。`extractWatermark()` 可还原标签，`stripWatermark()` 还原正文。
- 默认不加水印，避免每条消息夹带不可见字符；需要溯源时再显式开启。

## 鉴权与限流

- **管理员密码**：scrypt（随机盐）哈希入库；会话为 32 字节随机 Token，HttpOnly + SameSite=Lax Cookie，HTTPS 下自动加 `Secure`。
- **CSRF 防护**：管理端所有写操作要求自定义请求头 `X-Requested-With: claw-admin`（跨站表单无法附带）。
- **限流**：
  - 登录失败：每 IP 10 分钟最多 8 次；
  - 发起连接 / 提交验证码：每 IP 10 分钟最多 30 次；
  - 邀请信息查询：每 IP 10 分钟 120 次；连接状态轮询：每 IP 10 分钟 1200 次；
  - 入站消息：每用户每分钟最多 `RATE_LIMIT_PER_MINUTE` 条。
- **授权**：用户必须通过有效邀请完成微信 ClawBot 开启（或经管理员审核通过）才能进入 `active`；已移除权限（`revoked`）的用户即使再次扫描有效邀请码也会被拒绝。
- **其他**：参数化 SQL；后台 / 落地页输出全部 HTML 转义；数据库文件 `0600`、数据目录 `0700`；公开接口先校验 `code` / `sessionId` 格式再计限流；`/api/*` 响应 `Cache-Control: no-store`。

## 生产建议

- 放在 HTTPS 反向代理后（识别 `X-Forwarded-Proto`）；`ADMIN_PASSWORD` 使用强密码；`PUBLIC_URL` 使用公网 HTTPS 域名。
- 限制管理后台访问来源（IP 白名单 / VPN）。
- `SECRET_KEY` 放环境变量 / 密钥管理，且**不要与数据库备份放在一起**——放一起等于没加密。换主密钥后需要用户重新扫码连接并重填 Agent 令牌。
- 定期调用 `/api/audit/verify`（或在后台点击校验）确认哈希链未被破坏；把 `GET /api/audit/export` 接入你的归档系统。
- 对外发布业务 Agent 前确认：CLI 预设保持默认安全参数；打开沙箱时不要给容器额外权限；自定义 CLI Agent 的脚本自行校验输入。
