#!/usr/bin/env node
/**
 * 示例业务 Agent（HTTP 接口版）——演示「平台 ↔ 业务 Agent 协议 v1」。
 *
 * 运行：node scripts/agents/demo-http-agent.mjs            （默认 http://127.0.0.1:8787/chat）
 * 然后在管理后台「业务智能体」→ 接入业务助手 → HTTP 接口，填写地址即可。
 *
 * 可选环境变量：
 *   AGENT_PORT=8787       监听端口
 *   AGENT_TOKEN=secret    要求请求头 Authorization: Bearer secret（与后台的「访问令牌」一致）
 */
import http from 'node:http';

const PORT = Number(process.env.AGENT_PORT || 8787);
const TOKEN = process.env.AGENT_TOKEN || '';

function replyFor({ message, user, sessionId, history }) {
  const text = String(message?.text || '').trim();
  const name = user?.name || '朋友';
  const turns = Math.max(0, Math.ceil((history?.length || 1) / 2));
  if (/订单|物流|快递/.test(text)) {
    return `已为 ${name} 查询：订单 #SF20261229001 已发货，预计明天送达。\n（本会话第 ${turns} 轮 · session ${sessionId.slice(0, 12)}…）`;
  }
  if (/价格|报价|多少钱/.test(text)) {
    return '产品报价：\n• 基础版 ¥99/月\n• 专业版 ¥299/月\n• 旗舰版按需定制';
  }
  if (/人工|客服电话/.test(text)) {
    return '人工客服：工作日 9:00–18:00，电话 400-000-0000。';
  }
  if (/你是谁|介绍|能做什么|菜单|帮助/.test(text)) {
    return `我是示例售后助手（HTTP Agent）。可以问我：订单查询、产品报价、联系人工。\n当前用户：${name}（${user?.role || 'member'}）`;
  }
  return `收到「${text}」。\n我是示例售后助手，试试发送：订单查询 / 产品报价 / 联系人工。`;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const json = (code, obj) => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(obj));
  };
  if (req.method === 'GET' && url.pathname === '/health') return json(200, { ok: true, agent: 'demo-http-agent' });
  if (req.method !== 'POST' || url.pathname !== '/chat') return json(404, { error: 'not found' });

  if (TOKEN && req.headers.authorization !== `Bearer ${TOKEN}`) {
    return json(401, { error: 'unauthorized' });
  }
  let raw = '';
  for await (const chunk of req) raw += chunk;
  let body;
  try {
    body = JSON.parse(raw || '{}');
  } catch {
    return json(400, { error: 'invalid json' });
  }
  // body = { version, agent, sessionId, user:{id,name,role}, message:{text,messageId}, history:[{role,content}] }
  const reply = replyFor(body);
  console.log(`[demo-http-agent] ${body.user?.name || '?'}(${body.sessionId || '?'}): ${body.message?.text || ''}`);
  // 可直接返回 { reply }，也可返回 { replies: [...] } 分多条发送；可选返回 sessionId 让平台沿用你的会话 ID
  json(200, { reply, sessionId: body.sessionId });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`demo-http-agent listening on http://127.0.0.1:${PORT}/chat`);
});
