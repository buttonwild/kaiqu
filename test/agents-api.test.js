import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';
import { loadConfig, ROOT } from '../src/config.js';
import { initAdminPassword } from '../src/auth.js';
import { Gateway } from '../src/gateway.js';
import { ChannelManager } from '../src/channel/manager.js';
import { createWebApp } from '../src/web/app.js';
import { createBot as createAgentHubBot } from '../src/bot/agent-hub-bot.js';

const silentLogger = { log() {}, warn() {}, error() {} };

async function startFakeAgent() {
  const state = { calls: [] };
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const payload = raw ? JSON.parse(raw) : {};
    state.calls.push({ headers: req.headers, payload });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ reply: `测试回复:${payload.message?.text}|用户=${payload.user?.name}` }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    state,
    url: `http://127.0.0.1:${server.address().port}/chat`,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

async function startPlatform() {
  const store = new Store(':memory:');
  const config = loadConfig({
    CHANNEL_MODE: 'mock',
    ADMIN_PASSWORD: 'test-password-123',
    RATE_LIMIT_PER_MINUTE: '200',
    PUBLIC_URL: 'http://localhost:3000',
    AGENT_WORKSPACE_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'kaiqu-agents-api-'))
  });
  initAdminPassword(store, config);
  const gateway = new Gateway({ store, handler: createAgentHubBot({ store, config, logger: silentLogger }), config, logger: silentLogger });
  const channel = new ChannelManager({ store, config, logger: silentLogger });
  channel.setInboundHandler((env) => gateway.handleInbound(env));
  channel.setConnectHandler((info) => gateway.completeConnect(info));
  const app = createWebApp({ store, config, channel, gateway, logger: silentLogger });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  async function request(method, p, { body, headers = {}, useCookie = true } = {}) {
    const res = await fetch(base + p, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(useCookie && cookie ? { Cookie: cookie } : {}),
        ...headers
      },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* ignore */
    }
    return { status: res.status, data };
  }
  const adminHeaders = { 'X-Requested-With': 'claw-admin' };
  const admin = (method, p, opts = {}) => request(method, p, { ...opts, headers: { ...adminHeaders, ...(opts.headers || {}) } });
  return { store, config, request, admin, login: (password = 'test-password-123') => request('POST', '/api/auth/login', { body: { password }, useCookie: false }), base, close: async () => { await new Promise((r) => server.close(r)); channel.shutdown(); store.close(); } };
}

test('管理端「业务智能体」：接入 / 测试 / 编辑保留 Token / 切换默认 / 停用 / 删除', async () => {
  const fake = await startFakeAgent();
  const p = await startPlatform();
  try {
    await p.login();

    // 空列表
    assert.deepEqual((await p.admin('GET', '/api/agents')).data.items, []);

    // 校验：非法地址 / 非法类型 → 400
    assert.equal((await p.admin('POST', '/api/agents', { body: { name: '坏助手', type: 'http', config: { url: 'ftp://x' } } })).status, 400);
    assert.equal((await p.admin('POST', '/api/agents', { body: { name: '坏助手', type: 'mcp', config: {} } })).status, 400);
    assert.equal((await p.admin('POST', '/api/agents', { body: { name: '', type: 'http', config: { url: fake.url } } })).status, 400);

    // 接入 HTTP Agent（第一个自动成为默认；返回的配置不含 token 明文）
    const created = await p.admin('POST', '/api/agents', {
      body: { name: '客服助手', description: '订单与售后', type: 'http', config: { url: fake.url, token: 'secret-token-1', timeoutMs: 30000 } }
    });
    assert.equal(created.status, 200);
    const httpAgent = created.data.agent;
    assert.equal(httpAgent.isDefault, true);
    assert.equal(httpAgent.runtimeLabel, 'HTTP 接口');
    assert.equal(httpAgent.ready, true);
    assert.equal(httpAgent.config.hasToken, true);
    assert.equal(httpAgent.config.token, undefined);
    assert.ok(!JSON.stringify(created.data).includes('secret-token-1'), '接口响应不能返回 Token 明文');

    // 接入本地 CLI 自定义 Agent（使用仓库自带示例脚本）
    const cli = await p.admin('POST', '/api/agents', {
      body: {
        name: '工单助手',
        description: '自写业务 Agent 脚本',
        type: 'cli',
        config: {
          runtime: 'custom',
          bin: process.execPath,
          args: `${path.join(ROOT, 'scripts/agents/demo-cli-agent.mjs')} --json`,
          outputFormat: 'json',
          timeoutMs: 15000
        }
      }
    });
    assert.equal(cli.status, 200);
    const cliAgent = cli.data.agent;
    assert.equal(cliAgent.isDefault, false);
    assert.equal(cliAgent.runtimeLabel, '本地 CLI · 自定义命令');
    assert.equal(cliAgent.ready, true);
    assert.deepEqual(cliAgent.config.args, [path.join(ROOT, 'scripts/agents/demo-cli-agent.mjs'), '--json']);

    const list = (await p.admin('GET', '/api/agents')).data.items;
    assert.equal(list.length, 2);
    assert.equal(list[0].name, '客服助手');

    // 测试 HTTP Agent（带 Token）
    const testHttp = await p.admin('POST', `/api/agents/${httpAgent.id}/test`, { body: { text: '订单查询' } });
    assert.equal(testHttp.data.ok, true);
    assert.deepEqual(testHttp.data.replies, ['测试回复:订单查询|用户=管理员']);
    assert.ok(typeof testHttp.data.latencyMs === 'number');
    assert.equal(fake.state.calls[0].headers.authorization, 'Bearer secret-token-1');
    assert.equal(fake.state.calls[0].payload.user.id, 'admin_test');

    // 测试 CLI Agent
    const testCli = await p.admin('POST', `/api/agents/${cliAgent.id}/test`, { body: { text: '你好' } });
    assert.equal(testCli.data.ok, true);
    assert.ok(testCli.data.replies[0].includes('本地 CLI Agent'));
    assert.ok(testCli.data.replies[0].includes('管理员'));

    // 编辑：不传 token → 保留旧 Token
    const patched = await p.admin('PATCH', `/api/agents/${httpAgent.id}`, {
      body: { description: '订单、物流与售后', config: { url: fake.url, timeoutMs: 20000 } }
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.data.agent.description, '订单、物流与售后');
    assert.equal(patched.data.agent.config.hasToken, true);
    assert.equal(patched.data.agent.config.timeoutMs, 20000);
    await p.admin('POST', `/api/agents/${httpAgent.id}/test`, { body: { text: '保留令牌' } });
    assert.equal(fake.state.calls.at(-1).headers.authorization, 'Bearer secret-token-1');

    // 编辑：token 传空字符串 → 清除 Token
    await p.admin('PATCH', `/api/agents/${httpAgent.id}`, { body: { config: { url: fake.url, token: '' } } });
    await p.admin('POST', `/api/agents/${httpAgent.id}/test`, { body: { text: '清除令牌' } });
    assert.equal(fake.state.calls.at(-1).headers.authorization, undefined);

    // 切换默认助手
    const setDefault = await p.admin('POST', `/api/agents/${cliAgent.id}/default`);
    assert.equal(setDefault.status, 200);
    assert.equal(setDefault.data.agent.isDefault, true);
    let items = (await p.admin('GET', '/api/agents')).data.items;
    assert.equal(items.find((a) => a.id === httpAgent.id).isDefault, false);
    assert.equal(items.find((a) => a.id === cliAgent.id).isDefault, true);

    // 停用默认助手 → 自动改选另一个启用中的助手为默认
    const disabled = await p.admin('PATCH', `/api/agents/${cliAgent.id}`, { body: { enabled: false } });
    assert.equal(disabled.data.agent.enabled, false);
    items = (await p.admin('GET', '/api/agents')).data.items;
    assert.equal(items.find((a) => a.id === httpAgent.id).isDefault, true, '停用默认后应自动补位');

    // 停用全部 → 无默认；再启用一个 → 恢复默认
    await p.admin('PATCH', `/api/agents/${httpAgent.id}`, { body: { enabled: false } });
    items = (await p.admin('GET', '/api/agents')).data.items;
    assert.ok(items.every((a) => !a.isDefault));
    await p.admin('PATCH', `/api/agents/${httpAgent.id}`, { body: { enabled: true } });
    items = (await p.admin('GET', '/api/agents')).data.items;
    assert.equal(items.find((a) => a.id === httpAgent.id).isDefault, true);

    // 通过微信模拟器端到端验证：默认助手为 HTTP Agent
    const invite = (await p.admin('POST', '/api/invites', { body: { title: 'Agent 体验', autoApprove: true } })).data.invite;
    const conn = await p.request('POST', `/api/join/${invite.code}/connect`, { useCookie: false });
    await p.request('POST', `/api/join/sessions/${conn.data.sessionId}/mock-confirm`, { body: { wechatUserId: 'wx_api_agent' }, useCookie: false });
    const chat = await p.admin('POST', '/api/mock/inbound', { body: { wechatUserId: 'wx_api_agent', text: '订单到哪了' } });
    assert.equal(chat.data.outcome, 'replied');
    assert.match(chat.data.replies.at(-1), /^测试回复:订单到哪了\|用户=微信用户 [A-Z0-9]{4}$/);
    assert.equal(fake.state.calls.at(-1).payload.message.text, '订单到哪了');

    // 删除助手
    assert.equal((await p.admin('DELETE', `/api/agents/${httpAgent.id}`)).status, 200);
    assert.equal((await p.admin('GET', '/api/agents')).data.items.length, 1);

    // 审计日志包含配置类动作
    const actions = (await p.admin('GET', '/api/logs?limit=50')).data.items.map((l) => l.action);
    for (const action of ['agent.create', 'agent.test', 'agent.update', 'agent.default', 'agent.delete']) {
      assert.ok(actions.includes(action), `缺少审计动作 ${action}`);
    }
  } finally {
    await fake.close();
    await p.close();
  }
});
