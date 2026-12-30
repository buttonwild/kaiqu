# 接入你的 AI 服务：业务智能体与自定义插件

平台不做模型调用、不保存任何模型厂商 API Key。模型、登录态与凭证留在你已经配置好的工具 / Agent 里；平台只做**微信 ClawBot 入口 + 多用户鉴权 + 会话隔离 + 审计**。

```
用户 A（自己的 ClawBot）─┐
用户 B（自己的 ClawBot）─┼─► 多用户 iLink ─► Gateway（鉴权 / 限流 / 限额）─► 默认智能路由
用户 C（自己的 ClawBot）─┘                                                   ├─ 业务智能体（后台配置即生效）
                                                                            │    ├─ HTTP 业务 Agent
                                                                            │    ├─ 本地 CLI · Claude Code / Codex / WorkBuddy
                                                                            │    └─ 本地 CLI · 自定义命令
                                                                            └─ 自定义 JS 插件（BOT_PLUGIN）
```

## 1. 后台直接接入 AI 服务（推荐，无需改 `.env`）

默认情况下，只要你在管理后台 **业务智能体** 页面接入并启用了任意一个助手，平台会自动把所有已授权用户的消息转发给它；尚未配置任何助手时，则先使用内置示例机器人（`src/bot/demo-bot.js`）回复菜单演示。

### 三种接入方式

| 方式 | 适用场景 | 平台怎么调 | 你要准备的 |
| --- | --- | --- | --- |
| **HTTP 接口** | 自研 Agent 服务、Dify / Coze / FastGPT、任何已部署的 AI 服务 | 按协议 POST JSON，读取 JSON / 纯文本回复 | 一个 HTTP 地址（可选 Bearer Token） |
| **本地 CLI · AI 工具预设** | 服务器上已经配置 / 登录好的 Claude Code、Codex、WorkBuddy | `claude -p`、`codex exec`、`codebuddy -p` 无头模式 | 服务器上对应 CLI 可用且已登录 |
| **本地 CLI · 自定义命令** | 自己写好的业务 Agent 脚本 / 可执行程序 | 传参 + `CLAW_*` 环境变量，stdout 即回复 | 一个可执行命令（如 `node /opt/agents/ticket.mjs`） |

### 在后台管理

- 点击「接入业务助手」，选择类型并填写表单；卡片展示类型、目标地址 / 命令、默认标记以及「本机未找到命令」的就绪提示。
- 每张卡片支持 **测试**（发一条模拟消息，直接看到回复 / 错误与耗时，不会发到微信，也不计入用户额度）、**编辑**、**设为默认**、**停用 / 启用**、**删除**。
- HTTP 访问令牌只保存在服务端（加密落盘），列表与接口响应只返回 `hasToken`，不回显明文；编辑时留空表示保持原令牌。
- CLI 工具通过 `PATH` 查找可执行文件；未安装时卡片提示「本机未找到命令」，不影响其他助手。

### HTTP 业务 Agent 协议（v1）

平台 → 你的 Agent（`POST`，`Content-Type: application/json`；如配置了令牌会带 `Authorization: Bearer <token>`）：

```json
{
  "version": 1,
  "agent": { "id": "agt_xxx", "name": "客服助手" },
  "sessionId": "as_xxx",
  "user": { "id": "u_xxx", "name": "林晓", "role": "vip" },
  "message": { "text": "帮我查一下订单", "messageId": "m_xxx" },
  "history": [
    { "role": "user", "content": "上一句用户消息" },
    { "role": "assistant", "content": "上一句助手回复" }
  ]
}
```

- `user.id` 是平台用户 ID，`role` 为 `member / vip / staff`；**微信原始 ID 不会发送给 Agent**。
- `sessionId` 按「用户 + 助手」生成并保持不变（`新对话` 后更换）。如果你的 Agent 自己管理会话，可在响应里返回 `sessionId` 覆盖，平台会持久化并在下次请求带回。
- `history` 只包含该用户与业务助手的真实对话：平台欢迎语 / 提示、`/助手` 等指令以及「新对话」之前的内容都会被过滤；默认最近 12 条（`AGENT_HISTORY_MESSAGES`）。

你的 Agent 返回（HTTP 200，任选一种）：

```json
{ "reply": "订单 #SF20261229001 已发货，预计明天送达。" }
{ "replies": ["第一条", "第二条"] }
{ "answer": "..." }  /  { "text": "..." }  /  { "output": "..." }  /  { "content": "..." }  /
{ "message": "..." }  /  { "choices": [{ "message": { "content": "..." } }] }
```

也接受纯文本响应；需要自管会话时附带 `"sessionId": "..."`。失败约定：返回非 2xx（错误信息取 `error` / `error.message` / `message`），或 200 返回 `{"error": "..."}` / `{"success": false, "message": "..."}`。平台会把失败原因写入 `agent.error` 审计日志，并给用户友好提示（不暴露令牌与堆栈）。

> 示例：`node scripts/agents/demo-http-agent.mjs` 在 `http://127.0.0.1:8787/chat` 启动一个售后助手（支持 `AGENT_TOKEN` 鉴权）。

### 本地 CLI · 已配置好的 AI 工具（指定默认项目与 Agent）

在后台 **业务智能体** 页点击「一键接入」对应的工具，即可可视化配置：

- **默认项目目录（`projectDir`）**：点击「选择文件夹」选中你的项目目录（支持 Mac 与 Windows 盘符，无需手打路径）。设置后工具会在该项目目录运行，自动读取 `CLAUDE.md` / `AGENTS.md` 与项目内资料；不填则默认落在按用户隔离的空白工作目录。
- **指定 Agent / Profile（`agentName`）**：页面会自动扫描项目与全局可用的 Agent（Claude Code 扫描 `.claude/agents/*.md` 与 `~/.claude/agents/*.md`；Codex 扫描 `.codex/config.toml` 与 `~/.codex/config.toml` 的 `[profiles.*]`），点击标签即可选中。
- **自定义角色指令（`systemPrompt`）**：不想写配置文件时，直接填几句话定义角色和边界（Claude Code / WorkBuddy 走 `--append-system-prompt`，Codex 走 `-c developer_instructions=...`）。
- **设为默认助手**：同一工具可建多个助手卡片（对应不同项目目录或不同 Agent），把主项目卡片勾选「设为默认」，用户扫码后默认直接连它，也可发 `/助手` 切换其他项目。

| 预设 | 实际命令 | 默认安全参数 | 续聊方式 | 说明 |
| --- | --- | --- | --- | --- |
| **Claude Code** | `claude -p <消息> --output-format json`（支持 `--agent`、`--append-system-prompt`） | 未设项目目录时 `--tools ""`；设了项目目录时默认 `--tools Read,Glob,Grep`（可在后台切换权限模式） | `--resume <session_id>` | 自动读取默认项目目录的 `CLAUDE.md`；会话失效自动新开会话重试一次 |
| **Codex** | `codex exec --json --sandbox read-only -C <项目或工作目录> <消息>`（支持 `-p <profile>`、`-c developer_instructions=...`） | 默认 `read-only` 沙箱 | `codex exec resume <thread_id> ... --json` | 自动读取默认项目目录的 `AGENTS.md`；解析 JSONL 事件流 |
| **WorkBuddy** | `codebuddy -p <消息> --output-format json`（别名 `cbc`，支持 `--agent`、`--append-system-prompt`） | 不传 `-y`（需要授权的文件 / 命令操作会被权限拦截） | `--resume <session_id>` | 走官方 WorkBuddy Code CLI 与你的登录态，不读取桌面端登录凭证 |

- **跨平台自动查找**：已兼容 macOS 双击 `.app` 启动（自动补全 Homebrew / `~/.local/bin` / nvm 等常见路径）与 Windows 下 npm 全局安装的 `.cmd` / `.exe` 包装脚本。
- **本机前置**：以上命令必须已在当前电脑登录可用（Claude Code：`claude`；Codex：`codex login` 或 `CODEX_API_KEY`；WorkBuddy：`codebuddy` 登录或 `CODEBUDDY_API_KEY`）。
- 需要放开写文件 / 执行命令能力时：Codex 可把沙箱改为 `workspace-write`；Claude Code 可把工具权限改为「完整工具权限」。**请先做好目录与权限隔离，并只对可信用户开放。**

### 本地 CLI · 自定义命令

在后台选择「自定义命令 / 脚本」，填写 **可执行命令** 与 **参数**：

- 参数用空格分隔（API 里也可直接传数组）；`{prompt}` 会被替换为本次用户消息，不写 `{prompt}` 时消息自动追加为最后一个参数。
- 工作目录：`data/agent-workspaces/<助手ID>/<用户ID>/`（按用户隔离状态文件）。
- 环境变量：

| 变量 | 含义 |
| --- | --- |
| `CLAW_AGENT_ID` / `CLAW_AGENT_NAME` | 当前业务助手 |
| `CLAW_SESSION_ID` | 平台按「用户 + 助手」生成并保持的会话 ID（`新对话` 后更换） |
| `CLAW_USER_ID` / `CLAW_USER_NAME` / `CLAW_USER_ROLE` | 已通过鉴权的平台用户 |
| `CLAW_MESSAGE_ID` | 本次消息 ID（可空） |
| `CLAW_HISTORY_JSON` | 最近对话历史 JSON 数组（已过滤指令与平台话术） |

- 输出：`纯文本` 模式 stdout 整体即回复；`JSON` 模式输出 `{"reply":"..."}` 或 `{"replies":[...]}`（可带 `sessionId` 覆盖平台会话 ID）。
- 退出码非 0 视为失败，stderr 摘要会写入 `agent.error`。
- 示例：后台配置命令 `node`、参数 `/项目绝对路径/scripts/agents/demo-cli-agent.mjs --json`、输出格式 `JSON`。
- **可选 Docker 沙箱**：配置 `AGENT_SANDBOX_IMAGE` 后，自定义命令会放进一次性容器执行（`--rm --cap-drop ALL --network none --read-only`，只挂载该用户工作目录，只通过 `-e` 传 `CLAW_*`）。详见 [configuration.md](configuration.md#docker-沙箱)。

### 微信里的使用指令

| 发送内容 | 作用 |
| --- | --- |
| `/助手`、`/ai`、`/agent`、`业务助手` | 查看已接入的业务助手列表（序号、简介、当前 / 默认标记） |
| 直接发送消息 | 交给当前选中的业务助手处理 |
| `切换 2`、`/助手 2`、`切换客服助手` | 切换当前助手 |
| `用客服助手 帮我查订单`、`@2 你好`、`/助手 2 你好` | 切换并立即把后面的问题发给该助手（纯数字序号需用 `/助手 2`、`切换 2`、`@2`） |
| `新对话`、`/助手 reset`、`/ai reset` | 清空当前助手的会话与上下文 |
| `/助手 状态`、`/ai 状态` | 当前助手、可用列表、今日调用次数、当前会话 ID |

### 会话、隔离、额度与审计

- **按用户隔离**：当前助手选择（`user_prefs.agent_current`）、每用户 + 每助手的会话 ID（`agent_sessions`）、CLI 工作目录全部按平台用户隔离；`ctx.history` 只含本人消息。
- **每日额度**：`AGENT_DAILY_LIMIT`（默认 200，`0` 不限）按用户统计 `usage_counters` 中的 `agent.call` 次数；达到上限后直接拒绝且不调用 Agent；切换、菜单、新对话等指令不消耗额度。
- **审计**：`agent.call`（助手名称、类型、耗时）、`agent.error`（失败摘要）、`agent.create / update / default / delete / test` 均写入操作日志。
- **回复处理**：Markdown 自动转为微信纯文本，超长按 `AGENT_MAX_REPLY_CHARS` 截断，通道再按 1800 字分段；支持一次返回多条；调用前触发「正在输入」。
- **当前范围**：转发文本消息（语音使用微信转写文本；图片 / 文件 / 视频以占位符转发）；HTTP Agent 为同步请求-响应并受超时限制，暂不支持异步回调推送。

### 安全与边界

- 平台不持有任何模型厂商 API Key；HTTP Agent 的访问令牌只存服务端（加密落盘），接口响应、日志与用户回复都不出现明文。
- CLI 预设默认只做纯对话：Claude Code `--tools ""`、WorkBuddy 不传 `-y`、Codex `read-only` 沙箱。放开前请先做容器 / 低权限用户隔离。
- 未授权用户不会触达 Agent：`pending / revoked` 在 Gateway 被拦截；移除权限后处理中尚未发出的回复也会被丢弃。
- 数据告知：发往 Agent 的用户消息（平台用户 ID、昵称、角色、消息与历史）请按你的隐私政策告知用户。

## 2. 自定义 JS 插件（`BOT_PLUGIN`）

如果你想直接在平台进程内写业务逻辑，而不是通过 HTTP / CLI 转发，可以编写一个自定义 JS 模块：

1. 新建 `bots/my-bot.js`：

```js
export default {
  id: 'my-bot',
  name: '我的 AI 助手',

  /**
   * @param {object} ctx
   * @param {string} ctx.text        用户发来的文本（语音为转写文本；图片/文件为 [图片]/[文件] 占位）
   * @param {object} ctx.user        已通过鉴权的用户 { id, displayName, role, roleLabel, status, note, messageCount, ... }
   * @param {Array}  ctx.history     最近 12 条会话 { direction: 'in'|'out'|'system', content, createdAt }
   * @param {object} ctx.bot         { name }
   * @param {object} ctx.platform    { now() }
   * @param {Function} ctx.reply     需要分多条发送时调用 await ctx.reply('...')
   * @returns {Promise<string|string[]|void>} 返回字符串（或字符串数组）即作为回复发送
   */
  async handle(ctx) {
    return `你好 ${ctx.user.displayName}，收到：${ctx.text}`;
  }
};
```

2. 在 `.env` 中配置：`BOT_PLUGIN=./bots/my-bot.js`（相对项目根目录），重启服务即可。需要访问数据库的插件可导出工厂函数 `export function createBot({ store, config, logger }) { return bot; }`。
