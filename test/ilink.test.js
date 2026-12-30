import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Store } from '../src/store.js';
import { loadConfig } from '../src/config.js';
import { initAdminPassword } from '../src/auth.js';
import { Gateway } from '../src/gateway.js';
import { ChannelManager, extractText, splitText } from '../src/channel/manager.js';
import { createWebApp } from '../src/web/app.js';
import { extractWatermark } from '../src/watermark.js';
import { demoBot } from '../src/bot/demo-bot.js';
import { sleep } from '../src/util.js';

const silentLogger = { log() {}, warn() {}, error() {} };

async function waitFor(predicate, { timeout = 3000, interval = 15, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await sleep(interval);
  }
  throw new Error(`等待超时: ${label}`);
}

/**
 * 支持多用户并发登录与独立轮询的假 iLink 服务：
 * 每次 get_bot_qrcode 分配一个独立 qr key，每个用户确认后拿到各自专属的 bot_token 与更新队列。
 */
async function createFakeIlink() {
  const state = {
    baseUrl: '',
    qrSeq: 0,
    sessions: new Map(), // qrcode -> { script, token, botId, userId, verifyCodes }
    tokens: new Map(), // token -> { userId, botId, pendingUpdates, sent, typing, updatesCalls, cursorSeq, expireNext }
    nextLoginPlan: [] // queue of { script, token, botId, userId }
  };

  function getOrCreateAccount(token, { userId, botId }) {
    if (!state.tokens.has(token)) {
      state.tokens.set(token, {
        userId,
        botId,
        pendingUpdates: [],
        sent: [],
        typing: [],
        updatesCalls: 0,
        cursorSeq: 0,
        expireNext: false
      });
    }
    return state.tokens.get(token);
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://placeholder');
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    const json = (obj, code = 200) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };

    const bearer = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const account = bearer ? state.tokens.get(bearer) : null;

    switch (url.pathname) {
      case '/ilink/bot/get_bot_qrcode': {
        state.qrSeq += 1;
        const qrcode = `qr-key-${state.qrSeq}`;
        const plan = state.nextLoginPlan.shift() || {
          script: ['wait', 'confirmed'],
          token: `bot-token-${state.qrSeq}`,
          botId: `bot-${state.qrSeq}`,
          userId: `wx-user-${state.qrSeq}`
        };
        state.sessions.set(qrcode, { ...plan, script: [...plan.script], verifyCodes: [] });
        return json({ qrcode, qrcode_img_content: `https://liteapp.weixin.qq.com/q/${qrcode}` });
      }
      case '/ilink/bot/get_qrcode_status': {
        const qr = url.searchParams.get('qrcode');
        const sess = state.sessions.get(qr);
        if (!sess) return json({ status: 'expired' });
        if (url.searchParams.get('verify_code')) sess.verifyCodes.push(url.searchParams.get('verify_code'));
        const status = sess.script.shift() || 'confirmed';
        if (status === 'confirmed') {
          getOrCreateAccount(sess.token, { userId: sess.userId, botId: sess.botId });
          return json({
            status: 'confirmed',
            bot_token: sess.token,
            ilink_bot_id: sess.botId,
            ilink_user_id: sess.userId,
            baseurl: state.baseUrl
          });
        }
        return json({ status });
      }
      case '/ilink/bot/getupdates': {
        if (!account) return json({ ret: -14, errmsg: 'invalid token' });
        account.updatesCalls += 1;
        if (account.expireNext) {
          account.expireNext = false;
          return json({ errcode: -14, errmsg: 'session expired' });
        }
        const msgs = account.pendingUpdates.splice(0, account.pendingUpdates.length);
        if (!msgs.length) await sleep(25);
        account.cursorSeq += 1;
        return json({ ret: 0, msgs, get_updates_buf: `cursor-${account.userId}-${account.cursorSeq}` });
      }
      case '/ilink/bot/sendmessage': {
        if (!account) return json({ ret: -14, errmsg: 'invalid token' });
        account.sent.push(body);
        return json({ ret: 0, message_id: `srv-${account.sent.length}` });
      }
      case '/ilink/bot/getconfig':
        return json({ ret: 0, typing_ticket: `ticket-${account?.userId || 'x'}` });
      case '/ilink/bot/sendtyping':
        if (account) account.typing.push(body);
        return json({ ret: 0 });
      default:
        res.writeHead(404);
        res.end('not found');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  state.baseUrl = `http://127.0.0.1:${server.address().port}`;
  return { state, server, close: () => new Promise((resolve) => server.close(resolve)) };
}

function textMessage(fromUserId, text, contextToken, seq = 1) {
  return {
    seq,
    message_id: `m-${seq}-${Math.random().toString(36).slice(2, 6)}`,
    from_user_id: fromUserId,
    message_type: 1,
    context_token: contextToken,
    item_list: [{ type: 1, text_item: { text } }]
  };
}

async function setupIlink(plans = []) {
  const fake = await createFakeIlink();
  fake.state.nextLoginPlan.push(...plans);
  const store = new Store(':memory:');
  const config = loadConfig({
    CHANNEL_MODE: 'ilink',
    ILINK_BASE_URL: fake.state.baseUrl,
    LOGIN_POLL_MS: '10',
    RATE_LIMIT_PER_MINUTE: '200',
    PUBLIC_URL: 'http://localhost:3000'
  });
  const gateway = new Gateway({ store, handler: demoBot, config, logger: silentLogger });
  const channel = new ChannelManager({ store, config, logger: silentLogger });
  channel.setInboundHandler((env) => gateway.handleInbound(env));
  channel.setConnectHandler((info) => gateway.completeConnect(info));
  return { fake, store, config, gateway, channel };
}

test('extractText / splitText 工具函数', () => {
  assert.equal(
    extractText({ item_list: [{ type: 1, text_item: { text: '你好' } }, { type: 3, voice_item: { text: '语音转写' } }] }),
    '你好语音转写'
  );
  assert.equal(extractText({ item_list: [{ type: 2 }, { type: 4 }] }), '[图片][文件]');
  const chunks = splitText('a'.repeat(4000), 1800);
  assert.equal(chunks.length, 3);
  assert.ok(chunks.every((c) => c.length <= 1800));
});

test('多用户各自扫码开启自己的 ClawBot：独立凭证、独立轮询、共享后端服务、互不影响', async () => {
  const env = await setupIlink([
    { script: ['wait', 'scaned', 'confirmed'], token: 'token-alice', botId: 'bot-alice', userId: 'wx_alice' },
    { script: ['wait', 'confirmed'], token: 'token-bob', botId: 'bot-bob', userId: 'wx_bob' }
  ]);
  const { fake, store, channel } = env;
  try {
    const invite = store.createInvite({ code: 'shareqr', title: '共享 AI 助手', autoApprove: true, createdAt: Date.now() });

    // Alice 与 Bob 扫描同一个邀请码，各自开启自己的 ClawBot
    const sA = await channel.startUserConnect(invite);
    const sB = await channel.startUserConnect(invite);
    assert.equal(sA.status, 'waiting');
    assert.match(sA.qrUrl, /^https:\/\/liteapp\.weixin\.qq\.com\/q\//);
    assert.match(sA.qrDataUrl, /^data:image\/png;base64,/);

    await waitFor(
      () => channel.getConnectSession(sA.sessionId).status === 'confirmed' && channel.getConnectSession(sB.sessionId).status === 'confirmed',
      { label: 'Alice 与 Bob 均确认开启' }
    );

    const alice = store.getUserByWechat('wx_alice');
    const bob = store.getUserByWechat('wx_bob');
    assert.equal(alice.status, 'active');
    assert.equal(bob.status, 'active');
    assert.equal(store.getBotAccount(alice.id).token, 'token-alice');
    assert.equal(store.getBotAccount(bob.id).token, 'token-bob');
    assert.equal(channel.status().connectedCount, 2);

    const accA = fake.state.tokens.get('token-alice');
    const accB = fake.state.tokens.get('token-bob');

    // Alice 与 Bob 分别在自己的 ClawBot 发消息 → 各自收到回复（走各自 token）
    accA.pendingUpdates.push(textMessage('wx_alice', '菜单', 'ctx-a1', 1));
    accB.pendingUpdates.push(textMessage('wx_bob', '我的账号', 'ctx-b1', 1));
    await waitFor(() => accA.sent.length >= 1 && accB.sent.length >= 1, { label: '双用户各自收到回复' });

    assert.match(accA.sent[0].msg.item_list[0].text_item.text, /服务菜单/);
    assert.equal(accA.sent[0].msg.context_token, 'ctx-a1');
    assert.match(accB.sent[0].msg.item_list[0].text_item.text, new RegExp(bob.displayName));
    assert.equal(extractWatermark(accA.sent[0].msg.item_list[0].text_item.text), null, '默认不加水印');
    await waitFor(() => accA.typing.length >= 1, { label: 'Alice typing 状态' });

    // 主动通知：只走对应用户的 token
    const okNotify = await channel.notify('wx_alice', '📢 给 Alice 的通知', { userId: alice.id });
    assert.equal(okNotify.delivered, true);
    assert.equal(accA.sent.at(-1).msg.item_list[0].text_item.text, '📢 给 Alice 的通知');
    const failNotify = await channel.notify('wx_never', '📢 通知');
    assert.equal(failNotify.delivered, false);

    // 移除 Alice 权限 → Alice 立即被拒，Bob 仍正常对话
    store.updateUser(alice.id, { status: 'revoked', revokedAt: Date.now() });
    const aBefore = accA.sent.length;
    const bBefore = accB.sent.length;
    accA.pendingUpdates.push(textMessage('wx_alice', '菜单', 'ctx-a2', 2));
    accB.pendingUpdates.push(textMessage('wx_bob', '菜单', 'ctx-b2', 2));
    await waitFor(() => accA.sent.length >= aBefore + 1 && accB.sent.length >= bBefore + 1, { label: 'Alice 被拒而 Bob 正常' });
    assert.match(accA.sent.at(-1).msg.item_list[0].text_item.text, /访问权限已被移除/);
    assert.match(accB.sent.at(-1).msg.item_list[0].text_item.text, /服务菜单/);

    // Alice 凭证失效（-14）→ 只标记 Alice expired，Bob 仍在线且继续收到回复
    accA.expireNext = true;
    await waitFor(() => store.getBotAccount(alice.id).status === 'expired', { label: 'Alice 凭证失效' });
    assert.equal(store.getBotAccount(bob.id).status, 'connected');
    assert.equal(channel.status().connectedCount, 1);
    assert.equal(channel.status().expiredCount, 1);
  } finally {
    channel.shutdown();
    await fake.close();
    store.close();
  }
});

test('用户扫码需输入手机验证码时可提交验证，管理员断开单用户后清理该用户凭证', async () => {
  const env = await setupIlink([
    { script: ['wait', 'need_verifycode', 'scaned', 'confirmed'], token: 'token-v', botId: 'bot-v', userId: 'wx_verify' }
  ]);
  const { fake, store, channel } = env;
  try {
    const invite = store.createInvite({ code: 'verifyinv', title: '验证码测试', autoApprove: true, createdAt: Date.now() });
    const sess = await channel.startUserConnect(invite);
    await waitFor(() => channel.getConnectSession(sess.sessionId).status === 'need_verifycode', { label: '等待验证码' });
    assert.equal(channel.getConnectSession(sess.sessionId).needVerifyCode, true);

    channel.submitConnectVerifyCode(sess.sessionId, '654321');
    await waitFor(() => channel.getConnectSession(sess.sessionId).status === 'confirmed', { label: '验证后连接成功' });
    const qrSess = [...fake.state.sessions.values()][0];
    assert.ok(qrSess.verifyCodes.includes('654321'));

    const user = store.getUserByWechat('wx_verify');
    assert.equal(store.getBotAccount(user.id).status, 'connected');

    await channel.disconnectUser(user.id);
    const acc = store.getBotAccount(user.id);
    assert.equal(acc.status, 'disconnected');
    assert.equal(acc.token, null);
    assert.equal(acc.pollCursor, null);
  } finally {
    channel.shutdown();
    await fake.close();
    store.close();
  }
});

test('二维码过期时会话给出明确状态且不建档', async () => {
  const env = await setupIlink([{ script: ['wait', 'expired'], token: 't', botId: 'b', userId: 'u' }]);
  const { fake, store, channel } = env;
  try {
    const invite = store.createInvite({ code: 'expinv', title: '过期测试', autoApprove: true, createdAt: Date.now() });
    const sess = await channel.startUserConnect(invite);
    await waitFor(() => channel.getConnectSession(sess.sessionId).status === 'expired', { label: '二维码过期' });
    assert.match(channel.getConnectSession(sess.sessionId).error, /过期/);
    assert.equal(store.listUsers({}).length, 0);
  } finally {
    channel.shutdown();
    await fake.close();
    store.close();
  }
});

test('直连微信扫码（无需邀请链接 / 无需公网地址）：默认 ilink、备注昵称、超时报错与已移除用户拦截', async () => {
  assert.equal(loadConfig({}).channelMode, 'ilink', '默认通道应直接启用真实微信 ClawBot（ilink）');

  const fake = await createFakeIlink();
  fake.state.nextLoginPlan.push(
    { script: ['wait', 'confirmed'], token: 'token-zs', botId: 'bot-zs', userId: 'wx_zhangsan' },
    { script: ['wait', 'expired'], token: 'token-exp', botId: 'bot-exp', userId: 'wx_exp' },
    { script: ['wait', 'confirmed'], token: 'token-zs2', botId: 'bot-zs2', userId: 'wx_zhangsan' }
  );
  const store = new Store(':memory:');
  const config = loadConfig({
    ILINK_BASE_URL: fake.state.baseUrl,
    LOGIN_POLL_MS: '10',
    ADMIN_PASSWORD: 'direct-qr-password',
    RATE_LIMIT_PER_MINUTE: '200'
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
  try {
    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'direct-qr-password' })
    });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const H = { Cookie: cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'claw-admin' };

    // 1) 不建任何邀请，直接生成微信官方 ClawBot 二维码（qrUrl 为腾讯原生链接，不是本地 127.0.0.1 链接）
    const createRes = await (await fetch(`${base}/api/connect/qr`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ label: '张三', autoApprove: true })
    })).json();
    const s1 = createRes.session;
    assert.equal(s1.direct, true);
    assert.equal(s1.mode, 'ilink');
    assert.match(s1.qrUrl, /^https:\/\/liteapp\.weixin\.qq\.com\/q\//);
    assert.doesNotMatch(s1.qrUrl, /127\.0\.0\.1|localhost/);
    assert.match(s1.qrDataUrl, /^data:image\/png;base64,/);

    await waitFor(
      async () => (await (await fetch(`${base}/api/connect/sessions/${s1.sessionId}`, { headers: H })).json()).session.status === 'confirmed',
      { label: '直连扫码确认成功' }
    );
    const done1 = (await (await fetch(`${base}/api/connect/sessions/${s1.sessionId}`, { headers: H })).json()).session;
    assert.equal(done1.userDisplayName, '张三');
    assert.equal(done1.userStatus, 'active');
    const zs = store.getUserByWechat('wx_zhangsan');
    assert.equal(zs.displayName, '张三');
    assert.equal(zs.source, 'qr');

    // 张三直接在微信 ClawBot 发消息即收到回复
    const accZs = fake.state.tokens.get('token-zs');
    accZs.pendingUpdates.push(textMessage('wx_zhangsan', '菜单', 'ctx-zs-1', 1));
    await waitFor(() => accZs.sent.length >= 1, { label: '张三收到 AI 回复' });
    assert.match(accZs.sent[0].msg.item_list[0].text_item.text, /服务菜单/);

    // 2) 超时二维码返回明确报错提示重新生成，且不建档
    const s2 = (await (await fetch(`${base}/api/connect/qr`, { method: 'POST', headers: H, body: JSON.stringify({ label: '超时测试' }) })).json()).session;
    await waitFor(
      async () => (await (await fetch(`${base}/api/connect/sessions/${s2.sessionId}`, { headers: H })).json()).session.status === 'expired',
      { label: '直连扫码超时' }
    );
    const exp = (await (await fetch(`${base}/api/connect/sessions/${s2.sessionId}`, { headers: H })).json()).session;
    assert.match(exp.error, /过期|超时/);
    assert.match(exp.error, /重新生成/);
    assert.equal(store.getUserByWechat('wx_exp'), null);

    // 3) 移除权限后，即便重新生成直连二维码扫码也会被拦截
    store.updateUser(zs.id, { status: 'revoked', revokedAt: Date.now() });
    const s3 = (await (await fetch(`${base}/api/connect/qr`, { method: 'POST', headers: H, body: JSON.stringify({}) })).json()).session;
    await waitFor(
      async () => (await (await fetch(`${base}/api/connect/sessions/${s3.sessionId}`, { headers: H })).json()).session.status === 'rejected',
      { label: '已移除用户直连扫码被拒' }
    );
    const rej = (await (await fetch(`${base}/api/connect/sessions/${s3.sessionId}`, { headers: H })).json()).session;
    assert.equal(rej.reason, 'revoked');

    // 4) 会话列表返回全部近期扫码记录
    const list = await (await fetch(`${base}/api/connect/sessions`, { headers: H })).json();
    assert.equal(list.mode, 'ilink');
    assert.ok(list.items.length >= 3);
  } finally {
    await new Promise((r) => server.close(r));
    channel.shutdown();
    await fake.close();
    store.close();
  }
});
