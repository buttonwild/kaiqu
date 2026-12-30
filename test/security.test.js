import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createSecretBox, isEncrypted } from '../src/secrets.js';
import { Store } from '../src/store.js';
import { loadConfig } from '../src/config.js';
import { initAdminPassword } from '../src/auth.js';
import { Gateway } from '../src/gateway.js';
import { ChannelManager } from '../src/channel/manager.js';
import { createWebApp } from '../src/web/app.js';
import { redactText, sanitizeError } from '../src/redact.js';
import {
  encodeWatermark,
  extractWatermark,
  resolveWatermarkTag,
  stripWatermark,
  watermarkText
} from '../src/watermark.js';

const silentLogger = { log() {}, warn() {}, error() {} };
const tmpDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

function noPlaintextOnDisk(dir, secrets) {
  for (const name of fs.readdirSync(dir)) {
    if (name === '.master.key') continue;
    const buf = fs.readFileSync(path.join(dir, name));
    for (const secret of secrets) {
      if (buf.includes(Buffer.from(secret, 'utf8'))) return `${name} 中出现了明文 ${secret}`;
    }
  }
  return null;
}

test('密文盒：AES-256-GCM 往返、密文不含明文、篡改与密钥不匹配会失败', () => {
  const box = createSecretBox({ key: 'unit-test-master-key' });
  const plain = 'bot-token-abc-1234567890';
  const enc = box.encrypt(plain);
  assert.ok(isEncrypted(enc));
  assert.ok(!enc.includes(plain));
  assert.equal(box.decrypt(enc), plain);
  assert.equal(box.encrypt(enc), enc, '重复加密应保持密文不变');
  assert.equal(box.decrypt(plain), plain, '历史明文可按原样读出');
  assert.equal(box.encrypt(''), '');

  const parts = enc.split('.');
  const tampered = `${parts[0]}.${parts[1].slice(0, -2)}AA.${parts[2]}`;
  assert.throws(() => box.decrypt(tampered));
  assert.equal(box.decryptSafe(tampered), null);

  const other = createSecretBox({ key: 'another-master-key' });
  assert.throws(() => other.decrypt(enc), /unable to authenticate|bad decrypt|Unsupported state/i);
  assert.equal(other.decryptSafe(enc), null);
});

test('机器人令牌与 Agent 令牌加密落盘：数据库文件里无明文，旧库明文启动时自动迁移', () => {
  const dir = tmpDir('claw-sec-db-');
  const dbPath = path.join(dir, 'platform.db');
  const key = 'test-secret-key-for-store';
  const botToken = 'bot-token-plaintext-9f8e7d';
  const agentToken = 'agent-access-token-qwerty-123';

  const s1 = new Store(dbPath, { secretBox: createSecretBox({ key }) });
  const u1 = s1.createUser({ displayName: '林晓', wechatUserId: 'wx_sec_1', status: 'active' });
  s1.upsertBotAccount(u1.id, { wechatUserId: 'wx_sec_1', token: botToken, status: 'connected' });
  const created = s1.createAgent({ name: '客服助手', description: '', type: 'http', config: { url: 'http://127.0.0.1:9/chat', token: agentToken } });
  const other = s1.createAgent({ name: '无令牌助手', description: '', type: 'cli', config: { runtime: 'custom', bin: 'node', args: '' } });
  assert.equal(s1.getBotAccount(u1.id).token, botToken, '读出的令牌已解密');
  assert.equal(s1.getAgent(created.id).config.token, agentToken, '读出的 Agent 令牌已解密');
  s1.close();

  // 直接读数据库文件：用户 ClawBot 令牌与 Agent 配置都是密文
  const raw = new DatabaseSync(dbPath);
  const botRow = raw.prepare('SELECT token FROM bot_accounts WHERE user_id = ?').get(u1.id);
  assert.ok(isEncrypted(botRow.token), 'bot_token 必须密文入库');
  const agentRow = raw.prepare('SELECT config FROM agents WHERE id = ?').get(created.id);
  assert.ok(isEncrypted(JSON.parse(agentRow.config).token), 'Agent 令牌必须密文入库');
  assert.equal(JSON.parse(raw.prepare('SELECT config FROM agents WHERE id = ?').get(other.id).config).token, undefined);
  raw.close();
  assert.equal(noPlaintextOnDisk(dir, [botToken, agentToken]), null, '数据目录（除主密钥文件）不得出现明文令牌');

  // 同一主密钥重新打开：解密正常
  const s2 = new Store(dbPath, { secretBox: createSecretBox({ key }) });
  assert.equal(s2.getBotAccount(u1.id).token, botToken);
  assert.equal(s2.getAgent(created.id).config.token, agentToken);
  s2.close();

  // 模拟遗留的明文数据：再次打开时自动迁移为密文
  const raw2 = new DatabaseSync(dbPath);
  raw2.prepare("UPDATE bot_accounts SET token = 'legacy-plain-bot-token' WHERE user_id = ?").run(u1.id);
  raw2.prepare('UPDATE agents SET config = ? WHERE id = ?').run(JSON.stringify({ url: 'http://127.0.0.1:9/chat', token: 'legacy-plain-agent-token' }), created.id);
  raw2.close();
  const s3 = new Store(dbPath, { secretBox: createSecretBox({ key }) });
  assert.equal(s3.getBotAccount(u1.id).token, 'legacy-plain-bot-token');
  assert.equal(s3.getAgent(created.id).config.token, 'legacy-plain-agent-token');
  s3.close();
  const raw3 = new DatabaseSync(dbPath);
  assert.ok(isEncrypted(raw3.prepare('SELECT token FROM bot_accounts WHERE user_id = ?').get(u1.id).token), '旧明文应被迁移为密文');
  assert.ok(isEncrypted(JSON.parse(raw3.prepare('SELECT config FROM agents WHERE id = ?').get(created.id).config).token));
  raw3.close();
  assert.equal(noPlaintextOnDisk(dir, ['legacy-plain-bot-token', 'legacy-plain-agent-token']), null);

  // 主密钥不匹配：不泄露密文、给出可读提示，而不是崩溃
  const s4 = new Store(dbPath, { secretBox: createSecretBox({ key: 'wrong-key' }) });
  const bot = s4.getBotAccount(u1.id);
  assert.equal(bot.token, null);
  assert.match(bot.lastError, /无法解密/);
  assert.equal(s4.getAgent(created.id).config.token, '');
  s4.close();

  fs.rmSync(dir, { recursive: true, force: true });
});

test('未配置 SECRET_KEY 时自动生成主密钥文件（0600），再次启动可复用', () => {
  const dir = tmpDir('claw-sec-keyfile-');
  const dbPath = path.join(dir, 'platform.db');
  const s1 = new Store(dbPath);
  const u = s1.createUser({ displayName: '林晓', wechatUserId: 'wx_kf', status: 'active' });
  s1.upsertBotAccount(u.id, { wechatUserId: 'wx_kf', token: 'token-with-keyfile', status: 'connected' });
  s1.close();
  const keyFile = path.join(dir, '.master.key');
  assert.equal(fs.existsSync(keyFile), true);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(keyFile).mode & 0o777, 0o600, '主密钥文件权限应为 0600');
  }
  assert.match(fs.readFileSync(keyFile, 'utf8').trim(), /^[0-9a-f]{64}$/);
  assert.equal(noPlaintextOnDisk(dir, ['token-with-keyfile']), null);
  const s2 = new Store(dbPath);
  assert.equal(s2.getBotAccount(u.id).token, 'token-with-keyfile');
  assert.notEqual(s2.getInstance().id, '', '实例标识应已生成');
  s2.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('审计脱敏：消息预览、上游错误与发送失败都不落敏感原文', async () => {
  // 纯函数层
  assert.equal(redactText('手机 13800138000 邮箱 a.b@example.com 证件 110101199001011234'), '手机 <手机号> 邮箱 <邮箱> 证件 <证件号>');
  assert.equal(redactText('Authorization: Bearer sk-abcdefgh12345678 打开 https://x.test/p?token=zzz'), 'Authorization: Bearer <凭证> 打开 <链接>');
  assert.equal(redactText('api_key=sk-live-1234567890abcdef'), 'api_key=<凭证>');
  assert.ok(sanitizeError('x'.repeat(500)).length <= 200);

  const store = new Store(':memory:');
  const config = loadConfig({ CHANNEL_MODE: 'mock', ADMIN_PASSWORD: 'audit-test-pass', RATE_LIMIT_PER_MINUTE: '200', SECRET_KEY: 'audit', });

  let mode = 'throw';
  const handler = {
    async handle() {
      if (mode === 'throw') {
        throw new Error('上游失败 Bearer sk-abcdefghijklmnop https://api.upstream.test/v1?key=SECRET-QUERY-123 联系 13900139000');
      }
      return '这是一条机密回复内容：合同金额 880 万';
    }
  };
  const gateway = new Gateway({ store, handler, config, logger: silentLogger });

  // 1) 新用户消息：手机号/邮箱/证件号/链接 脱敏后再写入审计
  const res = await gateway.handleInbound({
    wechatUserId: 'wx_audit_1',
    text: '你好，我的手机 13800138000，邮箱 zhang.san@example.com，身份证 110101199001011234，看这里 https://evil.test/a?token=abc123',
    send: async () => {}
  });
  assert.equal(res.outcome, 'unknown');
  const user = store.getUserByWechat('wx_audit_1');
  const reqLog = store.listLogs({ limit: 50 }).find((l) => l.action === 'user.request');
  assert.ok(reqLog, '应有 user.request 审计');
  for (const leaked of ['13800138000', 'zhang.san@example.com', '110101199001011234', 'token=abc123']) {
    assert.ok(!reqLog.detail.includes(leaked), `审计详情不应包含 ${leaked}`);
  }
  assert.match(reqLog.detail, /<手机号>/);
  assert.match(reqLog.detail, /<邮箱>/);
  // 预览最多 24 字，后面的证件号/链接已被截断；完整脱敏规则由上面的纯函数断言覆盖

  // 2) 业务机器人抛错：错误里的令牌/链接/手机号脱敏
  store.updateUser(user.id, { status: 'active', approvedAt: Date.now() });
  const errRes = await gateway.handleInbound({ wechatUserId: 'wx_audit_1', text: '帮我处理', send: async () => {} });
  assert.equal(errRes.outcome, 'handler_error');
  const errLog = store.listLogs({ limit: 50 }).find((l) => l.action === 'bot.error');
  assert.ok(errLog);
  for (const leaked of ['sk-abcdefghijklmnop', 'SECRET-QUERY-123', '13900139000']) {
    assert.ok(!errLog.detail.includes(leaked), `bot.error 不应包含 ${leaked}`);
  }
  assert.match(errLog.detail, /Bearer <凭证>/);
  assert.match(errLog.detail, /<链接>/);

  // 3) 发送失败：系统消息只记「未送达」，不把回复原文写入消息表
  mode = 'reply';
  const failRes = await gateway.handleInbound({
    wechatUserId: 'wx_audit_1',
    text: '再来一次',
    send: async () => {
      throw new Error('network down token=SHOULD-NOT-APPEAR');
    }
  });
  assert.equal(failRes.outcome, 'noop');
  const messages = store.listMessagesByUser(user.id, 50);
  const systemMsg = messages.find((m) => m.direction === 'system' && m.content.includes('发送失败'));
  assert.ok(systemMsg, '应有发送失败的系统消息');
  assert.ok(!systemMsg.content.includes('机密回复内容'));
  assert.match(systemMsg.content, /未送达/);
  const allMessages = messages.map((m) => m.content).join('\n');
  assert.ok(!allMessages.includes('SHOULD-NOT-APPEAR'), '发送失败的异常信息不应写进消息表');
  store.close();
});

test('外发水印：可编码解码、不破坏 emoji、通道发送自动附带实例标签，WATERMARK=off 可关闭', async () => {
  // 编解码往返
  const tag = '1a2b3c4d.9f8e7d';
  const encoded = encodeWatermark(tag);
  assert.ok(encoded.length > 0 && encoded.length % 4 === 0 ? true : encoded.length > 0);
  assert.equal(stripWatermark(`你好${encoded}`), '你好');
  assert.equal(extractWatermark(`你好${encoded}`), tag);
  assert.equal(extractWatermark('没有水印的普通文本'), null);
  // 不对 ZWJ emoji 序列做任何清理
  const family = '👨‍👩‍👧 家庭';
  assert.equal(stripWatermark(watermarkText(family, tag)), family);
  assert.equal(extractWatermark(watermarkText(family, tag)), tag);

  const sent = [];
  const client = {
    async sendMessage(args) {
      sent.push(args);
      return { ok: true };
    },
    async getConfig() {
      return { typing_ticket: 'ticket' };
    },
    async sendTyping() {
      return {};
    }
  };
  const config = loadConfig({ CHANNEL_MODE: 'ilink', WATERMARK: 'on', SECRET_KEY: 'wm-key', PUBLIC_URL: 'http://localhost:3000' });
  const store = new Store(':memory:');
  store.setSetting('instance_label', '渠道A');
  const u = store.createUser({ displayName: '林晓', wechatUserId: 'wx_u', status: 'active' });
  store.upsertBotAccount(u.id, { wechatUserId: 'wx_u', token: 'bot-token', status: 'connected', baseUrl: 'http://127.0.0.1:1' });
  const channel = new ChannelManager({ store, config, logger: silentLogger, client });

  await channel.sendText('wx_u', 'ctx', '你好，这是回复');
  assert.equal(sent.length, 1);
  assert.notEqual(sent[0].text, '你好，这是回复', '外发文本应带不可见水印');
  assert.equal(stripWatermark(sent[0].text), '你好，这是回复', '去掉水印后内容不变');
  const extracted = extractWatermark(sent[0].text);
  assert.equal(extracted, resolveWatermarkTag(store), '水印应等于当前实例标签');
  assert.match(extracted, /^[0-9a-f]{8}\.[0-9a-f]{6}$/, '水印 = 实例ID + 分销标签摘要');

  // 长消息分段：每一段都带水印且不超长
  sent.length = 0;
  await channel.sendText('wx_u', 'ctx', '长'.repeat(4000));
  assert.equal(sent.length, 3);
  for (const s of sent) {
    assert.ok(s.text.length <= 1800);
    assert.equal(extractWatermark(s.text), extracted);
    assert.ok(stripWatermark(s.text).startsWith('长'));
  }
  channel.shutdown();

  // 显式 WATERMARK=off：不加水印
  const sent2 = [];
  const configOff = loadConfig({ CHANNEL_MODE: 'ilink', WATERMARK: 'off', SECRET_KEY: 'wm-key', PUBLIC_URL: 'http://localhost:3000' });
  const channelOff = new ChannelManager({
    store,
    config: configOff,
    logger: silentLogger,
    client: {
      async sendMessage(args) {
        sent2.push(args);
        return { ok: true };
      }
    }
  });
  await channelOff.sendText('wx_u', 'ctx', '原文');
  assert.equal(sent2[0].text, '原文', 'WATERMARK=off 时不加水印');
  assert.equal(extractWatermark(sent2[0].text), null);
  channelOff.shutdown();
  store.close();
});

test('公开接口限流与实例标识：按 IP 限流、非法格式 404、响应头与概览带实例信息', async () => {
  const store = new Store(':memory:');
  const config = loadConfig({
    CHANNEL_MODE: 'mock',
    ADMIN_PASSWORD: 'join-limit-pass-123',
    RATE_LIMIT_PER_MINUTE: '500',
    PUBLIC_URL: 'http://localhost:3000',
    SECRET_KEY: 'http-test-key'
  });
  initAdminPassword(store, config);
  const gateway = new Gateway({ store, handler: { async handle() { return ''; } }, config, logger: silentLogger });
  const channel = new ChannelManager({ store, config, logger: silentLogger });
  channel.setInboundHandler((env) => gateway.handleInbound(env));
  const app = createWebApp({ store, config, channel, gateway, logger: silentLogger });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const instanceId = store.getSetting('instance_id');
  try {
    // 实例标识响应头 + 接口 no-store
    const first = await fetch(`${base}/api/join/invites/${'a'.repeat(10)}`);
    assert.equal(first.status, 404);
    assert.equal(first.headers.get('x-claw-instance'), instanceId, '响应头带实例标识');
    assert.equal(first.headers.get('cache-control'), 'no-store');

    // 非法格式的 invite code / session id：格式不合法直接 404，且不消耗限流额度
    assert.equal((await fetch(`${base}/api/join/invites/${encodeURIComponent('bad code!')}`)).status, 404);
    assert.equal((await fetch(`${base}/api/join/sessions/not-a-session`)).status, 404);

    // 邀请查询：每 IP 10 分钟 120 次，超出返回 429
    for (let i = 0; i < 119; i++) {
      const res = await fetch(`${base}/api/join/invites/${'bbbbbbbbbb'}`);
      assert.equal(res.status, 404, `第 ${i + 2} 次查询不应被限流`);
    }
    const blocked = await fetch(`${base}/api/join/invites/${'bbbbbbbbbb'}`);
    assert.equal(blocked.status, 429);
    assert.match((await blocked.json()).error, /频繁/);

    // 连接状态：允许轮询（限流 1200/10 分钟），验证 3 次正常、随后到阈值被拦
    for (let i = 0; i < 3; i++) {
      const res = await fetch(`${base}/api/join/sessions/cn_abcdefgh1234`);
      assert.equal(res.status, 404);
      assert.equal(res.headers.get('cache-control'), 'no-store');
    }
    for (let i = 0; i < 1197; i++) {
      const res = await fetch(`${base}/api/join/sessions/cn_abcdefgh1234`);
      if (res.status !== 404) assert.fail(`第 ${i + 4} 次轮询不应被限流，实际 ${res.status}`);
    }
    const blockedStatus = await fetch(`${base}/api/join/sessions/cn_abcdefgh1234`);
    assert.equal(blockedStatus.status, 429);

    // 管理端概览：实例/水印与日志/审计均可用
    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'join-limit-pass-123' })
    });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const ov = await fetch(`${base}/api/overview`, { headers: { Cookie: cookie } });
    const data = await ov.json();
    assert.equal(data.instance.id, instanceId);
    assert.equal(data.instance.watermarkEnabled, false);
    assert.equal((await fetch(`${base}/api/logs`, { headers: { Cookie: cookie } })).status, 200);
    assert.equal((await fetch(`${base}/api/audit/export`, { headers: { Cookie: cookie } })).status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    channel.shutdown();
    store.close();
  }
});
