import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { loadConfig } from '../src/config.js';
import { initAdminPassword } from '../src/auth.js';
import { Gateway } from '../src/gateway.js';
import { ChannelManager } from '../src/channel/manager.js';
import { createWebApp } from '../src/web/app.js';
import { demoBot } from '../src/bot/demo-bot.js';

const silentLogger = { log() {}, warn() {}, error() {} };

async function startPlatform(overrides = {}) {
  const store = new Store(':memory:');
  const config = loadConfig({
    CHANNEL_MODE: 'mock',
    ADMIN_PASSWORD: 'test-password-123',
    RATE_LIMIT_PER_MINUTE: '200',
    PUBLIC_URL: 'http://localhost:3000',
    ...overrides
  });
  initAdminPassword(store, config);
  const gateway = new Gateway({ store, handler: demoBot, config, logger: silentLogger });
  const channel = new ChannelManager({ store, config, logger: silentLogger });
  channel.setInboundHandler((env) => gateway.handleInbound(env));
  channel.setConnectHandler((info) => gateway.completeConnect(info));
  const app = createWebApp({ store, config, channel, gateway, logger: silentLogger });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  let cookie = '';
  async function request(method, path, { body, headers = {}, useCookie = true } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(useCookie && cookie ? { Cookie: cookie } : {}),
        ...headers
      },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      const pair = setCookie.split(';')[0];
      cookie = pair.endsWith('=') ? '' : pair;
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* non-JSON */
    }
    return { status: res.status, data };
  }

  const adminHeaders = { 'X-Requested-With': 'claw-admin' };
  async function admin(method, path, opts = {}) {
    return request(method, path, { ...opts, headers: { ...adminHeaders, ...(opts.headers || {}) } });
  }
  async function login(password = 'test-password-123') {
    return request('POST', '/api/auth/login', { body: { password }, useCookie: false });
  }
  async function close() {
    await new Promise((resolve) => server.close(resolve));
    channel.shutdown();
    store.close();
  }
  return { store, config, gateway, channel, request, admin, login, close, base };
}

test('管理端鉴权：未登录 401、错误密码 401、正确密码可登录、登出后失效', async () => {
  const p = await startPlatform();
  try {
    assert.equal((await p.request('GET', '/api/users', { useCookie: false })).status, 401);
    assert.equal((await p.login('wrong-password')).status, 401);
    const ok = await p.login();
    assert.equal(ok.status, 200);
    assert.equal((await p.request('GET', '/api/auth/me', { useCookie: true })).status, 200);
    assert.equal((await p.request('POST', '/api/auth/logout', { headers: { 'X-Requested-With': 'claw-admin' } })).status, 200);
    assert.equal((await p.request('GET', '/api/auth/me')).status, 401);
  } finally {
    await p.close();
  }
});

test('管理端写操作缺少校验头返回 403', async () => {
  const p = await startPlatform();
  try {
    await p.login();
    const res = await p.request('POST', '/api/invites', { body: { title: '无校验头' } });
    assert.equal(res.status, 403);
  } finally {
    await p.close();
  }
});

test('完整流程：创建邀请 → 扫码开启个人 ClawBot → 自动开通 → 对话 → 移除权限立即失效 → 断开通道与删除', async () => {
  const p = await startPlatform();
  try {
    await p.login();

    // 创建邀请
    const created = await p.admin('POST', '/api/invites', {
      body: { title: '种子用户邀请', note: '欢迎体验', maxUses: 10, expiresInHours: 24, autoApprove: true }
    });
    assert.equal(created.status, 200);
    const invite = created.data.invite;
    assert.match(invite.joinUrl, /^http:\/\/localhost:3000\/join\?invite=/);

    // 邀请二维码
    const qr = await p.admin('GET', `/api/invites/${invite.id}/qr`);
    assert.equal(qr.status, 200);
    assert.match(qr.data.dataUrl, /^data:image\/png;base64,/);

    // 落地页预览 & 发起连接会话
    const preview = await p.request('GET', `/api/join/invites/${invite.code}`, { useCookie: false });
    assert.equal(preview.status, 200);
    assert.equal(preview.data.usable, true);
    assert.equal(preview.data.mode, 'mock');
    assert.equal(preview.data.botName, 'AI 助手');

    const conn = await p.request('POST', `/api/join/${invite.code}/connect`, { useCookie: false });
    assert.equal(conn.status, 200);
    const sessionId = conn.data.sessionId;
    assert.match(sessionId, /^cn_/);
    assert.equal(conn.data.status, 'waiting');

    // 轮询会话仍等待确认
    const waiting = await p.request('GET', `/api/join/sessions/${sessionId}`, { useCookie: false });
    assert.equal(waiting.data.status, 'waiting');

    // 模拟用户在微信中确认开启自己的 ClawBot
    const confirmed = await p.request('POST', `/api/join/sessions/${sessionId}/mock-confirm`, {
      body: { wechatUserId: 'wx_api_alice' },
      useCookie: false
    });
    assert.equal(confirmed.status, 200);
    assert.equal(confirmed.data.status, 'confirmed');
    assert.equal(confirmed.data.userStatus, 'active');

    // 落地页轮询到已开通
    const done = await p.request('GET', `/api/join/sessions/${sessionId}`, { useCookie: false });
    assert.equal(done.data.status, 'confirmed');
    assert.equal(done.data.userStatus, 'active');

    // 用户列表 & 通道列表均出现该用户
    const users = await p.admin('GET', '/api/users?status=active');
    assert.equal(users.data.items.length, 1);
    const alice = users.data.items[0];
    assert.equal(alice.wechatUserId, 'wx_api_alice');
    assert.equal(alice.source, 'invite');
    assert.equal(alice.bot.status, 'mock');
    assert.equal(users.data.counts.active, 1);

    const botInfo = await p.admin('GET', '/api/bot');
    assert.equal(botInfo.data.channels.length, 1);
    assert.equal(botInfo.data.channels[0].userId, alice.id);

    // 正常对话
    const chat = await p.admin('POST', '/api/mock/inbound', { body: { wechatUserId: 'wx_api_alice', text: '菜单' } });
    assert.equal(chat.data.outcome, 'replied');
    assert.match(chat.data.replies[0], /服务菜单/);

    // active 用户不允许直接删除
    assert.equal((await p.admin('DELETE', `/api/users/${alice.id}`)).status, 409);

    // 移除权限
    const revoked = await p.admin('POST', `/api/users/${alice.id}/revoke`, { body: { reason: '测试到期' } });
    assert.equal(revoked.status, 200);
    assert.equal(revoked.data.user.status, 'revoked');
    assert.equal(revoked.data.notified, true);

    // 移除后立即拒绝，业务机器人不再响应
    const denied = await p.admin('POST', '/api/mock/inbound', { body: { wechatUserId: 'wx_api_alice', text: '菜单' } });
    assert.equal(denied.data.outcome, 'revoked');
    assert.match(denied.data.replies[0], /访问权限已被移除/);

    // 会话记录里能看到移除通知与后续拒绝记录
    const detail = await p.admin('GET', `/api/users/${alice.id}`);
    assert.ok(detail.data.bot);
    const contents = detail.data.messages.map((m) => m.content).join('\n');
    assert.match(contents, /访问权限已被移除/);

    // 断开用户微信通道
    const disc = await p.admin('POST', `/api/users/${alice.id}/disconnect`);
    assert.equal(disc.status, 200);
    assert.equal(disc.data.bot.status, 'disconnected');

    // 恢复后再移除，然后删除
    assert.equal((await p.admin('POST', `/api/users/${alice.id}/restore`)).data.user.status, 'active');
    assert.equal((await p.admin('POST', `/api/users/${alice.id}/revoke`)).status, 200);
    assert.equal((await p.admin('DELETE', `/api/users/${alice.id}`)).status, 200);
    assert.equal((await p.admin('GET', `/api/users/${alice.id}`)).status, 404);
  } finally {
    await p.close();
  }
});

test('需人工审核的邀请：用户扫码开启后待审核，管理员通过后落地页同步更新并可对话', async () => {
  const p = await startPlatform();
  try {
    await p.login();
    const invite = (await p.admin('POST', '/api/invites', { body: { title: '人工审核邀请', autoApprove: false } })).data.invite;
    const conn = await p.request('POST', `/api/join/${invite.code}/connect`, { useCookie: false });
    const confirmed = await p.request('POST', `/api/join/sessions/${conn.data.sessionId}/mock-confirm`, {
      body: { wechatUserId: 'wx_manual' },
      useCookie: false
    });
    assert.equal(confirmed.data.status, 'confirmed');
    assert.equal(confirmed.data.userStatus, 'pending');

    // 待审核不能使用业务机器人
    const blocked = await p.admin('POST', '/api/mock/inbound', { body: { wechatUserId: 'wx_manual', text: '菜单' } });
    assert.equal(blocked.data.outcome, 'pending');

    const pending = await p.admin('GET', '/api/users?status=pending');
    const user = pending.data.items[0];

    const approved = await p.admin('POST', `/api/users/${user.id}/approve`);
    assert.equal(approved.status, 200);
    assert.equal(approved.data.user.status, 'active');

    // 落地页再查会话状态，实时变成 active
    const polled = await p.request('GET', `/api/join/sessions/${conn.data.sessionId}`, { useCookie: false });
    assert.equal(polled.data.userStatus, 'active');

    const chat = await p.admin('POST', '/api/mock/inbound', { body: { wechatUserId: 'wx_manual', text: '我的账号' } });
    assert.equal(chat.data.outcome, 'replied');
    assert.match(chat.data.replies[0], /我的账号/);

    // 重复通过返回 409
    assert.equal((await p.admin('POST', `/api/users/${user.id}/approve`)).status, 409);
  } finally {
    await p.close();
  }
});

test('邀请作废后落地页不可再发起连接，旧未确认会话确认时也被拒', async () => {
  const p = await startPlatform();
  try {
    await p.login();
    const { data } = await p.admin('POST', '/api/invites', { body: { title: '临时邀请', maxUses: 0, expiresInHours: 0 } });
    const invite = data.invite;
    const conn = await p.request('POST', `/api/join/${invite.code}/connect`, { useCookie: false });
    assert.equal(conn.status, 200);

    assert.equal((await p.admin('POST', `/api/invites/${invite.id}/revoke`)).status, 200);
    const preview = await p.request('GET', `/api/join/invites/${invite.code}`, { useCookie: false });
    assert.equal(preview.data.usable, false);
    assert.equal(preview.data.reason, 'revoked');
    assert.equal((await p.request('POST', `/api/join/${invite.code}/connect`, { useCookie: false })).status, 410);

    const late = await p.request('POST', `/api/join/sessions/${conn.data.sessionId}/mock-confirm`, {
      body: { wechatUserId: 'wx_late' },
      useCookie: false
    });
    assert.equal(late.data.status, 'rejected');
    assert.equal(late.data.reason, 'invite_revoked');

    assert.equal((await p.request('GET', '/api/join/invites/not-exist', { useCookie: false })).status, 404);
  } finally {
    await p.close();
  }
});

test('修改话术与助手名称后，新消息使用新配置', async () => {
  const p = await startPlatform();
  try {
    await p.login();
    const patch = await p.admin('PATCH', '/api/settings', {
      body: { bot_name: '售后助手', msg_pending: '「{bot}」审核中，请稍候。', unknown_field: 'ignored' }
    });
    assert.equal(patch.status, 200);
    assert.equal(patch.data.settings.bot_name, '售后助手');
    assert.equal(patch.data.settings.unknown_field, undefined);

    const { data } = await p.admin('POST', '/api/invites', { body: { title: '话术测试', autoApprove: false } });
    const conn = await p.request('POST', `/api/join/${data.invite.code}/connect`, { useCookie: false });
    await p.request('POST', `/api/join/sessions/${conn.data.sessionId}/mock-confirm`, {
      body: { wechatUserId: 'wx_name' },
      useCookie: false
    });
    const pendingMsg = await p.admin('POST', '/api/mock/inbound', { body: { wechatUserId: 'wx_name', text: '你好' } });
    assert.equal(pendingMsg.data.replies[0], '「售后助手」审核中，请稍候。');
  } finally {
    await p.close();
  }
});

test('概览接口返回统计数据与最近动态；日志、审计校验与导出均可用', async () => {
  const p = await startPlatform();
  try {
    await p.login();
    await p.admin('POST', '/api/mock/inbound', { body: { wechatUserId: 'wx_overview', text: '你好' } });
    const overview = await p.admin('GET', '/api/overview');
    assert.equal(overview.status, 200);
    assert.equal(overview.data.stats.totalUsers, 1);
    assert.equal(overview.data.stats.pendingUsers, 1);
    assert.equal(overview.data.daily.length, 7);
    assert.equal(overview.data.bot.mode, 'mock');
    assert.match(overview.data.instance.id, /^[0-9a-f]{8}$/);
    assert.equal(overview.data.instance.watermarkEnabled, false);
    assert.ok(overview.data.recentLogs.length >= 1);
    assert.ok(overview.data.recentUsers.length >= 1);
    const logs = await p.admin('GET', '/api/logs');
    assert.equal(logs.status, 200);
    assert.ok(logs.data.items.some((l) => l.action === 'admin.login'));
    const verify = await p.admin('GET', '/api/audit/verify');
    assert.equal(verify.status, 200);
    assert.equal(verify.data.ok, true);
    const exp = await p.admin('GET', '/api/audit/export?format=jsonl');
    assert.equal(exp.status, 200);
    assert.ok(p.store.listLogs({ limit: 100 }).length >= 2);
  } finally {
    await p.close();
  }
});

test('零 .env 桌面体验：首次网页设置密码、后台实时切换通道与目录浏览器接口', async () => {
  const p = await startPlatform({ ADMIN_PASSWORD: '' });
  try {
    // 1) 未传 ADMIN_PASSWORD 时，初始化状态为 false，可在网页直接设置密码并登录
    const st1 = await p.request('GET', '/api/auth/status', { useCookie: false });
    assert.equal(st1.status, 200);
    assert.equal(st1.data.initialized, false);

    assert.equal((await p.request('POST', '/api/auth/setup', { body: { password: '123' }, useCookie: false })).status, 400);
    const setup = await p.request('POST', '/api/auth/setup', { body: { password: 'my-strong-pass' }, useCookie: false });
    assert.equal(setup.status, 200);
    // 已设置后禁止再次初始化
    assert.equal((await p.request('POST', '/api/auth/setup', { body: { password: 'another-pass' }, useCookie: false })).status, 409);

    // 2) 后台实时修改通道模式与对外地址（无需改 .env 或重启）
    const botBefore = await p.admin('GET', '/api/bot');
    assert.equal(botBefore.data.channelConfig.mode, 'mock');
    const switched = await p.admin('PATCH', '/api/channel/config', {
      body: { mode: 'ilink', publicUrl: 'https://bot.example.com' }
    });
    assert.equal(switched.status, 200);
    assert.equal(switched.data.channelConfig.mode, 'ilink');
    assert.equal(switched.data.channelConfig.publicUrl, 'https://bot.example.com');
    assert.equal(p.store.getSetting('channel_mode'), 'ilink');
    assert.equal(p.store.getSetting('public_url'), 'https://bot.example.com');

    // 3) 目录浏览器与本机工具探测接口可用
    const dirs = await p.admin('GET', '/api/fs/dirs');
    assert.equal(dirs.status, 200);
    assert.equal(dirs.data.ok, true);
    assert.ok(Array.isArray(dirs.data.dirs));

    const disc = await p.admin('GET', '/api/agents/discover');
    assert.equal(disc.status, 200);
    assert.equal(disc.data.tools.length, 3);
  } finally {
    await p.close();
  }
});
