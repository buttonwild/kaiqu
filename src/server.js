import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, loadDotEnv } from './config.js';
import { initAdminPassword } from './auth.js';
import { Store } from './store.js';
import { createSecretBox } from './secrets.js';
import { resolveWatermarkTag } from './watermark.js';
import { loadBotHandler } from './bot/index.js';
import { Gateway } from './gateway.js';
import { ChannelManager } from './channel/manager.js';
import { createWebApp } from './web/app.js';
import { listenSafely, openInBrowser, verifyKaiQuHealth } from './runtime.js';

loadDotEnv();
const config = loadConfig();
const logger = console;

const runtimeFile = path.join(config.dataDir, '.runtime.json');

/**
 * 桌面发行版单实例检测：
 * 必须严格校验 /healthz 返回的 app='kaiqu'、instanceId 与 bootNonce，
 * 避免旧 .runtime.json 指向的端口已被 Open WebUI 等其他本地服务占用时误打开错误页面。
 */
async function checkExistingInstance() {
  if (!config.packaged) return false;
  if (!fs.existsSync(runtimeFile)) return false;
  try {
    const info = JSON.parse(fs.readFileSync(runtimeFile, 'utf8'));
    if (info?.port && info?.bootNonce) {
      const check = await verifyKaiQuHealth({
        host: '127.0.0.1',
        port: info.port,
        bootNonce: info.bootNonce,
        instanceId: info.instanceId || '',
        timeoutMs: 1200
      });
      if (check.status === 'match') {
        const url = `http://127.0.0.1:${info.port}/admin`;
        console.log(`开渠已在运行中：${url}`);
        if (config.openBrowser) openInBrowser(url);
        return true;
      }
    }
  } catch {
    /* 旧实例已退出或记录损坏 */
  }
  try {
    fs.unlinkSync(runtimeFile);
  } catch {
    /* ignore */
  }
  return false;
}

async function main() {
  if (await checkExistingInstance()) return;

  const secretBox = createSecretBox({
    key: config.secretKey,
    keyFile: path.join(config.dataDir, '.master.key')
  });
  const store = new Store(config.dbPath, { secretBox });
  if (config.distributionLabel) store.setSetting('instance_label', config.distributionLabel);
  initAdminPassword(store, config);

  // 若环境变量未强制指定，则优先采用用户在管理后台保存的通道模式与对外地址（实现零 .env 配置）
  if (!config.explicitChannelMode) {
    const savedMode = store.getSetting('channel_mode', '');
    if (savedMode === 'ilink' || savedMode === 'mock') config.channelMode = savedMode;
  }
  if (!config.explicitPublicUrl) {
    const savedUrl = store.getSetting('public_url', '');
    if (savedUrl) config.publicUrl = savedUrl.replace(/\/+$/, '');
  }

  const auditChain = store.verifyAuditChain();
  const handler = await loadBotHandler(config, logger, { store });
  const gateway = new Gateway({ store, handler, config, logger });

  const channel = new ChannelManager({ store, config, logger });
  channel.setInboundHandler((envelope) => gateway.handleInbound(envelope));
  channel.setConnectHandler((info) => gateway.completeConnect(info));

  const bootNonce = crypto.randomBytes(12).toString('hex');
  const instanceId = store.getInstance().id;
  let shutdownFn = null;
  const app = createWebApp({
    store,
    config,
    channel,
    gateway,
    logger,
    bootNonce,
    onShutdown: () => shutdownFn?.('WEB_UI')
  });
  channel.init();

  const initialPort = config.port;
  const { server, port, shifted } = await listenSafely(app, {
    startPort: initialPort,
    host: config.host,
    allowFallback: !config.explicitPort,
    maxScan: 50,
    bootNonce,
    instanceId
  });
  config.port = port;
  if (!config.explicitPublicUrl && !store.getSetting('public_url', '')) {
    config.publicUrl = `http://127.0.0.1:${port}`;
  }

  try {
    fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      runtimeFile,
      JSON.stringify({ pid: process.pid, port, instanceId, bootNonce, startedAt: Date.now() }),
      { mode: 0o600 }
    );
  } catch {
    /* ignore */
  }

  // 使用 127.0.0.1 而非 localhost：避免 IPv6 (::1) 抢占，也彻底避开 localhost 上残留的 PWA Service Worker 与其他应用 Cookie
  const local = `http://127.0.0.1:${port}`;
  const adminUrl = `${local}/admin`;
  const botCounts = store.countBotAccounts();
  const lines = [
    '────────────────────────────────────────────────────────────',
    ' 开渠 KaiQu · 扫码开启个人微信 ClawBot，统一接入你的 AI 服务',
    ` 管理后台    ${adminUrl}`,
    ` 通道模式    ${config.channelMode === 'ilink' ? `ilink（真实微信 ClawBot，已连接 ${botCounts.connected} 个用户，直连微信无需公网地址）` : 'mock（本地模拟通道，可在后台随时切换）'}`,
    ` 数据目录    ${config.dataDir}`,
    ` 实例标识    ${instanceId}${store.getInstance().label ? `（标签：${store.getInstance().label}）` : ''}`,
    ` 外发水印    ${config.watermarkEnabled ? `开启（标签 ${resolveWatermarkTag(store)}）` : '已关闭'}`,
    '────────────────────────────────────────────────────────────'
  ];
  if (shifted) {
    lines.push(` ℹ 端口防碰撞：端口 ${initialPort} 已被本机其他服务占用，已自动切换至 ${port}`);
  }
  if (!store.getAdmin()) {
    lines.push(` → 首次使用：打开 ${adminUrl} 设置管理员密码即可开始`);
  }
  if (!auditChain.ok) {
    lines.push(` ⚠ 审计哈希链校验失败（第 ${auditChain.brokenAt} 条记录起被改动或删除），请排查数据库访问`);
  }
  if (config.maxUsers > 0) {
    const counts = store.countUsersByStatus();
    if (counts.total >= config.maxUsers) {
      lines.push(` ⚠ 用户数已达上限（${counts.total}/${config.maxUsers}），新用户将无法加入`);
    }
  }
  console.log(lines.join('\n'));

  if (config.openBrowser) {
    openInBrowser(adminUrl);
  }

  let closing = false;
  function shutdown(signal) {
    if (closing) return;
    closing = true;
    console.log(`\n收到 ${signal}，正在关闭…`);
    try {
      if (fs.existsSync(runtimeFile)) fs.unlinkSync(runtimeFile);
    } catch {
      /* ignore */
    }
    channel.shutdown();
    server.close(() => {
      store.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 1500).unref();
  }
  shutdownFn = shutdown;
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('启动失败：', err?.stack || err);
  process.exit(1);
});
