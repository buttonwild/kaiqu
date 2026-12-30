# 开渠 KaiQu

### 一个二维码，让每个人开启自己的微信 ClawBot，连上你的 AI 服务。

**通道即产品。** 你把本机已经装好的 **Claude Code / Codex / WorkBuddy**（或自研 AI 接口）接进开渠，选好默认项目目录或 Agent，生成一个二维码发出去：对方用微信扫一下，开启**自己的**微信 ClawBot，确认后就能直接在微信里和你的 AI 对话——不装 App、不注册、不做小程序、不用复制绑定码。

每个人用自己的微信 ClawBot 通道，背后共用你的 AI 能力——上下文各自独立，管理员在后台随时审核、限额、停用或断开，全程留痕。

![开渠管理后台](docs/screenshots/ui/02-overview.png)

## 直接下载使用（推荐，无需安装 Node.js）

发行版为 **macOS** 与 **Windows** 提供独立可执行程序，**不需要安装 Node.js、不需要打开命令行、不需要手动编辑 `.env` 文件**：

| 系统 | 发行包 | 使用方式 |
| --- | --- | --- |
| **macOS**（Apple Silicon / Intel） | `kaiqu-v*-macos-arm64.zip` / `macos-x64.zip` | 解压后双击 **「开渠 KaiQu.app」**（首次提示未验证开发者时，右键 → 打开即可） |
| **Windows**（64 位） | `kaiqu-v*-windows-x64.zip` | 解压后双击 **`kaiqu.exe`** |

双击启动后会自动打开默认浏览器进入管理后台，全程点点点完成（**无需公网域名、无需局域网 IP、无需配置通道模式**）：

1. **首次设密码**：打开页面直接设置管理控制台密码，自动进入「业务智能体」页。
2. **一键对接 Claude Code / Codex**：系统会自动检测你电脑上已安装的 `Claude Code`、`Codex`、`WorkBuddy`——点一下「一键接入」，点击 **「选择文件夹」** 指定默认项目目录（自动识别 `CLAUDE.md` / `AGENTS.md` 和 `.claude/agents` / Codex Profile），或者填几句角色指令，勾选「设为默认助手」即可。
3. **直接生成微信官方 ClawBot 二维码**：切到 **「扫码接入」** 点一下 **「生成微信开启二维码」**——程序直接向微信申请一次性官方二维码（和官方 bot 一样纯出站通信，**不需要公网服务器**）。自己扫码、同事当面扫屏幕、或点「复制二维码图片 / 复制微信链接」发到微信让对方长按识别，点确认立刻就能在微信 ClawBot 里和你的 AI 对话；超时会自动报错提示重新生成，拉多人再点一次即可。

> 默认运行在独立高位端口 `18320`（`http://127.0.0.1:18320/admin`），默认启用真实微信 ClawBot 通道，内置 IPv4/IPv6 双栈端口探测、启动身份自检、遇占用自动避让与实例级 Cookie 隔离，不会与本机 Open WebUI（`3000`/`8080`）等服务冲突。需要退出时，在后台左侧栏底部点击 **「关闭开渠服务」** 即可。

## 它解决什么

| 传统方式 | 开渠 |
| --- | --- |
| 做 App / 小程序：开发、审核、上架，用户还得下载或搜索 | **一个二维码**：微信扫一下 → 进入微信 ClawBot 开启页点确认 → 直接开聊 |
| 想把本机 Claude Code / Codex 的某个项目共享给同事或客户，没入口 | 后台可视化选择**默认项目目录**与 **Agent / Profile**，一个工具可配多套项目随时切换 |
| 大家共用一个 bot 容易串上下文、也不方便收回权限 | 每人独立通道、独立会话、独立限额；移除权限后，下一条消息立刻被拒 |
| 出了事查不到谁问过什么、管理员做过什么 | 操作全程留痕、防篡改，后台一键校验并导出 |

## 界面预览

**业务智能体** — 一键接入 Claude Code / Codex，选择默认项目文件夹与 Agent，在线测试

![业务智能体](docs/screenshots/ui/18-agents.png)

**用户管理** — 筛选、审核、查看每个用户的 ClawBot 通道状态与会话记录、一键移除权限或断开通道

![用户管理](docs/screenshots/ui/03-users.png)

## 接入你的 AI 服务与指定默认项目 / Agent

| 方式 | 怎么指定默认项目与 Agent |
| --- | --- |
| **Claude Code** | 后台点「选择文件夹」指定默认项目（自动读取 `CLAUDE.md`，默认给只读权限）；在「指定 Agent」直接点选扫描出来的 `.claude/agents/*.md`，或写一段角色指令；勾选「设为默认助手」 |
| **Codex** | 指定默认项目目录（自动读取 `AGENTS.md`，默认 `read-only` 沙箱）；在「指定 Profile」点选 `~/.codex/config.toml` 中的 profile，或写角色指令；勾选「设为默认助手」 |
| **WorkBuddy** | 同上，支持默认项目目录、Agent 与角色指令 |
| **HTTP 接口 / 自定义脚本** | 后台填接口地址（Dify / Coze / FastGPT / 自研服务）或本机脚本，勾选「设为默认助手」 |

如果你有多个项目或多个不同角色的 Agent，可以分别建多张卡片，把最常用的那张点 **「设为默认」**，用户在微信里发 `/助手` 就能查看并自由切换。详见 **[docs/agents.md](docs/agents.md)**。

## 治理能力

- **限额**：可设置总人数上限、每人每天的消息数与助手调用次数，超出自动拦截并提示。
- **留痕**：审批、接入、停用、调用与通道异常全程记录并防篡改；后台「操作日志」右上角可一键校验并导出。
- **溯源**：支持给外发消息加隐形水印（默认关闭，有需要再开）。
- **通知与隔离**：接入、审核、停用等事件可推送到你的业务系统；自定义脚本可放进一次性容器执行。

## 从源码运行与自行打包（开发者）

```bash
npm install
npm start                # 启动本地服务（需要 Node.js ≥ 22.13）
```

打包独立免 Node 发行版（输出到 `dist/release/`）：

```bash
npm run build:mac        # 打包 macOS 独立版（Apple Silicon + Intel）
npm run build:win        # 打包 Windows 64 位独立版（kaiqu.exe）
npm run build:release    # 一次打包 Mac + Windows 全部发行包
```

## 文档

| 文档 | 内容 |
| --- | --- |
| [docs/architecture.md](docs/architecture.md) | 整体架构、目录结构、数据表、用户状态机、多用户通道模型、测试 |
| [docs/channel-ilink.md](docs/channel-ilink.md) | 微信 ClawBot 多用户接入流程、通道边界、验证码与排查 |
| [docs/agents.md](docs/agents.md) | 对接 Claude Code / Codex / WorkBuddy（默认项目、Agent/Profile、角色指令）与 HTTP 协议 |
| [docs/configuration.md](docs/configuration.md) | 全部环境变量，以及限额、日志/审计、水印、通知、沙箱配置 |
| [docs/security.md](docs/security.md) | 凭证加密、审计哈希链与脱敏、水印、限流、生产建议 |
| [docs/api.md](docs/api.md) | 公开接口、管理端接口、事件通知 |
| [docs/deployment.md](docs/deployment.md) | Mac / Windows 独立打包与发版、Docker / 反代部署、备份升级、排查 |

## 通道边界

每个用户通过你的邀请码开启自己的微信 ClawBot 并接入平台。微信 ClawBot 仅支持一对一私聊，且必须先收到用户消息才能回复（不支持无触发主动群发）；用户本人微信能否开启 ClawBot 取决于微信侧的插件开放情况。将来要接入企业微信、公众号等入口，只需在 `src/channel/` 扩展通道层，AI 服务与管理后台无需改动。详见 [docs/channel-ilink.md](docs/channel-ilink.md)。

## License

本项目代码可自由用于你的业务集成。iLink 协议细节参考腾讯 MIT 许可的 `@tencent-weixin/openclaw-weixin` 公开实现；「微信」「ClawBot」等归腾讯所有，使用请遵守微信相关条款与平台规则。
