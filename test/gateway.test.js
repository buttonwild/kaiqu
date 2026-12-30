import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { Gateway } from '../src/gateway.js';
import { demoBot } from '../src/bot/demo-bot.js';
import { loadConfig } from '../src/config.js';
import { loadBotHandler } from '../src/bot/index.js';

const silentLogger = { log() {}, warn() {}, error() {} };

function setup(configOverrides = {}) {
  const store = new Store(':memory:');
  const config = loadConfig({
    CHANNEL_MODE: 'mock',
    RATE_LIMIT_PER_MINUTE: '100',
    ...configOverrides
  });
  let clock = 1_800_000_000_000;
  const calls = [];
  const handler = {
    handle: async (ctx) => {
      calls.push(ctx);
      return demoBot.handle(ctx);
    }
  };
  const gateway = new Gateway({ store, handler, config, logger: silentLogger, now: () => clock });
  async function inbound(wechatUserId, text) {
    const sent = [];
    const res = await gateway.handleInbound({ wechatUserId, text, send: async (t) => sent.push(t) });
    return { ...res, sent };
  }
  function makeInvite(overrides = {}) {
    return store.createInvite({
      code: `code${Math.random().toString(36).slice(2, 10)}`,
      title: '测试邀请',
      note: '',
      maxUses: 0,
      autoApprove: true,
      expiresAt: null,
      createdAt: clock,
      ...overrides
    });
  }
  async function connectUser(invite, wechatUserId, extra = {}) {
    return gateway.completeConnect({
      inviteId: invite.id,
      wechatUserId,
      ilinkBotId: `bot-${wechatUserId}`,
      token: `tok-${wechatUserId}`,
      baseUrl: 'https://ilink.example.test',
      mode: 'ilink',
      now: clock,
      ...extra
    });
  }
  return {
    store,
    config,
    gateway,
    inbound,
    calls,
    makeInvite,
    connectUser,
    advance: (ms) => {
      clock += ms;
    }
  };
}

test('未授权用户首次发消息：自动建待审核档案并收到引导', async () => {
  const { store, inbound } = setup();
  const res = await inbound('wx_alice', '你好');
  assert.equal(res.outcome, 'unknown');
  assert.match(res.sent[0], /还没有访问权限/);
  const user = store.getUserByWechat('wx_alice');
  assert.equal(user.status, 'pending');
  assert.equal(user.source, 'direct');

  const again = await inbound('wx_alice', '菜单');
  assert.equal(again.outcome, 'pending');
  assert.match(again.sent[0], /等待管理员审核/);
});

test('直接回复「申请」进入待审核，并记录申请日志', async () => {
  const { store, inbound } = setup();
  const res = await inbound('wx_apply', '申请');
  assert.equal(res.outcome, 'applied');
  assert.match(res.sent[0], /申请已提交/);
  const user = store.getUserByWechat('wx_apply');
  assert.equal(user.status, 'pending');
  const logs = store.listLogs({ limit: 10 }).map((l) => l.action);
  assert.ok(logs.includes('user.request'));
});

test('扫码开启个人 ClawBot（自动通过）→ 写入独立通道凭证，立即可对话', async () => {
  const { store, inbound, makeInvite, connectUser } = setup();
  const invite = makeInvite({ maxUses: 5 });

  const conn = await connectUser(invite, 'wx_bob');
  assert.equal(conn.ok, true);
  assert.equal(conn.outcome, 'connected');

  const user = store.getUserByWechat('wx_bob');
  assert.equal(user.status, 'active');
  assert.equal(user.source, 'invite');
  assert.equal(user.inviteId, invite.id);
  assert.equal(store.getInvite(invite.id).usedCount, 1);

  const acc = store.getBotAccount(user.id);
  assert.equal(acc.status, 'connected');
  assert.equal(acc.token, 'tok-wx_bob');
  assert.equal(acc.ilinkBotId, 'bot-wx_bob');

  const chat = await inbound('wx_bob', '菜单');
  assert.equal(chat.outcome, 'replied');
  assert.match(chat.sent[0], /服务菜单/);

  const account = await inbound('wx_bob', '我的账号');
  assert.match(account.sent[0], new RegExp(user.displayName));
});

test('移除权限后立即拒绝，恢复后重新可用', async () => {
  const { store, inbound, makeInvite, connectUser, calls } = setup();
  const invite = makeInvite();
  await connectUser(invite, 'wx_bob');
  const bob = store.getUserByWechat('wx_bob');
  assert.equal(bob.status, 'active');

  store.updateUser(bob.id, { status: 'revoked', revokedAt: 1_800_000_000_000 });
  const before = calls.length;
  const denied = await inbound('wx_bob', '菜单');
  assert.equal(denied.outcome, 'revoked');
  assert.match(denied.sent[0], /访问权限已被移除/);
  assert.equal(calls.length, before, '被移除权限的用户不应进入业务机器人');
  assert.equal(store.getUser(bob.id).messageCount, 0);

  store.updateUser(bob.id, { status: 'active', revokedAt: null });
  const ok = await inbound('wx_bob', '菜单');
  assert.equal(ok.outcome, 'replied');
  assert.match(ok.sent[0], /服务菜单/);
});

test('已移除权限的微信不能通过再扫邀请码重新进入', async () => {
  const { store, makeInvite, connectUser } = setup();
  const invite = makeInvite();
  await connectUser(invite, 'wx_bob');
  const bob = store.getUserByWechat('wx_bob');
  store.updateUser(bob.id, { status: 'revoked' });

  const retry = await connectUser(invite, 'wx_bob', { token: 'new-token-blocked' });
  assert.equal(retry.ok, false);
  assert.equal(retry.reason, 'revoked');
  assert.equal(store.getUser(bob.id).status, 'revoked');
  assert.notEqual(store.getBotAccount(bob.id).token, 'new-token-blocked');
});

test('已授权用户重新扫码（如凭证过期重连）：刷新凭证且不额外占用邀请名额', async () => {
  const { store, makeInvite, connectUser } = setup();
  const invite = makeInvite({ maxUses: 1 });
  const first = await connectUser(invite, 'wx_bob', { token: 'old-token' });
  assert.equal(first.ok, true);
  assert.equal(store.getInvite(invite.id).usedCount, 1);

  const bob = store.getUserByWechat('wx_bob');
  store.updateBotAccount(bob.id, { status: 'expired' });

  const reconn = await connectUser(invite, 'wx_bob', { token: 'fresh-token' });
  assert.equal(reconn.ok, true);
  assert.equal(reconn.outcome, 'reconnected');
  assert.equal(store.getInvite(invite.id).usedCount, 1, '重连不应重复扣减名额');
  assert.equal(store.getBotAccount(bob.id).token, 'fresh-token');
  assert.equal(store.getBotAccount(bob.id).status, 'connected');
});

test('需人工审核的邀请：开启后进入待审核，审核通过前不触发 AI 服务', async () => {
  const { store, inbound, makeInvite, connectUser, calls } = setup();
  const invite = makeInvite({ autoApprove: false });
  const res = await connectUser(invite, 'wx_eve');
  assert.equal(res.ok, true);
  assert.equal(res.outcome, 'connected_pending');
  const eve = store.getUserByWechat('wx_eve');
  assert.equal(eve.status, 'pending');
  assert.equal(store.getInvite(invite.id).usedCount, 1, '待审核也占用邀请名额');

  const before = calls.length;
  const chat = await inbound('wx_eve', '菜单');
  assert.equal(chat.outcome, 'pending');
  assert.equal(calls.length, before);
});

test('邀请名额用完、过期或作废后，新用户无法再扫码接入', async () => {
  const { store, makeInvite, connectUser, advance } = setup();

  const limited = makeInvite({ maxUses: 1 });
  assert.equal((await connectUser(limited, 'wx_u1')).ok, true);
  const full = await connectUser(limited, 'wx_u2');
  assert.equal(full.ok, false);
  assert.equal(full.reason, 'invite_exhausted');

  const revokedInv = makeInvite();
  store.updateInviteStatus(revokedInv.id, 'revoked');
  const r2 = await connectUser(revokedInv, 'wx_u3');
  assert.equal(r2.ok, false);
  assert.equal(r2.reason, 'invite_revoked');

  const expiring = makeInvite({ expiresAt: 1_800_000_000_000 + 1000 });
  advance(5000);
  const r3 = await connectUser(expiring, 'wx_u4');
  assert.equal(r3.ok, false);
  assert.equal(r3.reason, 'invite_expired');
});

test('消息频率限制', async () => {
  const { inbound, makeInvite, connectUser } = setup({ RATE_LIMIT_PER_MINUTE: '2' });
  const invite = makeInvite();
  await connectUser(invite, 'wx_rate');
  assert.equal((await inbound('wx_rate', '菜单')).outcome, 'replied');
  assert.equal((await inbound('wx_rate', '菜单')).outcome, 'replied');
  const blocked = await inbound('wx_rate', '菜单');
  assert.equal(blocked.outcome, 'rate_limited');
  assert.equal(blocked.sent.length, 0);
});

test('业务机器人异常时返回兜底提示，不泄漏堆栈', async () => {
  const { gateway, makeInvite, connectUser } = setup();
  const invite = makeInvite();
  await connectUser(invite, 'wx_crash');
  gateway.handler = {
    handle: async () => {
      throw new Error('boom secret');
    }
  };
  const sent = [];
  const res = await gateway.handleInbound({ wechatUserId: 'wx_crash', text: '你好', send: async (t) => sent.push(t) });
  assert.equal(res.outcome, 'handler_error');
  assert.match(sent[0], /服务暂时不可用/);
  assert.doesNotMatch(sent[0], /boom secret/);
});

test('默认机器人加载器：未配置业务助手时回退示例机器人，配置后自动切到业务智能体路由', async () => {
  const store = new Store(':memory:');
  const config = loadConfig({ CHANNEL_MODE: 'mock' });
  const handler = await loadBotHandler(config, silentLogger, { store });
  const user = store.createUser({ displayName: '林晓', wechatUserId: 'wx_auto', status: 'active' });
  const ctx = { text: '菜单', user, history: [], bot: { name: 'AI 助手' }, platform: { now: () => Date.now() } };

  // 0 个启用中的业务助手 → 走 demoBot
  const demoReply = await handler.handle(ctx);
  assert.match(demoReply, /服务菜单/);

  // 新增启用中的业务助手 → 自动切换到 agent-hub-bot（无需改 .env）
  store.createAgent({ name: '我的AI', description: '问答', type: 'http', config: { url: 'http://127.0.0.1:9/chat' }, enabled: true, isDefault: true });
  const hubReply = await handler.handle({ ...ctx, text: '/助手' });
  assert.match(hubReply, /我的AI/);
  store.close();
});
