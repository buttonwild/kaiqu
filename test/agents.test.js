import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';
import { loadConfig } from '../src/config.js';
import { Gateway } from '../src/gateway.js';
import { createBot as createAgentHubBot, resolveAgentToken, buildAgentHistory } from '../src/bot/agent-hub-bot.js';
import { buildAgentRuntime, toWechatText, truncateReply, extractHttpAgentResult, normalizeAgentInput } from '../src/agents/index.js';
import { loadBotHandler } from '../src/bot/index.js';

const silentLogger = { log() {}, warn() {}, error() {} };

async function startFakeAgent() {
  const state = { calls: [], mode: 'reply' };
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const payload = raw ? JSON.parse(raw) : {};
    state.calls.push({ headers: req.headers, payload });
    const send = (code, obj, type = 'application/json; charset=utf-8') => {
      res.writeHead(code, { 'content-type': type });
      res.end(typeof obj === 'string' ? obj : JSON.stringify(obj));
    };
    if (state.mode === 'timeout') {
      await new Promise((r) => setTimeout(r, 1150));
      return send(200, { reply: 'too late' });
    }
    if (state.mode === 'auth') return send(401, { error: 'invalid agent token' });
    if (state.mode === 'payloadError') return send(200, { success: false, message: '库存不足，无法下单' });
    if (state.mode === 'plain') return send(200, `纯文本回复:${payload.message?.text}`, 'text/plain; charset=utf-8');
    if (state.mode === 'choices') return send(200, { choices: [{ message: { content: `choices回复:${payload.message?.text}` } }] });
    if (state.mode === 'answer') return send(200, { answer: `answer回复:${payload.message?.text}`, sessionId: 'agent-own-session' });
    return send(200, { reply: `HTTP回复:${payload.message?.text}|用户=${payload.user?.name}|会话=${payload.sessionId}` });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    state,
    url: `http://127.0.0.1:${server.address().port}/chat`,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

function setupHub(envOverrides = {}) {
  const store = new Store(':memory:');
  const config = loadConfig({
    CHANNEL_MODE: 'mock',
    RATE_LIMIT_PER_MINUTE: '200',
    ADMIN_PASSWORD: 'test-password-123',
    PUBLIC_URL: 'http://localhost:3000',
    AGENT_WORKSPACE_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'kaiqu-agents-')),
    ...envOverrides
  });
  const bot = createAgentHubBot({ store, config, logger: silentLogger });
  const gateway = new Gateway({ store, handler: bot, config, logger: silentLogger });
  async function inbound(wechatUserId, text) {
    const sent = [];
    const res = await gateway.handleInbound({ wechatUserId, text, send: async (t) => sent.push(t), messageId: `m_${sent.length}_${Math.random().toString(36).slice(2, 6)}` });
    return { ...res, sent };
  }
  async function addActiveUser(wechatUserId = 'wx_user', displayName = '林晓') {
    const invite = store.createInvite({
      code: `aginv${Math.random().toString(36).slice(2, 9)}`,
      title: 'Agent 测试',
      autoApprove: true,
      createdAt: Date.now()
    });
    await gateway.completeConnect({ inviteId: invite.id, wechatUserId, mode: 'mock' });
    const user = store.getUserByWechat(wechatUserId);
    if (displayName) store.updateUser(user.id, { displayName });
    return store.getUser(user.id);
  }
  function addHttpAgent(fake, overrides = {}) {
    const { config: cfg, ...rest } = overrides;
    const agent = store.createAgent({
      name: '客服助手',
      description: '订单查询与产品咨询',
      type: 'http',
      config: { url: fake.url, token: 'agent-token-1', timeoutMs: 5000, ...(cfg || {}) },
      ...rest
    });
    store.ensureDefaultAgent();
    return store.getAgent(agent.id);
  }
  return { store, config, bot, gateway, inbound, addActiveUser, addHttpAgent };
}

function writeScript(dir, name, content) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, content, { mode: 0o755 });
  return file;
}

/** 写入跨平台（macOS / Linux / Windows）可直接作为 CLI 执行的 Node 脚本包装器。 */
function writeNodeBin(dir, name, jsSource) {
  const base = name.replace(/\.(mjs|js|cmd|sh)$/i, '');
  const mjs = path.join(dir, `${base}.mjs`);
  fs.writeFileSync(mjs, jsSource, 'utf8');
  if (process.platform === 'win32') {
    const cmd = path.join(dir, `${base}.cmd`);
    fs.writeFileSync(cmd, `@echo off\r\n"${process.execPath}" "${mjs}" %*\r\n`, 'utf8');
    return cmd;
  }
  const sh = path.join(dir, base);
  fs.writeFileSync(sh, `#!/bin/sh\nexec "${process.execPath}" "${mjs}" "$@"\n`, { mode: 0o755 });
  return sh;
}

test('协议与文本工具：响应字段兼容、Markdown 转纯文本、历史构造', () => {
  assert.deepEqual(extractHttpAgentResult({ reply: 'a' }).replies, ['a']);
  assert.deepEqual(extractHttpAgentResult({ replies: ['a', 'b'] }).replies, ['a', 'b']);
  assert.deepEqual(extractHttpAgentResult({ data: { answer: 'c' } }).replies, ['c']);
  assert.deepEqual(extractHttpAgentResult({ choices: [{ message: { content: 'd' } }] }).replies, ['d']);
  assert.deepEqual(extractHttpAgentResult({ output: { text: 'e' } }).replies, ['e']);
  assert.deepEqual(extractHttpAgentResult(null, '纯文本').replies, ['纯文本']);
  assert.equal(extractHttpAgentResult({ answer: 'x', sessionId: 's-own' }).sessionId, 's-own');
  assert.equal(extractHttpAgentResult({ data: { session_id: 's-2', reply: 'y' } }).sessionId, 's-2');

  const out = toWechatText('## 标题\n**加粗** 与 [链接](https://example.com)\n```js\nconsole.log(1);\n```');
  assert.ok(out.includes('标题') && out.includes('加粗') && out.includes('链接（https://example.com）') && out.includes('console.log(1);'));
  assert.ok(!out.includes('**') && !out.includes('```'));
  assert.ok(truncateReply('a'.repeat(300), 100).endsWith('…（内容过长已截断）'));

  const history = buildAgentHistory(
    [
      { direction: 'out', content: '🎉 绑定成功欢迎语', createdAt: 100 },
      { direction: 'in', content: '/助手 2 你好', createdAt: 200 },
      { direction: 'out', content: '你好呀', createdAt: 300 },
      { direction: 'in', content: '继续', createdAt: 400 },
      { direction: 'system', content: '[发送失败]', createdAt: 450 }
    ],
    12,
    '继续'
  );
  assert.deepEqual(history, [
    { role: 'user', content: '你好' },
    { role: 'assistant', content: '你好呀' },
    { role: 'user', content: '继续' }
  ]);
});

test('HTTP 业务 Agent：鉴权转发、身份/历史/会话透传、Agent 自管会话 ID、多种响应格式', async () => {
  const fake = await startFakeAgent();
  const env = setupHub();
  try {
    const agent = env.addHttpAgent(fake);
    const user = await env.addActiveUser('wx_lin', '林晓');

    const first = await env.inbound('wx_lin', '帮我查订单');
    assert.equal(first.outcome, 'replied');
    assert.match(first.sent.at(-1), /^HTTP回复:帮我查订单\|用户=林晓\|会话=as_/);
    const call = fake.state.calls[0];
    assert.equal(call.headers.authorization, 'Bearer agent-token-1');
    assert.equal(call.headers['content-type'], 'application/json');
    assert.equal(call.payload.version, 1);
    assert.equal(call.payload.agent.id, agent.id);
    assert.equal(call.payload.agent.name, '客服助手');
    assert.deepEqual(call.payload.user, { id: user.id, name: '林晓', role: 'member' });
    assert.equal(call.payload.message.text, '帮我查订单');
    assert.ok(typeof call.payload.message.messageId === 'string' && call.payload.message.messageId.length > 0);
    assert.match(call.payload.sessionId, /^as_/);
    assert.deepEqual(call.payload.history, [{ role: 'user', content: '帮我查订单' }]);
    const session1 = call.payload.sessionId;
    assert.equal(env.store.getAgentSession(user.id, agent.id), session1);

    // 第二轮：同一会话 ID + 带入上一轮对话
    const second = await env.inbound('wx_lin', '继续');
    const call2 = fake.state.calls[1].payload;
    assert.equal(call2.sessionId, session1);
    assert.equal(call2.history.length, 3);
    assert.deepEqual(call2.history[0], { role: 'user', content: '帮我查订单' });
    assert.equal(call2.history[1].role, 'assistant');
    assert.deepEqual(call2.history[2], { role: 'user', content: '继续' });

    // 多种响应格式
    fake.state.mode = 'plain';
    assert.equal((await env.inbound('wx_lin', '纯文本测试')).sent.at(-1), '纯文本回复:纯文本测试');
    fake.state.mode = 'choices';
    assert.equal((await env.inbound('wx_lin', 'C')).sent.at(-1), 'choices回复:C');
    fake.state.mode = 'answer';
    const answer = await env.inbound('wx_lin', 'A');
    assert.equal(answer.sent.at(-1), 'answer回复:A');
    assert.equal(env.store.getAgentSession(user.id, agent.id), 'agent-own-session', 'Agent 返回的 sessionId 应被持久化');

    const logs = env.store.listLogs({ limit: 30 }).filter((l) => l.action === 'agent.call');
    assert.equal(logs.length, 5);
    assert.ok(logs[0].detail.includes('客服助手') && /· \d+ms/.test(logs[0].detail));
  } finally {
    await fake.close();
  }
});

test('HTTP Agent 异常：401 鉴权失败、业务失败、超时都给出友好提示并写 agent.error', async () => {
  const fake = await startFakeAgent();
  const env = setupHub();
  try {
    env.addHttpAgent(fake, { config: { timeoutMs: 1000 } });
    await env.addActiveUser('wx_err', '测试用户');

    fake.state.mode = 'auth';
    const auth = await env.inbound('wx_err', '你好');
    assert.ok(auth.sent.at(-1).includes('暂时不可用') && auth.sent.at(-1).includes('鉴权失败'));
    assert.ok(!auth.sent.at(-1).includes('agent-token-1'), '不能泄漏 Agent 令牌');

    fake.state.mode = 'payloadError';
    const biz = await env.inbound('wx_err', '下单');
    assert.ok(biz.sent.at(-1).includes('库存不足'));

    fake.state.mode = 'timeout';
    const slow = await env.inbound('wx_err', '慢请求');
    assert.ok(slow.sent.at(-1).includes('响应超时'));

    const errors = env.store.listLogs({ limit: 20 }).filter((l) => l.action === 'agent.error');
    assert.equal(errors.length, 3);
    assert.ok(errors[0].detail.includes('客服助手'));
  } finally {
    await fake.close();
  }
});

test('自定义本地 CLI 业务 Agent：环境变量与参数占位符、JSON 输出、会话续接与重置', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kaiqu-custom-'));
  const script = writeScript(
    dir,
    'agent.mjs',
    `const args = process.argv.slice(2);
const history = JSON.parse(process.env.CLAW_HISTORY_JSON || '[]');
process.stdout.write(JSON.stringify({
  reply: [
    'prompt=' + args[0],
    'tail=' + args[1],
    'user=' + process.env.CLAW_USER_NAME,
    'role=' + process.env.CLAW_USER_ROLE,
    'agent=' + process.env.CLAW_AGENT_NAME,
    'sid=' + process.env.CLAW_SESSION_ID,
    'hist=' + history.length
  ].join(';'),
  sessionId: process.env.CLAW_SESSION_ID
}));
`
  );
  const env = setupHub();
  try {
    const agent = env.store.createAgent({
      name: '工单助手',
      description: '自写业务 Agent 脚本',
      type: 'cli',
      config: { runtime: 'custom', bin: process.execPath, args: [script, '{prompt}', 'tail-arg'], outputFormat: 'json', timeoutMs: 10000 }
    });
    env.store.ensureDefaultAgent();
    const user = await env.addActiveUser('wx_cli', '林晓');

    const first = await env.inbound('wx_cli', '创建工单');
    const text1 = first.sent.at(-1);
    assert.match(text1, /^prompt=创建工单;tail=tail-arg;user=林晓;role=member;agent=工单助手;sid=as_[^;]+;hist=1$/);
    const sid1 = /sid=([^;]+)/.exec(text1)[1];
    assert.equal(env.store.getAgentSession(user.id, agent.id), sid1);

    const second = await env.inbound('wx_cli', '查询进度');
    assert.match(second.sent.at(-1), new RegExp(`sid=${sid1};hist=3$`), '第二轮应沿用会话 ID 并带入 3 条历史');

    const reset = await env.inbound('wx_cli', '新对话');
    assert.ok(reset.sent.at(-1).includes('开启新对话'));
    assert.equal(env.store.getAgentSession(user.id, agent.id), null);
    const third = await env.inbound('wx_cli', '重新开始');
    const sid3 = /sid=([^;]+)/.exec(third.sent.at(-1))[1];
    assert.notEqual(sid3, sid1, '新对话后应生成新的会话 ID');
    assert.match(third.sent.at(-1), /hist=1$/);

    // 未安装的命令：管理端测试接口应返回可读错误
    const runtime = buildAgentRuntime(
      { id: 'agt_missing', name: '缺失助手', type: 'cli', config: { runtime: 'custom', bin: 'definitely-not-a-real-binary-xyz', args: [], outputFormat: 'text' } },
      { workspaceDir: env.config.agentHub.workspaceDir, logger: silentLogger }
    );
    await assert.rejects(
      () => runtime.invoke({ text: 'hi', user: { id: 'u1', displayName: 'x', role: 'member' }, history: [], sessionId: 'as_x' }),
      (err) => err.code === 'ESPAWN'
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('本地 AI 工具预设：Claude Code / Codex / WorkBuddy 无头调用、安全默认参数、续聊与失效重试', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kaiqu-presets-'));
  const argsLog = path.join(dir, 'claude-args.log');
  const claude = writeNodeBin(
    dir,
    'fake-claude',
    `import fs from 'node:fs';
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(argsLog)}, '---CALL---\\n' + args.map((a) => 'ARG:' + a).join('\\n') + '\\n');
const rIdx = args.indexOf('--resume');
const resumeVal = rIdx >= 0 ? args[rIdx + 1] : '';
if (resumeVal === 's-claude-1') {
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'claude-resumed', session_id: 's-claude-1' }));
} else if (resumeVal === 'stale') {
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: 'No conversation found with session ID stale' }));
} else {
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'claude-fresh', session_id: 's-claude-1' }));
}
`
  );
  const codex = writeNodeBin(
    dir,
    'fake-codex',
    `const args = process.argv.slice(2);
console.log(JSON.stringify({ type: 'thread.started', thread_id: 'th-1' }));
const text = args[0] === 'exec' && args[1] === 'resume' ? 'codex-resumed' : 'codex-fresh';
console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } }));
`
  );
  const workbuddy = writeNodeBin(
    dir,
    'fake-codebuddy',
    `const args = process.argv.slice(2);
const rIdx = args.indexOf('--resume');
const resumed = rIdx >= 0 && args[rIdx + 1] === 's-wb-1';
console.log(JSON.stringify({ result: resumed ? 'wb-resumed' : 'wb-fresh', session_id: 's-wb-1', is_error: false }));
`
  );
  const env = setupHub();
  try {
    const a1 = env.store.createAgent({ name: 'Claude Code', type: 'cli', config: { runtime: 'claude-code', bin: claude, timeoutMs: 10000 } });
    const a2 = env.store.createAgent({ name: 'Codex', type: 'cli', config: { runtime: 'codex', bin: codex, timeoutMs: 10000 } });
    const a3 = env.store.createAgent({ name: 'WorkBuddy', type: 'cli', config: { runtime: 'workbuddy', bin: workbuddy, timeoutMs: 10000 } });
    env.store.ensureDefaultAgent();
    const user = await env.addActiveUser('wx_preset', '林晓');

    assert.equal((await env.inbound('wx_preset', '你好')).sent.at(-1), 'claude-fresh');
    assert.equal(env.store.getAgentSession(user.id, a1.id), 's-claude-1');
    assert.equal((await env.inbound('wx_preset', '继续')).sent.at(-1), 'claude-resumed');

    const switched = await env.inbound('wx_preset', '/助手 2 写个函数');
    assert.equal(switched.sent.at(-1), 'codex-fresh');
    assert.equal(env.store.getAgentSession(user.id, a2.id), 'th-1');
    assert.equal((await env.inbound('wx_preset', '继续')).sent.at(-1), 'codex-resumed');

    assert.equal((await env.inbound('wx_preset', '用WorkBuddy 你好')).sent.at(-1), 'wb-fresh');
    assert.equal(env.store.getAgentSession(user.id, a3.id), 's-wb-1');
    assert.equal((await env.inbound('wx_preset', '继续')).sent.at(-1), 'wb-resumed');

    const status = await env.inbound('wx_preset', '/助手 状态');
    assert.ok(status.sent.at(-1).includes('当前助手：WorkBuddy（本地 CLI · WorkBuddy）'));
    assert.ok(status.sent.at(-1).includes('今日调用：6 / 200'));

    // 新对话：清除 CLI 会话，下一轮重新开始
    assert.ok((await env.inbound('wx_preset', '新对话')).sent.at(-1).includes('WorkBuddy'));
    assert.equal(env.store.getAgentSession(user.id, a3.id), null);
    assert.equal((await env.inbound('wx_preset', '重新开始')).sent.at(-1), 'wb-fresh');

    // 过期会话自动新开会话重试
    const claudeAgent = env.store.getAgent(a1.id);
    const runtime = buildAgentRuntime(claudeAgent, { workspaceDir: env.config.agentHub.workspaceDir, logger: silentLogger });
    const retried = await runtime.invoke({
      text: 'hi',
      user: { id: 'u_retry', displayName: 'x', role: 'member' },
      history: [],
      sessionId: 'stale'
    });
    assert.deepEqual(retried.replies, ['claude-fresh']);
    assert.equal(retried.sessionId, 's-claude-1');

    // 核对 Claude Code 参数：默认 --tools "" 禁用本机工具，第二轮带 --resume
    const calls = fs
      .readFileSync(argsLog, 'utf8')
      .split('---CALL---')
      .map((chunk) =>
        chunk
          .split('\n')
          .filter((l) => l.startsWith('ARG:'))
          .map((l) => l.slice(4))
      )
      .filter((args) => args.length);
    assert.equal(calls.length, 4);
    const firstArgs = calls[0];
    assert.ok(firstArgs.includes('--output-format') && firstArgs.includes('json'));
    assert.equal(firstArgs[firstArgs.indexOf('--tools') + 1], '', '--tools 应为空字符串');
    assert.ok(!firstArgs.includes('--resume'));
    assert.ok(calls[1].includes('--resume') && calls[1].includes('s-claude-1'));
    assert.ok(calls[2].includes('--resume') && calls[2].includes('stale'));
    assert.ok(!calls[3].includes('--resume'));

    // 每次成功调用都写入 agent.call
    const audit = env.store.listLogs({ limit: 40 }).filter((l) => l.action === 'agent.call');
    assert.equal(audit.length, 7);
    const details = audit.map((c) => c.detail).join('\n');
    for (const label of ['Claude Code', 'Codex', 'WorkBuddy']) assert.ok(details.includes(label));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('多助手路由：菜单、切换、@ / 自然语言指定、每日额度与未接入指引', async () => {
  const fakeA = await startFakeAgent();
  const fakeB = await startFakeAgent();
  const env = setupHub({ AGENT_DAILY_LIMIT: '2' });
  try {
    // 未接入任何助手
    await env.addActiveUser('wx_route', '林晓');
    const none = await env.inbound('wx_route', '你好');
    assert.ok(none.sent.at(-1).includes('尚未接入可用的业务助手'));

    env.store.createAgent({ name: '客服助手', description: '订单与售后', type: 'http', config: { url: fakeA.url } });
    env.store.createAgent({ name: '技术顾问', description: '技术问题', type: 'http', config: { url: fakeB.url } });
    env.store.ensureDefaultAgent();

    const menu = await env.inbound('wx_route', '/助手');
    assert.ok(menu.sent.at(-1).includes('1. 客服助手 · HTTP 接口') && menu.sent.at(-1).includes('2. 技术顾问'));
    assert.ok(menu.sent.at(-1).includes('✅ 当前'));
    assert.ok(menu.sent.at(-1).includes('订单与售后'));

    // 默认 = 客服助手；第 1 次调用
    const first = await env.inbound('wx_route', '订单查询');
    assert.match(first.sent.at(-1), /^HTTP回复:订单查询/);
    assert.equal(fakeA.state.calls.length, 1);

    // 指定序号 2 并提问：切换到技术顾问并立即调用（第 2 次调用）
    const byIndex = await env.inbound('wx_route', '/助手 2 这个报错怎么修');
    assert.match(byIndex.sent.at(-1), /^HTTP回复:这个报错怎么修/);
    assert.equal(fakeB.state.calls.length, 1);
    assert.equal(env.store.getPref(env.store.getUserByWechat('wx_route').id, 'agent_current'), env.store.listAgents().find((a) => a.name === '技术顾问').id);

    // 达到每日额度
    const limited = await env.inbound('wx_route', '再来一个');
    assert.ok(limited.sent.at(-1).includes('今日业务助手调用次数已达上限（2 次）'));
    assert.equal(fakeB.state.calls.length, 1, '超额时不应调用 Agent');

    // 切换类指令不消耗额度
    const back = await env.inbound('wx_route', '切换 1');
    assert.ok(back.sent.at(-1).includes('已切换到「客服助手」'));
    const at = await env.inbound('wx_route', '@2 额度用完不能问');
    assert.ok(at.sent.at(-1).includes('已达上限'));
    const natural = await env.inbound('wx_route', '用客服助手 也不能问');
    assert.ok(natural.sent.at(-1).includes('已达上限'));
    const missing = await env.inbound('wx_route', '/助手 9 你好');
    assert.ok(missing.sent.at(-1).includes('没有找到「9」'));
    const status = await env.inbound('wx_route', '/助手 状态');
    assert.ok(status.sent.at(-1).includes('今日调用：2 / 2'));
    assert.ok(status.sent.at(-1).includes('当前助手：客服助手'));
  } finally {
    await fakeA.close();
    await fakeB.close();
  }
});

test('配置校验与序列化：token 留空沿用/空串清除、非法地址与类型被拒绝、默认助手自动补位', () => {
  const base = { name: '助手', description: '说明', type: 'http', config: { url: 'http://127.0.0.1:8001/chat', token: 'tok-1', timeoutMs: 30000 } };
  const created = normalizeAgentInput(base, null);
  assert.equal(created.config.token, 'tok-1');
  assert.equal(created.enabled, true);

  // 不传 token → 沿用旧值
  const existing = { name: base.name, description: base.description, type: 'http', config: created.config, enabled: true, isDefault: false };
  const keep = normalizeAgentInput({ config: { url: 'http://127.0.0.1:8001/chat', timeoutMs: 20000 } }, existing);
  assert.equal(keep.config.token, 'tok-1');
  assert.equal(keep.config.timeoutMs, 20000);
  // 空串 → 清除
  const clear = normalizeAgentInput({ config: { url: 'http://127.0.0.1:8001/chat', token: '' } }, existing);
  assert.equal(clear.config.token, '');

  assert.throws(() => normalizeAgentInput({ ...base, config: { url: 'ftp://x' } }), /http/);
  assert.throws(() => normalizeAgentInput({ ...base, type: 'mcp' }), /http 或 cli/);
  assert.throws(() => normalizeAgentInput({ ...base, name: '' }), /名称/);
  assert.throws(() => normalizeAgentInput({ ...base, config: { url: base.config.url, headers: { Authorization: 'x' } } }), /由平台管理/);

  const cli = normalizeAgentInput({ name: '脚本', type: 'cli', config: { runtime: 'custom', bin: 'node', args: 'a.mjs --flag', outputFormat: 'json', timeoutMs: 1000 } }, null);
  assert.deepEqual(cli.config.args, ['a.mjs', '--flag']);
  assert.equal(cli.config.outputFormat, 'json');
  const claude = normalizeAgentInput({ name: 'CC', type: 'cli', config: { runtime: 'claude-code' } }, null);
  assert.equal(claude.config.bin, 'claude');
  const codex = normalizeAgentInput({ name: 'CX', type: 'cli', config: { runtime: 'codex' } }, null);
  assert.equal(codex.config.bin, 'codex');
  assert.equal(codex.config.sandbox, 'read-only');
  const wb = normalizeAgentInput({ name: 'WB', type: 'cli', config: { runtime: 'workbuddy' } }, null);
  assert.equal(wb.config.bin, 'codebuddy');

  assert.equal(resolveAgentToken('1', [{ id: 'a', name: '客服助手' }, { id: 'b', name: '技术顾问' }]), 'a');
  assert.equal(resolveAgentToken('技术顾问', [{ id: 'a', name: '客服助手' }, { id: 'b', name: '技术顾问' }]), 'b');
  assert.equal(resolveAgentToken('顾问', [{ id: 'a', name: '客服助手' }, { id: 'b', name: '技术顾问' }]), 'b');
  assert.equal(resolveAgentToken('9', [{ id: 'a', name: '客服助手' }]), null);
});

test('BOT_PLUGIN=./src/bot/agent-hub-bot.js 可由加载器装配', async () => {
  const store = new Store(':memory:');
  const config = loadConfig({ CHANNEL_MODE: 'mock', BOT_PLUGIN: './src/bot/agent-hub-bot.js' });
  const bot = await loadBotHandler(config, silentLogger, { store });
  assert.equal(bot.id, 'agent-hub');
  assert.equal(typeof bot.handle, 'function');
  store.close();
});

test('CLI 默认项目目录（projectDir）、指定 Agent / Profile 与角色指令（systemPrompt）及项目扫描', async () => {
  const { inspectProjectDir, discoverLocalTools } = await import('../src/agents/index.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kaiqu-proj-'));
  const projDir = path.join(dir, 'my-shop');
  fs.mkdirSync(path.join(projDir, '.claude', 'agents'), { recursive: true });
  fs.mkdirSync(path.join(projDir, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(projDir, 'CLAUDE.md'), '# 项目说明\n');
  fs.writeFileSync(path.join(projDir, 'AGENTS.md'), '# Codex 说明\n');
  fs.writeFileSync(
    path.join(projDir, '.claude', 'agents', 'reviewer.md'),
    '---\nname: code-reviewer\ndescription: 代码审查专家\n---\nReview carefully.\n'
  );
  fs.writeFileSync(path.join(projDir, '.codex', 'config.toml'), '[profiles.docs-helper]\nmodel = "o3"\n');

  // 1) 项目扫描自动识别 CLAUDE.md、AGENTS.md、.claude/agents 与 .codex profiles
  const inspected = inspectProjectDir(projDir);
  assert.equal(inspected.ok, true);
  assert.equal(inspected.hasClaudeMd, true);
  assert.equal(inspected.hasAgentsMd, true);
  assert.ok(inspected.claudeAgents.some((a) => a.name === 'code-reviewer' && a.scope === 'project' && a.description === '代码审查专家'));
  assert.ok(inspected.codexProfiles.some((p) => p.name === 'docs-helper' && p.scope === 'project'));

  const disc = discoverLocalTools();
  assert.equal(disc.tools.length, 3);

  // 2) 假 Claude Code 脚本：验证在 projDir 运行，且传入 --agent、--append-system-prompt、--tools Read,Glob,Grep
  const fakeClaude = writeNodeBin(
    dir,
    'fake-claude-proj',
    `console.log(JSON.stringify({ result: JSON.stringify({ cwd: process.cwd(), argv: process.argv.slice(2) }), session_id: 'cc-proj-1' }));\n`
  );
  const env = setupHub();
  try {
    await env.addActiveUser('wx_proj', '林晓');
    env.store.createAgent({
      name: '项目顾问',
      type: 'cli',
      config: {
        runtime: 'claude-code',
        bin: fakeClaude,
        projectDir: projDir,
        agentName: 'code-reviewer',
        systemPrompt: '只用中文回答',
        toolMode: 'auto',
        timeoutMs: 10000
      },
      enabled: true,
      isDefault: true
    });
    const r1 = await env.inbound('wx_proj', '帮我看下目录结构');
    const out1 = JSON.parse(r1.sent[0]);
    assert.equal(fs.realpathSync(out1.cwd), fs.realpathSync(projDir));
    assert.ok(out1.argv.includes('--agent') && out1.argv.includes('code-reviewer'));
    assert.ok(out1.argv.includes('--append-system-prompt') && out1.argv.includes('只用中文回答'));
    const tIdx = out1.argv.indexOf('--tools');
    assert.equal(out1.argv[tIdx + 1], 'Read,Glob,Grep', '指定项目目录时默认给只读工具权限');

    // 3) 假 Codex 脚本：验证 -C projDir、-p docs-helper 与 -c developer_instructions=...
    const fakeCodex = writeNodeBin(
      dir,
      'fake-codex-proj',
      `console.log(JSON.stringify({ type: 'thread.started', thread_id: 'cx-proj-1' }));
console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify({ cwd: process.cwd(), argv: process.argv.slice(2) }) } }));
`
    );
    const cx = env.store.createAgent({
      name: 'Codex项目',
      type: 'cli',
      config: {
        runtime: 'codex',
        bin: fakeCodex,
        projectDir: projDir,
        agentName: 'docs-helper',
        systemPrompt: '简洁回答',
        sandbox: 'read-only',
        timeoutMs: 10000
      },
      enabled: true,
      isDefault: false
    });
    env.store.setDefaultAgent(cx.id);
    const r2 = await env.inbound('wx_proj', '总结一下这个项目');
    const out2 = JSON.parse(r2.sent[0]);
    assert.equal(fs.realpathSync(out2.cwd), fs.realpathSync(projDir));
    const cIdx = out2.argv.indexOf('-C');
    assert.equal(fs.realpathSync(out2.argv[cIdx + 1]), fs.realpathSync(projDir));
    const pIdx = out2.argv.indexOf('-p');
    assert.equal(out2.argv[pIdx + 1], 'docs-helper');
    assert.ok(out2.argv.some((a) => a.startsWith('developer_instructions=')));
  } finally {
    env.store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
