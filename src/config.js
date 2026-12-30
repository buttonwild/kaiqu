import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { clampInt } from './util.js';
import { defaultDataDir, isPackaged } from './runtime.js';

function resolveRoot() {
  if (isPackaged()) return path.dirname(process.execPath);
  if (typeof __dirname === 'string') return path.resolve(__dirname, '..');
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
}

export const ROOT = resolveRoot();
export const DEFAULT_PORT = 18320;

/** 读取根目录（或可执行文件同级目录）下的 .env（不覆盖已存在的环境变量）。 */
export function loadDotEnv(file = path.join(ROOT, '.env')) {
  if (!fs.existsSync(file)) return;
  let content = '';
  try {
    content = fs.readFileSync(file, 'utf8');
  } catch {
    return;
  }
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    let value = line.slice(idx + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

export function loadConfig(env = process.env) {
  const packaged = isPackaged();
  const port = clampInt(env.PORT, 1, 65535, DEFAULT_PORT);
  const dataDir = env.DATA_DIR ? path.resolve(ROOT, env.DATA_DIR) : defaultDataDir(ROOT);
  const channelMode = String(env.CHANNEL_MODE || 'ilink').trim().toLowerCase() === 'mock' ? 'mock' : 'ilink';
  const publicUrl = String(env.PUBLIC_URL || `http://127.0.0.1:${port}`).replace(/\/+$/, '');
  const adminPasswordProvided = Boolean(env.ADMIN_PASSWORD && String(env.ADMIN_PASSWORD).trim());
  const adminPassword = adminPasswordProvided ? String(env.ADMIN_PASSWORD) : 'admin123';
  const noOpenArg = Array.isArray(process.argv) && process.argv.includes('--no-open');
  const openBrowser =
    !noOpenArg &&
    (env.OPEN_BROWSER !== undefined
      ? ['1', 'true', 'yes', 'on'].includes(String(env.OPEN_BROWSER).trim().toLowerCase())
      : packaged);

  return {
    rootDir: ROOT,
    packaged,
    openBrowser,
    port,
    explicitPort: env.PORT !== undefined && String(env.PORT).trim() !== '',
    host: env.HOST || '0.0.0.0',
    dataDir,
    dbPath: env.DB_PATH ? path.resolve(ROOT, env.DB_PATH) : path.join(dataDir, 'platform.db'),
    channelMode,
    explicitChannelMode: env.CHANNEL_MODE !== undefined && String(env.CHANNEL_MODE).trim() !== '',
    ilinkBaseUrl: String(env.ILINK_BASE_URL || 'https://ilinkai.weixin.qq.com').replace(/\/+$/, ''),
    publicUrl,
    explicitPublicUrl: env.PUBLIC_URL !== undefined && String(env.PUBLIC_URL).trim() !== '',
    adminPassword,
    adminPasswordProvided,
    adminUsingDefaultPassword: !adminPasswordProvided,
    sessionTtlMs: 7 * 24 * 60 * 60 * 1000,
    connectTtlMs: clampInt(env.CONNECT_TTL_MS, 60 * 1000, 30 * 60 * 1000, 5 * 60 * 1000),
    rateLimitPerMinute: clampInt(env.RATE_LIMIT_PER_MINUTE, 1, 600, 20),
    loginPollMs: clampInt(env.LOGIN_POLL_MS, 10, 10000, 700),
    contextTokenTtlMs: 24 * 60 * 60 * 1000,
    botPlugin: env.BOT_PLUGIN || null,
    // 静态凭证加密主密钥（留空则使用 data/.master.key，首次启动自动生成）
    secretKey: env.SECRET_KEY ? String(env.SECRET_KEY) : '',
    // 外发消息隐形水印（默认关闭；WATERMARK=on 开启）
    watermarkEnabled: ['on', '1', 'true'].includes(String(env.WATERMARK ?? '').trim().toLowerCase()),
    // 实例/渠道标签：写入实例身份，摘要后进入水印，用于定位泄露来自哪个渠道
    distributionLabel: String(env.DISTRIBUTION_LABEL || '').trim().slice(0, 40),
    // 可选治理限额（普通配置，0 = 不限）
    maxUsers: clampInt(env.MAX_USERS, 0, 1000000, 0),
    dailyMessageLimit: clampInt(env.DAILY_MESSAGE_LIMIT, 0, 1000000, 0),
    // 出站事件 Webhook（用户接入/审核/移除/配额用尽等），HMAC-SHA256 签名
    webhookUrl: env.WEBHOOK_URL ? String(env.WEBHOOK_URL).trim() : '',
    webhookSecret: env.WEBHOOK_SECRET ? String(env.WEBHOOK_SECRET) : '',
    agentHub: {
      dailyLimit: clampInt(env.AGENT_DAILY_LIMIT, 0, 100000, 200),
      maxReplyChars: clampInt(env.AGENT_MAX_REPLY_CHARS, 200, 8000, 3500),
      historyLimit: clampInt(env.AGENT_HISTORY_MESSAGES, 2, 40, 12),
      workspaceDir: env.AGENT_WORKSPACE_DIR
        ? path.resolve(ROOT, env.AGENT_WORKSPACE_DIR)
        : path.join(dataDir, 'agent-workspaces'),
      // 可选：自定义 CLI 业务 Agent 放进一次性 Docker 容器执行（需本机可用 docker）
      sandboxImage: env.AGENT_SANDBOX_IMAGE ? String(env.AGENT_SANDBOX_IMAGE).trim() : ''
    }
  };
}
