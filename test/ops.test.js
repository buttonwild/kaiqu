import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/store.js';
import { DEFAULT_PORT, loadConfig } from '../src/config.js';
import { initAdminPassword, sessionCookieName } from '../src/auth.js';
import { Gateway } from '../src/gateway.js';
import { ChannelManager } from '../src/channel/manager.js';
import { createWebApp } from '../src/web/app.js';
import { listenSafely, probePortDualStack, verifyKaiQuHealth } from '../src/runtime.js';
import { buildDockerRunArgs } from '../src/agents/sandbox.js';
import { createCliAgent } from '../src/agents/cli.js';
import { resolveCliSandbox } from '../src/agents/index.js';

const silentLogger = { log() {}, warn() {}, error() {} };

function setupGateway(envOverrides = {}) {
  const store = new Store(':memory:');
  const config = loadConfig({
    CHANNEL_MODE: 'mock',
    ADMIN_PASSWORD: 'test-password-123',
    RATE_LIMIT_PER_MINUTE: '200',
    PUBLIC_URL: 'http://localhost:3000',
    ...envOverrides
  });
  const handler = {
    async handle(ctx) {
      return `echo:${ctx.text}`;
    }
  };
  const gateway = new Gateway({ store, handler, config, logger: silentLogger });
  async function inbound(wechatUserId, text) {
    const sent = [];
    const res = await gateway.handleInbound({ wechatUserId, text, send: async (t) => sent.push(t) });
    return { ...res, sent };
  }
  async function bind(wechatUserId) {
    const invite = store.createInvite({ code: `oinv${Math.random().toString(36).slice(2, 9)}`, title: '限额测试', autoApprove: true, createdAt: Date.now() });
    return gateway.completeConnect({ inviteId: invite.id, wechatUserId, mode: 'mock' });
  }
  return { store, config, gateway, inbound, bind };
}

test('限额配置：MAX_USERS 拦截新用户、DAILY_MESSAGE_LIMIT 拦截超额消息，均写入审计', async () => {
  const p = setupGateway({ MAX_USERS: '2', DAILY_MESSAGE_LIMIT: '3' });
  try {
    assert.equal((await p.bind('wx_p1')).outcome, 'connected');
    assert.equal((await p.bind('wx_p2')).outcome, 'connected');

    // 第三个新用户直接发消息：被人数上限拦住，且不建档
    const direct = await p.inbound('wx_p3', '你好');
    assert.equal(direct.outcome, 'limit_reached');
    assert.match(direct.sent[0], /上限（2 人）/);
    assert.equal(p.store.getUserByWechat('wx_p3'), null, '被拦的新用户不应建档');

    // 第三个新用户扫码接入：同样被拦
    const connRes = await p.bind('wx_p4');
    assert.equal(connRes.ok, false);
    assert.equal(connRes.outcome, 'limit_reached');
    assert.equal(p.store.getUserByWechat('wx_p4'), null);

    // 每日额度：第 4 条业务消息被拦
    for (let i = 1; i <= 3; i++) {
      const r = await p.inbound('wx_p1', `消息${i}`);
      assert.equal(r.outcome, 'replied');
      assert.equal(r.sent[0], `echo:消息${i}`);
    }
    const over = await p.inbound('wx_p1', '第4条');
    assert.equal(over.outcome, 'quota_exceeded');
    assert.match(over.sent[0], /每天 3 次/);

    const actions = p.store.listLogs({ limit: 100 }).map((l) => l.action);
    assert.ok(actions.includes('limit.reached'));
    assert.ok(actions.includes('quota.exceeded'));
  } finally {
    p.store.close();
  }
});

test('审计哈希链：正常校验通过，篡改与删除都能定位；旧库历史记录自动补链', () => {
  const store = new Store(':memory:');
  store.addLog({ actor: 'admin', action: 'a.one', detail: '第一条', createdAt: 1000 });
  store.addLog({ actor: 'user', action: 'a.two', target: 'u1', detail: '第二条', createdAt: 1001 });
  store.addLog({ actor: 'system', action: 'a.three', detail: { k: 'v' }, createdAt: 1002 });
  let v = store.verifyAuditChain();
  assert.equal(v.ok, true);
  assert.equal(v.total, 3);
  assert.equal(v.verified, 3);
  const rows = store.auditChainRows();
  assert.equal(rows[0].prev_hash, 'genesis');
  assert.equal(rows[1].prev_hash, rows[0].hash);
  assert.equal(rows[2].prev_hash, rows[1].hash);

  // 篡改中间一条 → 定位到第 2 条
  store.db.prepare("UPDATE audit_logs SET detail = '被改过了' WHERE id = 2").run();
  v = store.verifyAuditChain();
  assert.equal(v.ok, false);
  assert.equal(v.brokenAt, 2);

  // 删除中间一条 → 下一条的 prev_hash 对不上，定位到被删后的第一条
  const store2 = new Store(':memory:');
  for (let i = 0; i < 3; i++) store2.addLog({ actor: 'admin', action: `x${i}`, detail: `d${i}`, createdAt: 2000 + i });
  store2.db.prepare('DELETE FROM audit_logs WHERE id = 2').run();
  v = store2.verifyAuditChain();
  assert.equal(v.ok, false);
  assert.equal(v.brokenAt, 3);
  store.close();
  store2.close();

  // 旧库（没有 hash 列）打开时自动补链
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kaiqu-legacy-audit-'));
  const dbPath = path.join(dir, 'legacy.db');
  const raw = new DatabaseSync(dbPath);
  raw.exec(`CREATE TABLE audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT, detail TEXT, created_at INTEGER NOT NULL
  );`);
  const ins = raw.prepare('INSERT INTO audit_logs (actor, action, target, detail, created_at) VALUES (?, ?, ?, ?, ?)');
  ins.run('admin', 'legacy.one', null, '旧记录一', 3000);
  ins.run('admin', 'legacy.two', 'u1', '旧记录二', 3001);
  raw.close();
  const migrated = new Store(dbPath);
  const mv = migrated.verifyAuditChain();
  assert.equal(mv.ok, true);
  assert.equal(mv.total, 2);
  const mrows = migrated.auditChainRows();
  assert.match(mrows[0].hash, /^[0-9a-f]{64}$/);
  assert.equal(mrows[1].prev_hash, mrows[0].hash);
  migrated.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('HTTP：健康检查、概览实例信息、日志与审计校验/导出（JSONL 与 CSV）', async () => {
  const store = new Store(':memory:');
  const config = loadConfig({ CHANNEL_MODE: 'mock', ADMIN_PASSWORD: 'ops-pass-123', RATE_LIMIT_PER_MINUTE: '200', PUBLIC_URL: 'http://localhost:3000', WATERMARK: 'on' });
  initAdminPassword(store, config);
  const gateway = new Gateway({ store, handler: { async handle() { return 'ok'; } }, config, logger: silentLogger });
  const channel = new ChannelManager({ store, config, logger: silentLogger });
  channel.setInboundHandler((env) => gateway.handleInbound(env));
  const app = createWebApp({ store, config, channel, gateway, logger: silentLogger });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const healthRes = await fetch(`${base}/healthz`);
    assert.equal(healthRes.headers.get('x-kaiqu-app'), 'kaiqu');
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.app, 'kaiqu');
    assert.equal(health.instanceId, store.getSetting('instance_id'));

    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'ops-pass-123' })
    });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const H = { Cookie: cookie };

    const overview = await (await fetch(`${base}/api/overview`, { headers: H })).json();
    const instanceId = store.getSetting('instance_id');
    assert.equal(overview.instance.id, instanceId);
    assert.equal(overview.instance.watermarkEnabled, true);
    assert.equal(overview.edition, undefined);
    assert.ok(Array.isArray(overview.recentLogs));

    const logs = await (await fetch(`${base}/api/logs`, { headers: H })).json();
    assert.ok(logs.total >= 1);
    assert.ok(logs.items.some((l) => l.action === 'admin.login'));

    const verify = await (await fetch(`${base}/api/audit/verify`, { headers: H })).json();
    assert.equal(verify.ok, true);

    const jsonlRes = await fetch(`${base}/api/audit/export?format=jsonl`, { headers: H });
    assert.equal(jsonlRes.status, 200);
    const lines = (await jsonlRes.text()).trim().split('\n').map((l) => JSON.parse(l));
    assert.ok(lines.length >= 1, '导出包含已有审计');
    assert.equal(lines[0].action, 'admin.login');
    assert.match(lines[0].hash, /^[0-9a-f]{64}$/);

    const csvRes = await fetch(`${base}/api/audit/export?format=csv`, { headers: H });
    assert.equal(csvRes.status, 200);
    const csv = await csvRes.text();
    assert.match(csv.split('\n')[0], /^id,actor,action,target,detail,createdAt,prevHash,hash$/);
    assert.match(csv, /audit\.export/);

    // 导出本身入链：新增 audit.export 记录，且整条哈希链仍通过校验
    const logs2 = await (await fetch(`${base}/api/logs`, { headers: H })).json();
    assert.ok(logs2.items.some((l) => l.action === 'audit.export'));
    const verify2 = await (await fetch(`${base}/api/audit/verify`, { headers: H })).json();
    assert.equal(verify2.ok, true);
  } finally {
    await new Promise((r) => server.close(r));
    channel.shutdown();
    store.close();
  }
});

test('事件 Webhook：绑定与拒绝事件带 HMAC-SHA256 签名', async () => {
  const received = [];
  const wh = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    received.push({ headers: req.headers, raw });
    res.writeHead(200).end('ok');
  });
  await new Promise((r) => wh.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${wh.address().port}/hook`;
  const secret = 'wh-secret';
  const p = setupGateway({ WEBHOOK_URL: url, WEBHOOK_SECRET: secret });
  try {
    const { createHmac } = await import('node:crypto');
    await p.bind('wx_wh');
    const user = p.store.getUserByWechat('wx_wh');
    p.store.updateUser(user.id, { status: 'revoked', revokedAt: Date.now() });
    await p.inbound('wx_wh', '你好');
    await p.gateway.webhook.flush();
    await new Promise((r) => setTimeout(r, 120));

    assert.ok(received.length >= 2);
    const evt = received.find((e) => e.headers['x-claw-event'] === 'user.bound');
    assert.ok(evt, '应收到 user.bound 事件');
    const expectSig = `sha256=${createHmac('sha256', secret).update(evt.raw).digest('hex')}`;
    assert.equal(evt.headers['x-claw-signature'], expectSig);
    const body = JSON.parse(evt.raw);
    assert.equal(body.event, 'user.bound');
    assert.equal(body.instance, p.store.getSetting('instance_id'));
    assert.ok(received.some((e) => e.headers['x-claw-event'] === 'access.denied'));
  } finally {
    p.store.close();
    await new Promise((r) => wh.close(r));
  }
});

test('Docker 沙箱：参数安全、按 AGENT_SANDBOX_IMAGE 启用，假 docker 端到端执行自定义 CLI Agent', async () => {
  const args = buildDockerRunArgs({ image: 'kaiqu-sandbox:test', command: 'node', args: ['agent.mjs'], workdir: '/tmp/ws/u1', env: { CLAW_USER_NAME: '林晓' } });
  for (const flag of ['run', '--rm', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--network', 'none', '--read-only']) {
    assert.ok(args.includes(flag), `应包含 ${flag}`);
  }
  assert.equal(args.includes('--privileged'), false);
  const vi = args.indexOf('-v');
  assert.equal(args[vi + 1], '/tmp/ws/u1:/work');
  assert.ok(args.includes('CLAW_USER_NAME=林晓'));
  assert.equal(args.at(-3), 'kaiqu-sandbox:test');

  // 启用条件：仅 cli + custom + 配了 AGENT_SANDBOX_IMAGE
  const cfg = loadConfig({ AGENT_SANDBOX_IMAGE: 'kaiqu-sandbox:test' });
  assert.deepEqual(resolveCliSandbox(cfg, { type: 'cli', config: { runtime: 'custom' } }), { mode: 'docker', image: 'kaiqu-sandbox:test' });
  assert.equal(resolveCliSandbox(cfg, { type: 'cli', config: { runtime: 'claude-code' } }), null);
  assert.equal(resolveCliSandbox(cfg, { type: 'http', config: {} }), null);
  assert.equal(resolveCliSandbox(loadConfig({}), { type: 'cli', config: { runtime: 'custom' } }), null);

  // 端到端：假 docker 记录参数并输出 JSON 回复（兼容 macOS / Linux / Windows）
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kaiqu-sbx-'));
  const logPath = path.join(dir, 'docker.log');
  const fakeDockerMjs = path.join(dir, 'fake-docker.mjs');
  fs.writeFileSync(
    fakeDockerMjs,
    `import fs from 'node:fs';\nfs.appendFileSync(${JSON.stringify(logPath)}, process.argv.slice(2).join(' ') + '\\n');\nconsole.log(JSON.stringify({ reply: 'sandboxed-ok' }));\n`,
    'utf8'
  );
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(dir, 'docker.cmd'), `@echo off\r\n"${process.execPath}" "${fakeDockerMjs}" %*\r\n`, 'utf8');
  } else {
    fs.writeFileSync(path.join(dir, 'docker'), `#!/bin/sh\nexec "${process.execPath}" "${fakeDockerMjs}" "$@"\n`, { mode: 0o755 });
  }
  const oldPath = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${oldPath}`;
  try {
    const wsRoot = path.join(dir, 'ws');
    const agent = createCliAgent({
      id: 'ag_sbx',
      name: '沙箱助手',
      config: { runtime: 'custom', bin: 'node', args: ['agent.mjs'], outputFormat: 'json', timeoutMs: 10000 },
      workspaceDir: wsRoot,
      logger: silentLogger,
      sandbox: { mode: 'docker', image: 'kaiqu-sandbox:test' }
    });
    const res = await agent.invoke({ text: '你好', user: { id: 'u1', displayName: '林晓', role: 'member' }, history: [], sessionId: 's1' });
    assert.deepEqual(res.replies, ['sandboxed-ok']);
    const logged = fs.readFileSync(logPath, 'utf8');
    assert.match(logged, /--network none/);
    assert.match(logged, /kaiqu-sandbox:test/);
    assert.match(logged, /:\/work/);
  } finally {
    process.env.PATH = oldPath;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('防碰撞机制：独立默认端口 18320、实例隔离 Cookie、双栈占用探测（含 IPv6 影子绑定）与 /healthz 身份自检', async () => {
  // 1) 默认端口与默认地址避开 3000 和 localhost
  const defaultCfg = loadConfig({});
  assert.equal(defaultCfg.port, DEFAULT_PORT);
  assert.equal(defaultCfg.port, 18320);
  assert.equal(defaultCfg.publicUrl, 'http://127.0.0.1:18320');

  // 2) 搭建两个独立的开渠实例，验证实例级 Cookie 互不串扰（即便共享 127.0.0.1）
  function makeInstance(pass, bootNonce) {
    const store = new Store(':memory:');
    const config = loadConfig({ CHANNEL_MODE: 'mock', ADMIN_PASSWORD: pass, PUBLIC_URL: 'http://127.0.0.1:18320' });
    initAdminPassword(store, config);
    const gateway = new Gateway({ store, handler: { async handle() { return 'ok'; } }, config, logger: silentLogger });
    const channel = new ChannelManager({ store, config, logger: silentLogger });
    const app = createWebApp({ store, config, channel, gateway, logger: silentLogger, bootNonce });
    return { store, channel, app, instanceId: store.getSetting('instance_id') };
  }

  const instA = makeInstance('pass-aaa-123', 'nonce-aaa-1111');
  const instB = makeInstance('pass-bbb-123', 'nonce-bbb-2222');
  const srvA = await new Promise((r) => { const s = instA.app.listen(0, '127.0.0.1', () => r(s)); });
  const srvB = await new Promise((r) => { const s = instB.app.listen(0, '127.0.0.1', () => r(s)); });
  const baseA = `http://127.0.0.1:${srvA.address().port}`;
  const baseB = `http://127.0.0.1:${srvB.address().port}`;

  // 3) 模拟 Open WebUI 等非开渠服务：在 /healthz 返回 200 {"ok":true}（无 X-KaiQu-App 与 bootNonce）
  const fakeOpenWebUI = http.createServer((req, res) => {
    if (req.url === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true }));
      return;
    }
    res.writeHead(302, { Location: '/auth' }).end();
  });
  await new Promise((r) => fakeOpenWebUI.listen(0, '127.0.0.1', r));
  const fakePort = fakeOpenWebUI.address().port;

  let shiftedSrv = null;
  let fakeV6 = null;
  let shiftedV6Srv = null;
  try {
    // 2a) Cookie 按 instanceId 独立命名，同时携带两个实例 Cookie 均能各自认证通过
    const loginA = await fetch(`${baseA}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'pass-aaa-123' })
    });
    const loginB = await fetch(`${baseB}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'pass-bbb-123' })
    });
    const cookieA = loginA.headers.get('set-cookie').split(';')[0];
    const cookieB = loginB.headers.get('set-cookie').split(';')[0];
    assert.ok(cookieA.startsWith(`${sessionCookieName(instA.instanceId)}=`));
    assert.ok(cookieB.startsWith(`${sessionCookieName(instB.instanceId)}=`));
    assert.notEqual(cookieA.split('=')[0], cookieB.split('=')[0]);

    // 浏览器在同一 host（127.0.0.1）下会把两份 Cookie 一并发送，各自互不覆盖
    const combinedCookie = `${cookieA}; ${cookieB}`;
    assert.equal((await fetch(`${baseA}/api/auth/me`, { headers: { Cookie: combinedCookie } })).status, 200);
    assert.equal((await fetch(`${baseB}/api/auth/me`, { headers: { Cookie: combinedCookie } })).status, 200);
    assert.equal((await fetch(`${baseB}/api/auth/me`, { headers: { Cookie: cookieA } })).status, 401);

    // 3a) 身份自检必须识别出假服务为 mismatch，对真开渠服务为 match
    const fakeCheck = await verifyKaiQuHealth({ host: '127.0.0.1', port: fakePort, bootNonce: 'nonce-aaa-1111' });
    assert.equal(fakeCheck.status, 'mismatch');
    const realCheck = await verifyKaiQuHealth({
      host: '127.0.0.1',
      port: srvA.address().port,
      bootNonce: 'nonce-aaa-1111',
      instanceId: instA.instanceId
    });
    assert.equal(realCheck.status, 'match');
    const wrongNonce = await verifyKaiQuHealth({
      host: '127.0.0.1',
      port: srvA.address().port,
      bootNonce: 'wrong-nonce'
    });
    assert.equal(wrongNonce.status, 'mismatch');

    // 3b) 双栈探测命中已占用的 IPv4 端口；listenSafely 自动避让到空闲端口
    const probe = await probePortDualStack(fakePort);
    assert.equal(probe.occupied, true);
    assert.equal(probe.ipv4, true);

    const res = await listenSafely(instA.app, {
      startPort: fakePort,
      host: '127.0.0.1',
      allowFallback: true,
      maxScan: 20,
      bootNonce: 'nonce-aaa-1111',
      instanceId: instA.instanceId
    });
    shiftedSrv = res.server;
    assert.equal(res.shifted, true);
    assert.notEqual(res.port, fakePort);
    assert.ok(res.skippedPorts.some((s) => s.port === fakePort));
    const verifiedShifted = await verifyKaiQuHealth({
      host: '127.0.0.1',
      port: res.port,
      bootNonce: 'nonce-aaa-1111',
      instanceId: instA.instanceId
    });
    assert.equal(verifiedShifted.status, 'match');

    // 3c) 显式指定被占用端口（allowFallback: false）时拒绝静默冲突
    await assert.rejects(
      () => listenSafely(instA.app, {
        startPort: fakePort,
        host: '127.0.0.1',
        allowFallback: false,
        bootNonce: 'nonce-aaa-1111',
        instanceId: instA.instanceId
      }),
      (err) => err?.code === 'EADDRINUSE' && /已被本机其他服务占用/.test(err.message)
    );

    // 4) 模拟 Open WebUI 仅占用 IPv6 [::1] 时，listenSafely(host='0.0.0.0') 也能双栈感知并避让（防止 macOS 影子绑定）
    fakeV6 = http.createServer((req, res) => res.writeHead(200).end('open-webui-v6'));
    const v6Bound = await new Promise((resolve) => {
      fakeV6.once('error', () => resolve(false));
      fakeV6.listen(0, '::1', () => resolve(true));
    });
    if (v6Bound) {
      const v6Port = fakeV6.address().port;
      const v6Probe = await probePortDualStack(v6Port);
      assert.equal(v6Probe.occupied, true);
      assert.equal(v6Probe.ipv6, true);

      const v6Res = await listenSafely(instB.app, {
        startPort: v6Port,
        host: '0.0.0.0',
        allowFallback: true,
        maxScan: 20,
        bootNonce: 'nonce-bbb-2222',
        instanceId: instB.instanceId
      });
      shiftedV6Srv = v6Res.server;
      assert.equal(v6Res.shifted, true);
      assert.notEqual(v6Res.port, v6Port);
      assert.ok(v6Res.skippedPorts.some((s) => s.port === v6Port && s.reason.includes('IPv6')));
    }
  } finally {
    if (shiftedV6Srv) await new Promise((r) => shiftedV6Srv.close(r));
    if (fakeV6 && fakeV6.listening) await new Promise((r) => fakeV6.close(r));
    if (shiftedSrv) await new Promise((r) => shiftedSrv.close(r));
    await new Promise((r) => fakeOpenWebUI.close(r));
    await new Promise((r) => srvA.close(r));
    await new Promise((r) => srvB.close(r));
    instA.channel.shutdown();
    instB.channel.shutdown();
    instA.store.close();
    instB.store.close();
  }
});
